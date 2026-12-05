import {
  DEFAULT_CATEGORIES,
  FA_NEXUS_SAFE_DELETE_OPTIONS,
  MODULE_ID,
  PLACEABLE_COLLECTIONS,
  STUDIO_BACKGROUND_COLOR,
  STUDIO_DEFAULT_ANCHOR,
  STUDIO_DEFAULT_GRID_SIZE,
  STUDIO_SCENE_NAME,
  STUDIO_SCENE_SIZE
} from "../constants.js";
import { placeBlueprint, resolveTargetLevel } from "../core/placement-engine.js";
import { deepClone, generatePrefabId, normalizeTags } from "../core/schema.js";
import { computeAutoAnchor, serializeSelection } from "../core/serializer.js";
import { captureCanvasThumbnail } from "../core/thumbnail-capture.js";
import { getSetting } from "../settings.js";
import { PrefabRepository } from "../storage/repository.js";
import { StudioInspector } from "./studio-inspector.js";
import { StudioOverlay } from "./studio-overlay.js";
import { StudioTopbar } from "./studio-topbar.js";

/**
 * Manages the hidden Workbench Scene lifecycle, Studio HUDs, Anchor overlay,
 * F5 session recovery, multi-GM safety lock, and accidental scene-switch handling.
 */
export class StudioManager {
  constructor() {
    this.overlay = new StudioOverlay();
    this.topbar = null;
    this.inspector = null;
    this.draft = null;
    this.dirty = false;
    this.darkPreview = false;
    this._isTransitioning = false;
    this._refreshTimer = null;
    this._sessionSyncTimer = null;
    this._manualThumbCaptured = false;
  }

  static isStudioScene(scene) {
    return scene?.getFlag?.(MODULE_ID, "isStudio") === true
      || scene?.flags?.[MODULE_ID]?.isStudio === true;
  }

  get isActive() {
    return Boolean(canvas?.ready && StudioManager.isStudioScene(canvas.scene));
  }

  getStudioScene() {
    return game.scenes.find((s) => StudioManager.isStudioScene(s)) || null;
  }

  /**
   * Compute the true visible center of the Studio scene in Foundry world coordinates
   * (accounting for Foundry's padding offset `dimensions.sceneX` / `sceneY`).
   */
  getStudioCenter(studioScene = canvas?.scene) {
    const dims = studioScene?.dimensions;
    const gs = studioScene?.grid?.size || STUDIO_DEFAULT_GRID_SIZE;
    if (dims && Number.isFinite(dims.sceneX) && Number.isFinite(dims.sceneWidth)) {
      const cx = dims.sceneX + (dims.sceneWidth / 2);
      const cy = dims.sceneY + (dims.sceneHeight / 2);
      return {
        x: Math.round(cx / gs) * gs,
        y: Math.round(cy / gs) * gs
      };
    }
    return { ...STUDIO_DEFAULT_ANCHOR };
  }

  /**
   * Lazily create or fetch the dedicated hidden Workbench Scene.
   */
  async ensureStudioScene() {
    let scene = this.getStudioScene();
    if (scene) return scene;

    scene = await Scene.create({
      name: STUDIO_SCENE_NAME,
      navigation: false,
      active: false,
      ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
      width: STUDIO_SCENE_SIZE,
      height: STUDIO_SCENE_SIZE,
      padding: 0.25,
      backgroundColor: STUDIO_BACKGROUND_COLOR,
      grid: {
        type: CONST.GRID_TYPES.SQUARE,
        size: STUDIO_DEFAULT_GRID_SIZE,
        distance: 5,
        units: "ft",
        color: "#6366f1",
        alpha: 0.25
      },
      tokenVision: false,
      fog: { exploration: false },
      environment: {
        darknessLevel: 0,
        globalLight: { enabled: true }
      },
      flags: {
        [MODULE_ID]: {
          isStudio: true,
          lockedByUserId: null
        }
      }
    });
    return scene;
  }

