import { CaptureDialog } from "./apps/capture-dialog.js";
import { PrefabBrowser } from "./apps/prefab-browser.js";
import { collectCurrentLayerSelection } from "./canvas/capture-tool.js";
import { PrefabsLayer } from "./canvas/prefabs-layer.js";
import { MODULE_ID, PLACEABLE_COLLECTIONS } from "./constants.js";
import {
  deletePlacedInstance,
  duplicatePlacedInstance,
  getSceneInstances,
  placeBlueprint,
  pruneOrphanedInstance,
  setPlacedInstanceLocked,
  transformPlacedInstance,
  unlinkPlacedInstance
} from "./core/placement-engine.js";
import {
  shouldBlockLinkedMemberDelete,
  shouldBlockLinkedMemberUpdate
} from "./core/member-guard.js";
import { registerSettings } from "./settings.js";
import { FavoritesStore } from "./storage/favorites.js";
import { exportPrefabsByUuid, importPrefabsFromJson } from "./storage/import-export.js";
import { PrefabRepository } from "./storage/repository.js";
import { StudioManager } from "./studio/studio-manager.js";
import { faNexusBridge } from "./integrations/fa-nexus-bridge.js";
import { initializeLauncher } from "./ui/launcher.js";

let studioManager = null;
let browserApp = null;

function openBrowser({ tab = null } = {}) {
  if (!game.user.isGM) return null;
  if (!browserApp) browserApp = new PrefabBrowser();
  if (tab) browserApp.activeTab = tab;
  const alreadyRendered = Boolean(browserApp.rendered && browserApp.element);
  if (browserApp.minimized) {
    void browserApp.maximize();
  }
  const renderPromise = browserApp.render({ force: true });
  if (alreadyRendered) {
    browserApp.bringToFront?.();
  } else {
    void Promise.resolve(renderPromise).then(() => {
      if (browserApp?.rendered && browserApp.element) {
        browserApp.bringToFront?.();
      }
    });
  }
  return browserApp;
}

function captureCurrentSelection() {
  if (!game.user.isGM || !canvas?.ready || !canvas.scene) return;
  if (StudioManager.isStudioScene(canvas.scene)) {
    ui.notifications.warn(game.i18n.localize("PP_PREFABS.Errors.CannotStampInStudio"));
    return;
  }

  const selection = collectCurrentLayerSelection();
  const total = PLACEABLE_COLLECTIONS.reduce((sum, { key }) => sum + selection[key].length, 0);
  if (total === 0) {
    ui.notifications.info(game.i18n.localize("PP_PREFABS.Capture.EmptySelection"));
    canvas.ppPrefabs?.activate({ tool: "capture" });
    return;
  }
  new CaptureDialog({ scene: canvas.scene, selection }).render({ force: true });
}

/* -------------------------------------------- */
/*  Foundry VTT v14 Lifecycle Hooks             */
/* -------------------------------------------- */

Hooks.once("init", () => {
  registerSettings();

  // Register custom InteractionLayer -> Foundry v14 automatically creates the left Scene Controls tab
  CONFIG.Canvas.layers.ppPrefabs = {
    layerClass: PrefabsLayer,
    group: "interface"
  };

  // Optional GM keybindings (unbound by default to avoid clashing with user/module hotkeys)
  game.keybindings.register(MODULE_ID, "openBrowser", {
    name: "PP_PREFABS.Keybindings.OpenBrowserName",
    hint: "PP_PREFABS.Keybindings.OpenBrowserHint",
    restricted: true,
    editable: [],
    onDown: () => {
      openBrowser();
      return true;
    }
  });

  game.keybindings.register(MODULE_ID, "openStudio", {
    name: "PP_PREFABS.Keybindings.OpenStudioName",
    hint: "PP_PREFABS.Keybindings.OpenStudioHint",
    restricted: true,
    editable: [],
    onDown: () => {
      void studioManager?.openStudio();
      return true;
    }
  });

  studioManager = new StudioManager();
});

Hooks.once("ready", () => {
  const mod = game.modules.get(MODULE_ID);
  if (mod) {
    mod.api = {
      openBrowser,
      openStudio: (opts = {}) => studioManager.openStudio(opts),
      captureCurrentSelection,
      placeBlueprint,
      transformPlacedInstance,
      setPlacedInstanceLocked,
      duplicatePlacedInstance,
      unlinkPlacedInstance,
      deletePlacedInstance,
      exportPrefabsByUuid,
      importPrefabsFromJson,
      repository: PrefabRepository,
      favorites: FavoritesStore,
      faNexusBridge,
      studio: studioManager
    };
  }

  initializeLauncher({
    onOpenBrowser: () => openBrowser(),
    onOpenStudio: () => studioManager?.openStudio()
  });

  console.log(`${MODULE_ID} | Ready (Foundry v${game.version})`);
});

