import { MODULE_ID } from "../constants.js";
import { faNexusBridge } from "../integrations/fa-nexus-bridge.js";
import { StudioManager } from "../studio/studio-manager.js";
import { CaptureTool } from "./capture-tool.js";
import { GhostPreview } from "./ghost-preview.js";
import { InstanceController } from "./instance-controller.js";

/**
 * Dedicated Foundry v14 InteractionLayer registered under `CONFIG.Canvas.layers.ppPrefabs`.
 * Automatically provides the "Prefabs" left Scene Controls tab, live Ghost-Preview stamping,
 * placed-instance selection/transform overlays, and marquee capture.
 */
export class PrefabsLayer extends foundry.canvas.layers.InteractionLayer {
  static get layerOptions() {
    return foundry.utils.mergeObject(super.layerOptions, {
      name: "ppPrefabs",
      zIndex: 450
    });
  }

  /** @override */
  static prepareSceneControls() {
    return {
      name: "ppPrefabs",
      order: 9,
      title: "PP_PREFABS.Controls.Title",
      layer: "ppPrefabs",
      icon: "pp-icon-blueprint-pen",
      visible: game.user.isGM,
      activeTool: "manipulate",
      onChange: (_event, active) => {
        if (active) canvas.ppPrefabs?.activate();
      },
      onToolChange: (_event, tool, active) => {
        if (!active) return;
        const layer = canvas.ppPrefabs;
        if (!layer) return;
        if (tool.name !== "manipulate") {
          layer.instanceController?.deselectAll();
        }
        if (tool.name === "capture") {
          layer.ghostPreview?.stop();
        }
      },
      tools: {
        manipulate: {
          name: "manipulate",
          order: 1,
          title: "PP_PREFABS.Controls.ToolSelect",
          icon: "fa-solid fa-object-group",
          onChange: (_event, active) => {
            if (active) canvas.ppPrefabs?.instanceController?.refreshOverlays();
          }
        },
        capture: {
          name: "capture",
          order: 2,
          title: "PP_PREFABS.Controls.ToolCapture",
          icon: "fa-solid fa-vector-square"
        },
        browser: {
          name: "browser",
          order: 3,
          title: "PP_PREFABS.Controls.ToolBrowser",
          icon: "fa-solid fa-book-open",
          button: true,
          onChange: () => {
            game.modules.get(MODULE_ID)?.api?.openBrowser();
          }
        },
        studio: {
          name: "studio",
          order: 4,
          title: "PP_PREFABS.Controls.ToolStudio",
          icon: "pp-icon-blueprint-pen",
          button: true,
          onChange: () => {
            game.modules.get(MODULE_ID)?.api?.openStudio();
          }
        }
      }
    };
  }

  constructor() {
    super();
    this.overlayContainer = null;
    this.previewContainer = null;
    this.captureContainer = null;
    this.ghostPreview = new GhostPreview(this);
    this.instanceController = new InstanceController(this);
    this.captureTool = new CaptureTool(this);
  }

  get activeTool() {
    return ui.controls?.control?.name === "ppPrefabs" ? (ui.controls.tool?.name || "manipulate") : "manipulate";
  }

  /** @override */
  async _draw(options) {
    await super._draw(options);
    this.overlayContainer = this.addChild(new PIXI.Container());
    this.overlayContainer.name = "pp-prefabs-instances";
    this.previewContainer = this.addChild(new PIXI.Container());
    this.previewContainer.name = "pp-prefabs-preview";
    this.captureContainer = this.addChild(new PIXI.Container());
    this.captureContainer.name = "pp-prefabs-capture";
    this.overlayContainer.visible = false;
  }

  /** @override */
  async _tearDown(options) {
    this.ghostPreview?.stop();
    this.instanceController?.clear();
    this.captureTool?.cancel();
    return super._tearDown(options);
  }

  /** @override */
  _activate() {
    super._activate();
    if (StudioManager.isStudioScene(canvas.scene)) return;
    if (this.overlayContainer) this.overlayContainer.visible = true;
    this.instanceController.activate();
  }

  /** @override */
  _deactivate() {
    super._deactivate();
    this.ghostPreview.stop();
    this.captureTool.cancel();
    this.instanceController.deactivate();
    if (this.overlayContainer) this.overlayContainer.visible = false;
  }

  /**
   * Public helper to enter Ghost-Preview Stamping Mode (activates this layer automatically).
   */
  async startStamping(blueprint, { prefabUuid = null } = {}) {
    if (StudioManager.isStudioScene(canvas.scene)) {
      ui.notifications.warn(game.i18n.localize("PP_PREFABS.Errors.CannotStampInStudio"));
      return;
    }
    faNexusBridge.cancelActivePlacement("replace");
    this.activate({ tool: "manipulate" });
    this.instanceController.deselectAll();
    await this.ghostPreview.start(blueprint, { prefabUuid });
  }

  /* -------------------------------------------- */
  /*  InteractionLayer Event Routing              */
  /* -------------------------------------------- */

  /** @override */
  _onClickLeft(event) {
    if (StudioManager.isStudioScene(canvas.scene)) return;

    if (this.ghostPreview.active) {
      void this.ghostPreview.commitStamp();
      return;
    }

    if (this.activeTool === "manipulate") {
      this.instanceController.onClickLeft(event);
    }
  }

  /** @override */
  _onClickRight(event) {
    if (this.ghostPreview.active) {
      this.ghostPreview.stop();
      return;
    }
    if (this.activeTool === "manipulate") {
      this.instanceController.onClickRight(event);
    }
  }

  /** @override */
  _canDragLeftStart(user, event) {
    if (!user?.isGM || StudioManager.isStudioScene(canvas.scene)) return false;
    if (this.ghostPreview.active) return false;
    return this.activeTool === "manipulate" || this.activeTool === "capture";
  }

  /** @override */
  _onDragLeftStart(event) {
    if (this.activeTool === "capture") {
      this.captureTool.onDragStart(event);
      return;
    }
    if (this.activeTool === "manipulate") {
      this.instanceController.onDragStart(event);
    }
  }

  /** @override */
  _onDragLeftMove(event) {
    if (this.activeTool === "capture") {
      this.captureTool.onDragMove(event);
      return;
    }
    if (this.activeTool === "manipulate") {
      this.instanceController.onDragMove(event);
    }
  }

  /** @override */
  _onDragLeftDrop(event) {
    if (this.activeTool === "capture") {
      void this.captureTool.onDragDrop(event);
      return;
    }
    if (this.activeTool === "manipulate") {
      void this.instanceController.onDragDrop(event);
    }
  }

  /** @override */
  _onDragLeftCancel(event) {
    if (this.activeTool === "capture") {
      this.captureTool.cancel();
      return;
    }
    if (this.activeTool === "manipulate") {
      this.instanceController.onDragCancel(event);
    }
  }

  /** @override */
  _onMouseWheel(event) {
    if (this.ghostPreview.active) {
      return this.ghostPreview.onWheel(event);
    }
    if (this.activeTool === "manipulate") {
      return this.instanceController.onWheel(event);
    }
    return false;
  }

  /** @override */
  async _onDeleteKey(event) {
    if (this.activeTool === "manipulate") {
      return this.instanceController.onDeleteKey(event);
    }
  }

  /** @override */
  async _onCopyKey(event) {
    if (this.activeTool === "manipulate") {
      return this.instanceController.onCopyKey(event);
    }
  }

  /** @override */
  async _onPasteKey(event) {
    if (this.activeTool === "manipulate") {
      return this.instanceController.onPasteKey(event);
    }
  }
}