  /**
   * Safely wipe all embedded documents from the Studio Scene with FA Nexus cleanup guards
   * so no generated mask PNGs are ever deleted from disk.
   */
  async clearStudioScene(studioScene) {
    if (!studioScene) return;

    // Clear scene-level FA Nexus compositionRegistry first so wall deletion isn't guarded
    if (studioScene.getFlag("fa-nexus", "compositionRegistry")) {
      const ForcedDeletion = globalThis.foundry?.data?.operators?.ForcedDeletion;
      const clearPatch = typeof ForcedDeletion === "function"
        ? { "flags.fa-nexus.compositionRegistry": new ForcedDeletion() }
        : { "flags.fa-nexus.-=compositionRegistry": null };
      await studioScene.update(
        clearPatch,
        { ...FA_NEXUS_SAFE_DELETE_OPTIONS }
      );
    }

    const reversed = [...PLACEABLE_COLLECTIONS].reverse();
    for (const { key, documentName } of reversed) {
      const ids = studioScene[key]?.contents?.map((d) => d.id).filter(Boolean) || [];
      if (!ids.length) continue;
      await studioScene.deleteEmbeddedDocuments(documentName, ids, {
        ppPrefabsInternal: true,
        ...FA_NEXUS_SAFE_DELETE_OPTIONS
      });
    }
  }

  /**
   * Enter Studio Mode — either blank ("create"), editing an existing Prefab UUID,
   * or refining a freshly captured Blueprint object.
   */
  async openStudio({ prefabUuid = null, initialBlueprint = null, mode = null } = {}) {
    if (!game.user.isGM) return;
    if (this._isTransitioning) return;
    this._isTransitioning = true;

    try {
      const studioScene = await this.ensureStudioScene();

      // Check multi-GM lock
      const lockedBy = studioScene.getFlag(MODULE_ID, "lockedByUserId");
      if (lockedBy && lockedBy !== game.user.id) {
        const otherUser = game.users.get(lockedBy);
        if (otherUser?.active) {
          const takeover = await foundry.applications.api.DialogV2.confirm({
            window: { title: game.i18n.localize("PP_PREFABS.Studio.LockTitle") },
            content: `<p>${game.i18n.format("PP_PREFABS.Studio.LockBody", { user: otherUser.name })}</p>`
          });
          if (!takeover) return;
        }
      }

      // Load existing blueprint if editing
      let sourceBlueprint = initialBlueprint ? deepClone(initialBlueprint) : null;
      let resolvedUuid = prefabUuid;
      let resolvedMode = mode || (prefabUuid ? "edit" : "create");

      if (prefabUuid && !sourceBlueprint) {
        const loaded = await PrefabRepository.getBlueprint(prefabUuid);
        if (!loaded) {
          ui.notifications.error(game.i18n.localize("PP_PREFABS.Errors.PrefabNotFound"));
          return;
        }
        sourceBlueprint = loaded.blueprint;
        // Compendium & built-in module prefabs cannot be overwritten directly in-place: save as World copy
        if (loaded.sourceType === "compendium" || loaded.sourceType === "builtin") {
          resolvedUuid = null;
          resolvedMode = "create";
          sourceBlueprint.id = generatePrefabId();
        }
      }

      // Capture return scene before switching
      const currentScene = canvas?.scene;
      const existingSession = game.user.getFlag(MODULE_ID, "studioSession");
      const returnSceneId = (!StudioManager.isStudioScene(currentScene) && currentScene?.id)
        ? currentScene.id
        : (existingSession?.returnSceneId || game.scenes.active?.id || null);
      const returnView = (!StudioManager.isStudioScene(currentScene) && currentScene?._viewPosition)
        ? {
          x: currentScene._viewPosition.x,
          y: currentScene._viewPosition.y,
          scale: currentScene._viewPosition.scale
        }
        : (existingSession?.returnView || null);

      await this.clearStudioScene(studioScene);

      // Ensure Studio lighting starts bright
      this.darkPreview = false;
      await studioScene.update({
        "environment.darknessLevel": 0,
        "environment.globalLight.enabled": true,
        [`flags.${MODULE_ID}.lockedByUserId`]: game.user.id
      });

      const studioCenter = this.getStudioCenter(studioScene);

      // Hydrate blueprint onto Studio Scene around its true center without instance tags
      if (sourceBlueprint) {
        await placeBlueprint(sourceBlueprint, {
          targetScene: studioScene,
          targetAnchor: { ...studioCenter },
          rotationDeg: 0,
          flipX: false,
          flipY: false,
          scaleToTargetGrid: false,
          tagAsInstance: false
        });
      }

      this._manualThumbCaptured = false;
      this.dirty = false;
      this.draft = {
        id: sourceBlueprint?.id || generatePrefabId(),
        existingUuid: resolvedUuid || null,
        mode: resolvedMode,
        name: sourceBlueprint?.name || game.i18n.localize("PP_PREFABS.Studio.DefaultName"),
        description: sourceBlueprint?.description || "",
        category: sourceBlueprint?.category || DEFAULT_CATEGORIES[0],
        tags: sourceBlueprint?.tags ? [...sourceBlueprint.tags] : [],
        thumbnail: sourceBlueprint?.thumbnail || "",
        defaultSnap: sourceBlueprint?.defaultSnap || getSetting("defaultSnapMode") || "half",
        createdAt: sourceBlueprint?.createdAt || Date.now(),
        anchor: { ...studioCenter }
      };

      await game.user.setFlag(MODULE_ID, "studioSession", {
        ...this.draft,
        returnSceneId,
        returnView,
        openedAt: Date.now()
      });

      // Switch GM view ONLY (players remain on game.scenes.active!)
      if (canvas?.scene?.id === studioScene.id) {
        await this._mountStudioUi();
      } else {
        await studioScene.view();
      }
    } finally {
      this._isTransitioning = false;
    }
  }

