import { MODULE_ID } from "../constants.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Native Foundry-style Right-Click Placeable HUD for placed Prefab instances.
 * Inserts into `#hud` and positions directly around the Prefab's canvas bounding box
 * (scaling automatically with canvas zoom via `canvas.dimensions.uiScale`), just like TileHUD/TokenHUD.
 */
export class InstanceHUD extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "pp-prefabs-instance-hud",
    classes: ["placeable-hud", "pp-prefab-hud"],
    tag: "form",
    window: {
      frame: false,
      positioned: true
    },
    actions: {
      rotateLeft: InstanceHUD.#onRotateLeft,
      rotateRight: InstanceHUD.#onRotateRight,
      flipH: InstanceHUD.#onFlipH,
      flipV: InstanceHUD.#onFlipV,
      toggleLock: InstanceHUD.#onToggleLock,
      duplicate: InstanceHUD.#onDuplicate,
      saveBack: InstanceHUD.#onSaveBack,
      unlink: InstanceHUD.#onUnlink,
      deleteInstance: InstanceHUD.#onDelete
    }
  };

  static PARTS = {
    hud: {
      root: true,
      template: `modules/${MODULE_ID}/templates/instance-hud.hbs`
    }
  };

  constructor(controller, options = {}) {
    super(options);
    this.controller = controller;
    this.instanceId = null;
  }

  /**
   * Bind this HUD to a placed Prefab instance and display it around its bounds.
   */
  async bind(instanceId) {
    this.instanceId = instanceId;
    await this.render({ force: true });
  }

  /**
   * Close and unbind the HUD without animation (matches Foundry BasePlaceableHUD).
   */
  clear() {
    this.instanceId = null;
    if (this.rendered) {
      void this.close({ animate: false });
    }
  }

  /** @override */
  _insertElement(element) {
    const existing = document.getElementById(element.id);
    if (existing) existing.replaceWith(element);
    else {
      const parent = document.getElementById("hud") || document.body;
      parent.append(element);
    }
  }

  /** @override */
  _updatePosition(position) {
    const entry = this.controller.getInstanceEntry(this.instanceId);
    if (!entry || !canvas?.dimensions) return position;

    const s = canvas.dimensions.uiScale || 1;
    const b = entry.bounds;
    const minWorldSize = 80 * s;
    const w = Math.max(b.width, minWorldSize);
    const h = Math.max(b.height, minWorldSize);
    const left = b.minX - ((w - b.width) / 2);
    const top = b.minY - ((h - b.height) / 2);

    Object.assign(position, {
      left,
      top,
      width: w / s,
      height: h / s,
      scale: s
    });
    return position;
  }

  /** @override */
  async _preClose(options) {
    options.animate = false;
  }

  /** @override */
  async _onClose(options) {
    this.instanceId = null;
    return super._onClose(options);
  }

  /** @override */
  async _prepareContext() {
    const entry = this.controller.getInstanceEntry(this.instanceId);
    const summary = this.controller.getSelectionSummary();
    const isMulti = summary.count > 1 && this.controller.selectedIds.has(this.instanceId);
    const locked = Boolean(entry?.meta?.locked);
    return {
      label: isMulti ? summary.label : (entry?.meta?.prefabName || summary.label || "Prefab"),
      memberCount: isMulti ? summary.memberCount : (entry?.memberCount ?? summary.memberCount ?? 0),
      single: !isMulti,
      locked,
      lockedClass: locked ? "active" : "",
      lockTooltip: game.i18n.localize(locked ? "PP_PREFABS.Instance.Unlock" : "PP_PREFABS.Instance.Lock")
    };
  }

  static async #onRotateLeft() {
    await this.controller.rotateSelected(-90);
  }

  static async #onRotateRight() {
    await this.controller.rotateSelected(90);
  }

  static async #onFlipH() {
    await this.controller.flipSelected({ flipX: true });
  }

  static async #onFlipV() {
    await this.controller.flipSelected({ flipY: true });
  }

  static async #onToggleLock() {
    await this.controller.toggleLockSelected();
  }

  static async #onDuplicate() {
    await this.controller.duplicateSelected();
  }

  static async #onSaveBack() {
    await this.controller.saveSelectedBackToPrefab();
  }

  static async #onUnlink() {
    await this.controller.unlinkSelected();
  }

  static async #onDelete() {
    await this.controller.deleteSelected();
  }
}