// Studio recovery, accidental switch prompt, and instance overlay sync on canvas ready
Hooks.on("canvasReady", () => {
  if (!game.user?.isGM) return;
  void studioManager?.onCanvasReady();
  if (canvas?.ppPrefabs?.active) {
    canvas.ppPrefabs.instanceController?.scheduleRefresh();
  }
});

// Safety guard: never allow activating the hidden Studio Scene
Hooks.on("preUpdateScene", (scene, changes) => {
  if (!studioManager) return true;
  return studioManager.onPreUpdateScene(scene, changes);
});

// Keep UI tidy: hide Studio Scene from Scene Directory & Navigation, hide Prefabs Journal Folder
Hooks.on("renderSceneDirectory", (app, html) => {
  studioManager?.onRenderSceneDirectory(app, html);
});
Hooks.on("renderSceneNavigation", (app, html) => {
  studioManager?.onRenderSceneNavigation(app, html);
});
Hooks.on("renderJournalDirectory", (app, html) => {
  studioManager?.onRenderJournalDirectory(app, html);
});

let lastMemberLockWarnAt = 0;
function warnLinkedComponentLocked() {
  const now = Date.now();
  if (now - lastMemberLockWarnAt < 2000) return;
  lastMemberLockWarnAt = now;
  ui.notifications.warn(game.i18n.localize("PP_PREFABS.Warnings.MemberLocked"));
}

function isActivelyLinkedMember(doc) {
  const instanceId = doc?.getFlag?.(MODULE_ID, "instanceId");
  if (!instanceId) return false;
  const parentScene = doc?.parent;
  if (!parentScene || StudioManager.isStudioScene(parentScene)) return false;
  const instances = getSceneInstances(parentScene);
  return Boolean(instances[instanceId]);
}

// Track embedded placeable mutations & guard linked components across all 6 supported types
for (const { documentName } of PLACEABLE_COLLECTIONS) {
  Hooks.on(`preUpdate${documentName}`, (doc, changes, options) => {
    if (options?.ppPrefabsInternal) return true;
    if (!isActivelyLinkedMember(doc)) return true;

    if (shouldBlockLinkedMemberUpdate(documentName, doc, changes, options)) {
      warnLinkedComponentLocked();
      return false;
    }
    return true;
  });

  Hooks.on(`preDelete${documentName}`, (doc, options) => {
    if (options?.ppPrefabsInternal) return true;
    if (!isActivelyLinkedMember(doc)) return true;
    if (shouldBlockLinkedMemberDelete(documentName, doc, options)) {
      warnLinkedComponentLocked();
      return false;
    }
    return true;
  });

  Hooks.on(`create${documentName}`, (doc) => {
    if (!game.user?.isGM) return;
    studioManager?.onStudioDocumentChanged(doc);
    if (doc?.parent?.id === canvas?.scene?.id && doc.getFlag?.(MODULE_ID, "instanceId")) {
      canvas.ppPrefabs?.instanceController?.scheduleRefresh();
    }
  });

  Hooks.on(`update${documentName}`, (doc) => {
    if (!game.user?.isGM) return;
    studioManager?.onStudioDocumentChanged(doc);
    if (doc?.parent?.id === canvas?.scene?.id && doc.getFlag?.(MODULE_ID, "instanceId")) {
      canvas.ppPrefabs?.instanceController?.scheduleRefresh();
    }
  });

  Hooks.on(`delete${documentName}`, (doc) => {
    if (!game.user?.isGM) return;
    studioManager?.onStudioDocumentChanged(doc);
    const instanceId = doc?.getFlag?.(MODULE_ID, "instanceId");
    const parentScene = doc?.parent;
    if (instanceId && parentScene) {
      if (parentScene.id === canvas?.scene?.id) {
        canvas.ppPrefabs?.instanceController?.scheduleRefresh();
      }
      // Clean up orphaned instance metadata if this was the last surviving member
      void pruneOrphanedInstance(parentScene, instanceId);
    }
  });
}

// Refresh instance overlays when activating PrefabsLayer or mutating v14 scene levels
Hooks.on("activateCanvasLayer", (layer) => {
  if (layer?.options?.name === "ppPrefabs" || layer === canvas?.ppPrefabs) {
    canvas.ppPrefabs?.instanceController?.scheduleRefresh();
  }
});

for (const levelHook of ["createLevel", "updateLevel", "deleteLevel"]) {
  Hooks.on(levelHook, (level) => {
    if (level?.parent?.id === canvas?.scene?.id) {
      canvas.ppPrefabs?.instanceController?.scheduleRefresh();
    }
  });
}