  /**
   * Called from `canvasReady` hook: restores Studio UI if viewing the Studio scene
   * (including after browser refresh F5), or handles accidental navigation away from Studio.
   */
  async onCanvasReady() {
    if (!game.user.isGM) return;

    const session = game.user.getFlag(MODULE_ID, "studioSession");

    if (StudioManager.isStudioScene(canvas?.scene)) {
      if (!this.draft) {
        if (session) {
          this.draft = {
            id: session.id || generatePrefabId(),
            existingUuid: session.existingUuid || null,
            mode: session.mode || "create",
            name: session.name || game.i18n.localize("PP_PREFABS.Studio.DefaultName"),
            description: session.description || "",
            category: session.category || DEFAULT_CATEGORIES[0],
            tags: Array.isArray(session.tags) ? session.tags : [],
            thumbnail: session.thumbnail || "",
            defaultSnap: session.defaultSnap || "half",
            createdAt: session.createdAt || Date.now(),
            anchor: session.anchor || this.getStudioCenter(canvas.scene)
          };
        } else {
          this.draft = {
            id: generatePrefabId(),
            existingUuid: null,
            mode: "create",
            name: game.i18n.localize("PP_PREFABS.Studio.DefaultName"),
            description: "",
            category: DEFAULT_CATEGORIES[0],
            tags: [],
            thumbnail: "",
            defaultSnap: "half",
            createdAt: Date.now(),
            anchor: this.getStudioCenter(canvas.scene)
          };
        }
      }
      this.darkPreview = (canvas.scene.environment?.darknessLevel || 0) > 0.5;
      await this._mountStudioUi();
      return;
    }

    // Left Studio scene
    this._unmountStudioUi();
    if (session && !this._isTransitioning) {
      // GM manually navigated away from the Studio without clicking Save or Cancel
      const choice = await foundry.applications.api.DialogV2.confirm({
        window: { title: game.i18n.localize("PP_PREFABS.Studio.LeftStudioTitle") },
        content: `<p>${game.i18n.format("PP_PREFABS.Studio.LeftStudioBody", { name: session.name || "Prefab" })}</p>`,
        yes: { label: game.i18n.localize("PP_PREFABS.Studio.ReturnToStudio"), icon: "pp-icon-blueprint-pen" },
        no: { label: game.i18n.localize("PP_PREFABS.Studio.DiscardDraft"), icon: "fa-solid fa-trash" }
      });
      if (choice) {
        const studioScene = this.getStudioScene();
        if (studioScene) await studioScene.view();
      } else {
        await this._cleanupSessionOnly();
      }
    }
  }

  async _mountStudioUi() {
    const anchor = this.draft?.anchor || STUDIO_DEFAULT_ANCHOR;
    this.overlay.mount(anchor);

    await canvas.animatePan({ x: anchor.x, y: anchor.y, scale: 0.9, duration: 200 });

    if (!this.topbar) this.topbar = new StudioTopbar(this);
    await this.topbar.render({ force: true });

    if (!this.inspector) this.inspector = new StudioInspector(this);
    await this.inspector.render({
      force: true,
      position: {
        left: Math.max(40, window.innerWidth - 640),
        top: 84
      }
    });
  }

  _unmountStudioUi() {
    this.overlay.unmount();
    if (this.topbar?.rendered) this.topbar.close({ animate: false });
    if (this.inspector?.rendered) this.inspector.close({ animate: false });
  }

  /**
   * Collect all current documents on the Studio scene and compute live blueprint + integrity report.
   */
  analyzeCurrentStudio() {
    const scene = canvas?.scene;
    const selection = {};
    for (const { key } of PLACEABLE_COLLECTIONS) {
      selection[key] = scene?.[key]?.contents || [];
    }
    const level = resolveTargetLevel(scene);
    const baseElevation = Number(level?.elevation?.bottom) || 0;
    const anchor = this.draft?.anchor || STUDIO_DEFAULT_ANCHOR;

    return serializeSelection({
      scene,
      selection,
      anchor,
      baseElevation,
      meta: {
        id: this.draft?.id,
        name: this.draft?.name,
        description: this.draft?.description,
        category: this.draft?.category,
        tags: normalizeTags(this.draft?.tags),
        thumbnail: this.draft?.thumbnail,
        defaultSnap: this.draft?.defaultSnap,
        createdAt: this.draft?.createdAt
      }
    });
  }

  updateDraftField(field, value) {
    if (!this.draft) return;
    this.draft[field] = field === "tags" ? normalizeTags(value) : value;
    this.dirty = true;
    this._scheduleSessionSync();
  }

  _scheduleSessionSync() {
    clearTimeout(this._sessionSyncTimer);
    this._sessionSyncTimer = setTimeout(() => {
      this._sessionSyncTimer = null;
      void this._syncSessionFlag();
    }, 400);
  }

  async _syncSessionFlag() {
    clearTimeout(this._sessionSyncTimer);
    this._sessionSyncTimer = null;
    if (!this.draft) return;
    const { _pendingCustomCategory, ...persistedDraft } = this.draft;
    const current = game.user.getFlag(MODULE_ID, "studioSession") || {};
    await game.user.setFlag(MODULE_ID, "studioSession", {
      ...current,
      ...persistedDraft
    });
  }

  /**
   * Schedule a debounced refresh of overlay + inspector whenever any Studio document changes.
   * Performs a single shared serialization pass for both the PIXI overlay and the live Inspector.
   */
  onStudioDocumentChanged(doc) {
    if (!this.isActive) return;
    const parentScene = doc?.parent || doc;
    if (!StudioManager.isStudioScene(parentScene)) return;
    this.dirty = true;
    clearTimeout(this._refreshTimer);
    this._refreshTimer = setTimeout(() => {
      if (!this.isActive) return;
      const anchor = this.draft?.anchor || STUDIO_DEFAULT_ANCHOR;
      const analysis = this.analyzeCurrentStudio();
      const b = analysis.blueprint.bounds;
      const worldBounds = {
        minX: b.minX + anchor.x,
        minY: b.minY + anchor.y,
        maxX: b.maxX + anchor.x,
        maxY: b.maxY + anchor.y,
        width: b.width,
        height: b.height
      };
      this.overlay.refresh(anchor, worldBounds, analysis.blueprint.stats.total);
      if (this.inspector?.rendered) {
        this.inspector.refreshFromAnalysis(analysis);
      }
    }, 80);
  }

  startAnchorPick() {
    if (!this.isActive) return;
    ui.notifications.info(game.i18n.localize("PP_PREFABS.Studio.PickAnchorHint"));
    this.overlay.startAnchorPick(async (point) => {
      if (!this.draft) return;
      this.draft.anchor = { x: Math.round(point.x), y: Math.round(point.y) };
      this.dirty = true;
      this.overlay.refresh(this.draft.anchor);
      await this._syncSessionFlag();
      this.topbar?.render({ force: false });
      this.inspector?.render({ force: false });
    });
    this.topbar?.render({ force: false });
  }

  async centerAnchorOnContent() {
    if (!this.isActive || !this.draft) return;
    const selection = {};
    let total = 0;
    for (const { key } of PLACEABLE_COLLECTIONS) {
      const list = canvas.scene[key]?.contents || [];
      selection[key] = list;
      total += list.length;
    }
    const gridSize = canvas.scene.grid?.size || STUDIO_DEFAULT_GRID_SIZE;
    this.draft.anchor = total > 0
      ? computeAutoAnchor(selection, gridSize, true)
      : { ...STUDIO_DEFAULT_ANCHOR };
    this.dirty = true;
    this.overlay.refresh(this.draft.anchor);
    await this._syncSessionFlag();
    this.inspector?.render({ force: false });
  }

  async toggleDarkPreview() {
    if (!this.isActive) return;
    this.darkPreview = !this.darkPreview;
    await canvas.scene.update({
      "environment.darknessLevel": this.darkPreview ? 0.92 : 0,
      "environment.globalLight.enabled": !this.darkPreview
    });
    this.topbar?.render({ force: false });
  }

  toggleInspector() {
    if (!this.inspector) this.inspector = new StudioInspector(this);
    if (this.inspector.rendered) {
      this.inspector.close();
    } else {
      this.inspector.render({
        force: true,
        position: { left: Math.max(40, window.innerWidth - 640), top: 84 }
      });
    }
    setTimeout(() => this.topbar?.render({ force: false }), 50);
  }

  async captureManualThumbnail() {
    if (!this.isActive || !this.draft) return;
    const path = await this._captureStudioThumbnail();
    if (path) {
      this.draft.thumbnail = path;
      this._manualThumbCaptured = true;
      this.dirty = true;
      await this._syncSessionFlag();
      this.inspector?.render({ force: false });
      ui.notifications.info(game.i18n.localize("PP_PREFABS.Studio.ThumbnailCaptured"));
    }
  }

  async _captureStudioThumbnail() {
    const analysis = this.analyzeCurrentStudio();
    if (analysis.blueprint.stats.total === 0) return "";
    const anchor = this.draft?.anchor || STUDIO_DEFAULT_ANCHOR;
    const worldBounds = {
      minX: analysis.blueprint.bounds.minX + anchor.x,
      minY: analysis.blueprint.bounds.minY + anchor.y,
      maxX: analysis.blueprint.bounds.maxX + anchor.x,
      maxY: analysis.blueprint.bounds.maxY + anchor.y,
      width: analysis.blueprint.bounds.width,
      height: analysis.blueprint.bounds.height
    };

    this.overlay.setVisible(false);
    try {
      return await captureCanvasThumbnail({
        bounds: worldBounds,
        prefabId: this.draft.id,
        scene: canvas.scene
      });
    } finally {
      this.overlay.setVisible(true);
    }
  }

  /**
   * Save the current Studio scene into the World Prefab library and return to the previous scene.
   */
  async saveStudio() {
    if (!this.isActive || !this.draft || this._isTransitioning) return;

    if (typeof this.draft._pendingCustomCategory === "string" && this.draft._pendingCustomCategory.trim()) {
      this.draft.category = this.draft._pendingCustomCategory.trim();
      delete this.draft._pendingCustomCategory;
    }

    const analysis = this.analyzeCurrentStudio();
    if (analysis.blueprint.stats.total === 0) {
      ui.notifications.warn(game.i18n.localize("PP_PREFABS.Studio.CannotSaveEmpty"));
      return;
    }

    const cleanName = String(this.draft.name || "").trim();
    if (!cleanName) {
      ui.notifications.warn(game.i18n.localize("PP_PREFABS.Studio.NameRequired"));
      return;
    }

    this._isTransitioning = true;
    try {
      // Auto-capture thumbnail unless user manually captured one during this session
      if (!this._manualThumbCaptured) {
        const thumbPath = await this._captureStudioThumbnail();
        if (thumbPath) {
          this.draft.thumbnail = thumbPath;
          analysis.blueprint.thumbnail = thumbPath;
        }
      } else {
        analysis.blueprint.thumbnail = this.draft.thumbnail;
      }

      analysis.blueprint.name = cleanName;
      analysis.blueprint.category = this.draft.category;
      analysis.blueprint.tags = normalizeTags(this.draft.tags);
      analysis.blueprint.description = this.draft.description;
      analysis.blueprint.defaultSnap = this.draft.defaultSnap;

      const saved = await PrefabRepository.saveWorldPrefab(analysis.blueprint, {
        existingUuid: this.draft.existingUuid
      });

      ui.notifications.info(
        game.i18n.format("PP_PREFABS.Studio.SavedSuccess", { name: saved.blueprint.name })
      );

      await this._exitStudio();
    } finally {
      this._isTransitioning = false;
    }
  }

  /**
   * Abort Studio Mode (prompting if unsaved changes exist) and return to the previous scene.
   */
  async cancelStudio({ force = false } = {}) {
    if (!this.isActive || this._isTransitioning) return;

    if (!force && this.dirty) {
      const discard = await foundry.applications.api.DialogV2.confirm({
        window: { title: game.i18n.localize("PP_PREFABS.Studio.CancelTitle") },
        content: `<p>${game.i18n.localize("PP_PREFABS.Studio.CancelBody")}</p>`
      });
      if (!discard) return;
    }

    this._isTransitioning = true;
    try {
      await this._exitStudio();
    } finally {
      this._isTransitioning = false;
    }
  }

  async _cleanupSessionOnly() {
    clearTimeout(this._refreshTimer);
    clearTimeout(this._sessionSyncTimer);
    this._sessionSyncTimer = null;
    const studioScene = this.getStudioScene();
    if (studioScene) {
      await this.clearStudioScene(studioScene);
      if (studioScene.getFlag(MODULE_ID, "lockedByUserId") === game.user.id) {
        await studioScene.setFlag(MODULE_ID, "lockedByUserId", null);
      }
    }
    await game.user.unsetFlag(MODULE_ID, "studioSession");
    this.draft = null;
    this.dirty = false;
  }

  async _exitStudio() {
    const session = game.user.getFlag(MODULE_ID, "studioSession");
    const returnScene = (session?.returnSceneId && game.scenes.get(session.returnSceneId))
      || game.scenes.active
      || game.scenes.find((s) => !StudioManager.isStudioScene(s));
    const returnView = session?.returnView || null;

    this._unmountStudioUi();
    await this._cleanupSessionOnly();

    if (returnScene && returnScene.id !== canvas?.scene?.id) {
      await returnScene.view();
      if (returnView && Number.isFinite(returnView.x) && Number.isFinite(returnView.y)) {
        setTimeout(() => {
          if (canvas?.scene?.id === returnScene.id) {
            canvas.animatePan({ ...returnView, duration: 200 });
          }
        }, 120);
      }
    }
  }

  /**
   * Safety guard registered on `preUpdateScene`: never allow activating the hidden Studio Scene
   * (prevents accidentally pulling players into the Studio).
   */
  onPreUpdateScene(scene, changes) {
    if (StudioManager.isStudioScene(scene) && changes.active === true) {
      ui.notifications.warn(game.i18n.localize("PP_PREFABS.Studio.CannotActivate"));
      return false;
    }
    return true;
  }

  /**
   * Hide the Studio Scene from the GM Scene Directory unless debug visibility is enabled.
   */
  onRenderSceneDirectory(app, html) {
    if (getSetting("showStudioInDirectory")) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root) return;
    for (const scene of game.scenes.contents) {
      if (!StudioManager.isStudioScene(scene)) continue;
      root.querySelectorAll(`[data-entry-id="${scene.id}"], [data-document-id="${scene.id}"]`)
        .forEach((el) => { el.style.display = "none"; });
    }
  }

  /**
   * Hide the Studio Scene from Scene Navigation unless currently viewed (in which case style cleanly).
   */
  onRenderSceneNavigation(app, html) {
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root) return;
    for (const scene of game.scenes.contents) {
      if (!StudioManager.isStudioScene(scene)) continue;
      root.querySelectorAll(`[data-scene-id="${scene.id}"]`).forEach((el) => {
        if (canvas?.scene?.id === scene.id) {
          el.classList.add("pp-prefabs-nav-studio");
        } else {
          el.style.display = "none";
        }
      });
    }
  }

  /**
   * Hide the auto-managed World Prefabs Journal Folder from the Journal Directory when enabled.
   */
  onRenderJournalDirectory(app, html) {
    if (!getSetting("hideJournalFolder")) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root) return;
    const folderId = PrefabRepository.getWorldFolderId();
    if (folderId) {
      root.querySelectorAll(`[data-folder-id="${folderId}"]`).forEach((el) => {
        el.style.display = "none";
      });
    }
  }
}
