import { MODULE_ID } from "../constants.js";
import {
  countMembers,
  deletePlacedInstances,
  duplicatePlacedInstance,
  filterActiveInstanceMembers,
  getInstanceBoundsFromMembers,
  getInstanceMembers,
  getSceneInstances,
  groupSceneMembersByInstance,
  placeBlueprint,
  resolveTargetLevel,
  setPlacedInstancesLocked,
  transformPlacedInstance,
  unlinkPlacedInstances,
  untransformMembersForSave
} from "../core/placement-engine.js";
import { serializeSelection } from "../core/serializer.js";
import { captureCanvasThumbnail } from "../core/thumbnail-capture.js";
import { snapAnchor } from "../core/transform.js";
import { getSetting } from "../settings.js";
import { PrefabRepository } from "../storage/repository.js";
import { InstanceHUD } from "./instance-hud.js";

/**
 * Manages selection, visual outlines, drag-move, rotation, mirroring, locking,
 * right-click Placeable HUD, duplication, unlinking, save-back, and deletion of
 * placed Prefab instances on a target Scene.
 */
export class InstanceController {
  constructor(layer) {
    this.layer = layer;
    this.selectedIds = new Set();
    this.hud = null;
    this._hudInstanceId = null;
    this._instanceRects = new Map(); // instanceId -> { meta, bounds, memberCount }
    this._dragState = null;
    this._dragGfx = null;
    this._clipboardSnapshots = [];
    this._clipboardOrigin = null;
    this._pasteStep = 0;
    this._busy = false;
    this._boundKeyDown = null;
    this._refreshTimer = null;
    this._lastLockWarnAt = 0;
  }

  activate() {
    this.refreshOverlays();
    this._attachKeyListener();
  }

  deactivate() {
    this._detachKeyListener();
    this.cancelDrag();
    this.closeHud();
    this.deselectAll();
    this._clearOverlayGraphics();
  }

  clear() {
    this.deactivate();
    this._instanceRects.clear();
  }

  getInstanceEntry(instanceId) {
    return this._instanceRects.get(instanceId) || null;
  }

  scheduleRefresh() {
    if (!this.layer?.active) return;
    clearTimeout(this._refreshTimer);
    this._refreshTimer = setTimeout(() => this.refreshOverlays(), 60);
  }

  /**
   * Recompute bounds & redraw crisp blueprint bounding boxes and labels for all instances
   * on the current scene & active level.
   */
  refreshOverlays() {
    this._clearOverlayGraphics();
    this._instanceRects.clear();

    const scene = canvas?.scene;
    if (!scene || !this.layer?.overlayContainer) return;

    const activeLevelId = resolveTargetLevel(scene)?.id;
    const instances = getSceneInstances(scene);
    const groupedMembers = groupSceneMembersByInstance(scene);
    const gridSize = scene.grid?.size || 100;

    // Prune any selected IDs that no longer exist
    for (const id of [...this.selectedIds]) {
      if (!instances[id]) this.selectedIds.delete(id);
    }

    const labelStyle = new PIXI.TextStyle({
      fontFamily: "Signika, sans-serif",
      fontSize: 13,
      fontWeight: "bold",
      fill: "#f3e8ff",
      stroke: "#0f172a",
      strokeThickness: 3
    });

    for (const [instanceId, meta] of Object.entries(instances)) {
      if (meta.levelId && activeLevelId && meta.levelId !== activeLevelId) continue;
      const members = groupedMembers.get(instanceId);
      const memberCount = members ? countMembers(members) : 0;
      if (memberCount === 0) continue;

      const bounds = getInstanceBoundsFromMembers(members, gridSize);
      // Guarantee clickable footprint even for single-point light/sound prefabs
      const minBox = 40;
      const drawW = Math.max(bounds.width, minBox);
      const drawH = Math.max(bounds.height, minBox);
      const drawX = bounds.width >= minBox ? bounds.minX : (meta.anchor?.x ?? bounds.minX) - minBox / 2;
      const drawY = bounds.height >= minBox ? bounds.minY : (meta.anchor?.y ?? bounds.minY) - minBox / 2;

      const hitBounds = { minX: drawX, minY: drawY, maxX: drawX + drawW, maxY: drawY + drawH, width: drawW, height: drawH };
      this._instanceRects.set(instanceId, { meta, bounds: hitBounds, memberCount });

      const isSelected = this.selectedIds.has(instanceId);
      const isLocked = Boolean(meta.locked);
      const gfx = new PIXI.Graphics();
      const borderColor = isLocked
        ? (isSelected ? 0xd97706 : 0xb45309)
        : (isSelected ? 0xf5d07a : 0x9f9275);
      const fillAlpha = isSelected ? 0.14 : 0.05;

      gfx.lineStyle(isSelected ? 3 : 2, borderColor, isSelected ? 0.98 : 0.78);
      gfx.beginFill(borderColor, fillAlpha);
      gfx.drawRoundedRect(drawX, drawY, drawW, drawH, 5);
      gfx.endFill();

      // Anchor crosshair dot
      const ax = Number(meta.anchor?.x) || (drawX + drawW / 2);
      const ay = Number(meta.anchor?.y) || (drawY + drawH / 2);
      gfx.lineStyle(2, isLocked ? 0xfbbf24 : (isSelected ? 0xf5d07a : 0xd4b97c), 0.95);
      gfx.drawCircle(ax, ay, isSelected ? 8 : 5);
      gfx.moveTo(ax - 12, ay);
      gfx.lineTo(ax + 12, ay);
      gfx.moveTo(ax, ay - 12);
      gfx.lineTo(ax, ay + 12);

      this.layer.overlayContainer.addChild(gfx);

      // Pill title tag above top-left corner
      const lockPrefix = isLocked ? "🔒 " : "";
      const text = new PIXI.Text(`${lockPrefix}${meta.prefabName || "Prefab"} (${memberCount})`, labelStyle);
      text.position.set(drawX + 6, drawY - 20);
      this.layer.overlayContainer.addChild(text);
    }

    // Keep open Right-Click HUD synced if its bound instance still exists
    if (this._hudInstanceId) {
      if (this._instanceRects.has(this._hudInstanceId) && this.layer?.active) {
        this.hud?.render({ force: false });
      } else {
        this.closeHud();
      }
    }
  }

  _clearOverlayGraphics() {
    if (!this.layer?.overlayContainer) return;
    this.layer.overlayContainer.removeChildren().forEach((c) => c.destroy({ children: true }));
  }

  /**
   * Hit-test a world coordinate against placed instances.
   * Prefers the smallest enclosing instance so nested prefabs (e.g. campfire inside a tent) are easy to select.
   */
  hitTest(worldPoint) {
    let bestId = null;
    let bestArea = Infinity;
    for (const [id, entry] of this._instanceRects.entries()) {
      const b = entry.bounds;
      if (worldPoint.x >= b.minX && worldPoint.x <= b.maxX && worldPoint.y >= b.minY && worldPoint.y <= b.maxY) {
        const area = b.width * b.height;
        if (area < bestArea) {
          bestArea = area;
          bestId = id;
        }
      }
    }
    return bestId;
  }

  deselectAll() {
    this.closeHud();
    if (this.selectedIds.size === 0) return;
    this.selectedIds.clear();
    if (this.layer?.active) this.refreshOverlays();
  }

  openHud(instanceId) {
    if (!instanceId || !this._instanceRects.has(instanceId)) return;
    this._hudInstanceId = instanceId;
    if (!this.hud) this.hud = new InstanceHUD(this);
    void this.hud.bind(instanceId);
  }

  closeHud() {
    this._hudInstanceId = null;
    this.hud?.clear();
  }

  getSelectionSummary() {
    const ids = Array.from(this.selectedIds);
    if (ids.length === 0) return { count: 0, label: "", memberCount: 0, rotation: 0 };
    if (ids.length === 1) {
      const info = this._instanceRects.get(ids[0]);
      return {
        count: 1,
        label: info?.meta?.prefabName || "Prefab",
        memberCount: info?.memberCount || 0,
        rotation: info?.meta?.rotation || 0
      };
    }
    let totalMembers = 0;
    for (const id of ids) totalMembers += this._instanceRects.get(id)?.memberCount || 0;
    return {
      count: ids.length,
      label: game.i18n.format("PP_PREFABS.Instance.MultiSelected", { count: ids.length }),
      memberCount: totalMembers,
      rotation: 0
    };
  }

  _notifyLocked() {
    const now = Date.now();
    if (now - this._lastLockWarnAt < 1800) return;
    this._lastLockWarnAt = now;
    ui.notifications.warn(game.i18n.localize("PP_PREFABS.Instance.LockedNotice"));
  }

  _getUnlockedSelectedIds() {
    const unlocked = [];
    let sawLocked = false;
    for (const id of this.selectedIds) {
      const entry = this._instanceRects.get(id);
      if (!entry) continue;
      if (entry.meta?.locked) sawLocked = true;
      else unlocked.push(id);
    }
    if (unlocked.length === 0 && sawLocked) {
      this._notifyLocked();
    }
    return unlocked;
  }

  /* -------------------------------------------- */
  /*  Pointer & Drag Handling                     */
  /* -------------------------------------------- */

  onClickLeft(event) {
    const pos = event.interactionData?.origin || event.getLocalPosition(canvas.stage);
    const hitId = this.hitTest(pos);
    const shift = Boolean(event.shiftKey || event.originalEvent?.shiftKey);

    // Close right-click HUD on any left-click (standard Foundry PlaceableHUD behavior)
    this.closeHud();

    if (!hitId) {
      if (!shift) this.deselectAll();
      return;
    }

    if (shift) {
      if (this.selectedIds.has(hitId)) this.selectedIds.delete(hitId);
      else this.selectedIds.add(hitId);
    } else {
      this.selectedIds.clear();
      this.selectedIds.add(hitId);
    }
    this.refreshOverlays();
  }

  /**
   * Right-click on a placed Prefab instance toggles its native Foundry-style Placeable HUD.
   */
  onClickRight(event) {
    const pos = event.interactionData?.origin || event.getLocalPosition(canvas.stage);
    const hitId = this.hitTest(pos);

    if (!hitId) {
      this.closeHud();
      return;
    }

    // Toggle off if already open for this exact instance
    if (this._hudInstanceId === hitId && this.hud?.rendered) {
      this.closeHud();
      return;
    }

    if (!this.selectedIds.has(hitId)) {
      this.selectedIds.clear();
      this.selectedIds.add(hitId);
      this.refreshOverlays();
    }
    this.openHud(hitId);
  }

  onDragStart(event) {
    this.cancelDrag();
    this.closeHud();
    const origin = event.interactionData?.origin || event.getLocalPosition(canvas.stage);
    const shift = Boolean(event.shiftKey || event.originalEvent?.shiftKey || game.keyboard?.isModifierActive?.("SHIFT"));
    const hitId = this.hitTest(origin);

    // Case 1: Dragging on empty canvas -> marquee box-select multiple Prefab instances
    if (!hitId) {
      this._dragState = {
        mode: "marquee",
        startPointer: { x: origin.x, y: origin.y },
        rect: { minX: origin.x, minY: origin.y, maxX: origin.x, maxY: origin.y },
        additive: shift
      };
      this._dragGfx = new PIXI.Graphics();
      this.layer.previewContainer.addChild(this._dragGfx);
      return;
    }

    // Case 2: Dragging directly on a placed Prefab instance -> select & drag-move unlocked instances
    if (!this.selectedIds.has(hitId)) {
      if (!shift) this.selectedIds.clear();
      this.selectedIds.add(hitId);
      this.refreshOverlays();
    }

    const primaryInfo = this._instanceRects.get(hitId);
    if (!primaryInfo) return;
    if (primaryInfo.meta?.locked) {
      this._notifyLocked();
      return;
    }

    const dragIds = Array.from(this.selectedIds).filter((id) => {
      const info = this._instanceRects.get(id);
      return info && !info.meta?.locked;
    });
    if (!dragIds.length) {
      this._notifyLocked();
      return;
    }

    this._dragState = {
      mode: "move",
      primaryId: hitId,
      dragIds,
      startPointer: { x: origin.x, y: origin.y },
      primaryStartAnchor: {
        x: Number(primaryInfo.meta.anchor?.x) || (primaryInfo.bounds.minX + primaryInfo.bounds.width / 2),
        y: Number(primaryInfo.meta.anchor?.y) || (primaryInfo.bounds.minY + primaryInfo.bounds.height / 2)
      },
      dx: 0,
      dy: 0
    };

    this._dragGfx = new PIXI.Graphics();
    this.layer.previewContainer.addChild(this._dragGfx);
  }

  onDragMove(event) {
    if (!this._dragState || !this._dragGfx) return;
    const dest = event.interactionData?.destination || event.getLocalPosition(canvas.stage);

    if (this._dragState.mode === "marquee") {
      const r = {
        minX: Math.min(this._dragState.startPointer.x, dest.x),
        minY: Math.min(this._dragState.startPointer.y, dest.y),
        maxX: Math.max(this._dragState.startPointer.x, dest.x),
        maxY: Math.max(this._dragState.startPointer.y, dest.y)
      };
      this._dragState.rect = r;
      this._dragGfx.clear();
      this._dragGfx.lineStyle(2, 0xc084fc, 0.9);
      this._dragGfx.beginFill(0x9333ea, 0.14);
      this._dragGfx.drawRect(r.minX, r.minY, r.maxX - r.minX, r.maxY - r.minY);
      this._dragGfx.endFill();
      return;
    }

    const free = Boolean(event.shiftKey || event.originalEvent?.shiftKey || game.keyboard?.isModifierActive?.("SHIFT"));
    const gridSize = canvas.scene?.grid?.size || 100;
    const primaryMeta = this._instanceRects.get(this._dragState.primaryId)?.meta;
    const snapMode = free ? "free" : (primaryMeta?.defaultSnap || getSetting("defaultSnapMode") || "half");

    const rawDx = dest.x - this._dragState.startPointer.x;
    const rawDy = dest.y - this._dragState.startPointer.y;
    const targetPrimary = snapAnchor(
      {
        x: this._dragState.primaryStartAnchor.x + rawDx,
        y: this._dragState.primaryStartAnchor.y + rawDy
      },
      gridSize,
      snapMode
    );

    this._dragState.dx = targetPrimary.x - this._dragState.primaryStartAnchor.x;
    this._dragState.dy = targetPrimary.y - this._dragState.primaryStartAnchor.y;

    this._dragGfx.clear();
    this._dragGfx.lineStyle(2.5, 0x38bdf8, 0.95);
    this._dragGfx.beginFill(0x38bdf8, 0.16);
    for (const id of this._dragState.dragIds) {
      const entry = this._instanceRects.get(id);
      if (!entry) continue;
      const b = entry.bounds;
      this._dragGfx.drawRoundedRect(b.minX + this._dragState.dx, b.minY + this._dragState.dy, b.width, b.height, 6);
      const ax = (Number(entry.meta.anchor?.x) || (b.minX + b.width / 2)) + this._dragState.dx;
      const ay = (Number(entry.meta.anchor?.y) || (b.minY + b.height / 2)) + this._dragState.dy;
      this._dragGfx.drawCircle(ax, ay, 7);
    }
    this._dragGfx.endFill();
  }

  async onDragDrop() {
    if (!this._dragState) return;
    const state = this._dragState;
    this.cancelDrag();

    if (state.mode === "marquee") {
      const r = state.rect;
      if (!state.additive) this.selectedIds.clear();
      for (const [id, entry] of this._instanceRects.entries()) {
        const b = entry.bounds;
        const intersects = b.minX <= r.maxX && b.maxX >= r.minX && b.minY <= r.maxY && b.maxY >= r.minY;
        if (intersects) this.selectedIds.add(id);
      }
      this.refreshOverlays();
      return;
    }

    const { dragIds, dx, dy } = state;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    if (this._busy) return;
    this._busy = true;
    try {
      const rotateShadows = Boolean(getSetting("rotateFaNexusShadows"));
      for (const id of dragIds) {
        const entry = this._instanceRects.get(id);
        if (!entry || entry.meta?.locked) continue;
        await transformPlacedInstance(canvas.scene, id, {
          targetAnchor: {
            x: (Number(entry.meta.anchor?.x) || 0) + dx,
            y: (Number(entry.meta.anchor?.y) || 0) + dy
          },
          deltaRotationDeg: 0,
          rotateFaNexusShadows: rotateShadows
        });
      }
      this.refreshOverlays();
    } finally {
      this._busy = false;
    }
  }

  onDragCancel() {
    this.cancelDrag();
  }

  cancelDrag() {
    this._dragState = null;
    if (this._dragGfx) {
      this._dragGfx.parent?.removeChild(this._dragGfx);
      this._dragGfx.destroy();
      this._dragGfx = null;
    }
  }

  /* -------------------------------------------- */
  /*  Keyboard, Wheel & HUD Actions               */
  /* -------------------------------------------- */

  onWheel(event) {
    if (this.selectedIds.size === 0) return false;
    const isCtrl = event.ctrlKey || event.metaKey || game.keyboard?.isModifierActive?.("CONTROL");
    if (!event.shiftKey && !isCtrl) return false;
    const rawDelta = Number(event.delta ?? event.deltaY ?? 0);
    if (!rawDelta) return false;
    const dir = rawDelta > 0 ? 1 : -1;
    const step = isCtrl ? 90 : 15;
    void this.rotateSelected(dir * step);
    return true;
  }

  async onDeleteKey() {
    if (this.selectedIds.size === 0) return;
    await this.deleteSelected();
  }

  async onCopyKey() {
    if (this.selectedIds.size === 0 || !canvas?.scene) return;
    const scene = canvas.scene;
    const grouped = groupSceneMembersByInstance(scene);
    const items = [];
    let sumX = 0;
    let sumY = 0;

    for (const id of this.selectedIds) {
      const entry = this._instanceRects.get(id);
      const members = grouped.get(id);
      if (!entry || !members || countMembers(members) === 0) continue;
      const level = resolveTargetLevel(scene, scene.levels?.get?.(entry.meta.levelId));
      const baseElevation = Number(level?.elevation?.bottom) || 0;
      const activeMembers = filterActiveInstanceMembers(members);
      const anchor = {
        x: Number(entry.meta.anchor?.x) || 0,
        y: Number(entry.meta.anchor?.y) || 0
      };
      const { blueprint } = serializeSelection({
        scene,
        selection: activeMembers,
        anchor,
        baseElevation,
        meta: {
          id: entry.meta.prefabId,
          name: entry.meta.prefabName,
          defaultSnap: entry.meta.defaultSnap || "half"
        }
      });
      sumX += anchor.x;
      sumY += anchor.y;
      items.push({
        blueprint,
        prefabUuid: entry.meta.prefabUuid || null,
        anchor,
        defaultSnap: entry.meta.defaultSnap || "half"
      });
    }

    if (!items.length) return;
    const centerX = sumX / items.length;
    const centerY = sumY / items.length;
    this._clipboardOrigin = { x: centerX, y: centerY, sceneId: scene.id };
    this._pasteStep = 0;
    this._clipboardSnapshots = items.map((it) => ({
      blueprint: it.blueprint,
      prefabUuid: it.prefabUuid,
      defaultSnap: it.defaultSnap,
      offsetX: it.anchor.x - centerX,
      offsetY: it.anchor.y - centerY
    }));

    ui.notifications.info(
      game.i18n.format("PP_PREFABS.Instance.Copied", { count: this._clipboardSnapshots.length })
    );
  }

  async onPasteKey() {
    if (!this._clipboardSnapshots.length || this._busy || !canvas?.scene) return;
    this._busy = true;
    try {
      const scene = canvas.scene;
      const gridSize = scene.grid?.size || 100;
      const snapMode = this._clipboardSnapshots[0]?.defaultSnap || getSetting("defaultSnapMode") || "half";
      const mousePos = canvas.mousePosition;
      let targetCenter;

      if (mousePos && Number.isFinite(mousePos.x) && Number.isFinite(mousePos.y)) {
        targetCenter = snapAnchor(mousePos, gridSize, snapMode);
      } else {
        this._pasteStep += 1;
        const base = (this._clipboardOrigin?.sceneId === scene.id)
          ? this._clipboardOrigin
          : (scene._viewPosition || { x: 1000, y: 1000 });
        targetCenter = snapAnchor(
          { x: base.x + gridSize * this._pasteStep, y: base.y + gridSize * this._pasteStep },
          gridSize,
          snapMode
        );
      }

      const scaleToGrid = Boolean(getSetting("scaleToTargetGrid"));
      const rotateShadows = Boolean(getSetting("rotateFaNexusShadows"));
      const nextSelected = [];

      for (const snap of this._clipboardSnapshots) {
        const scaleFactor = scaleToGrid ? (gridSize / (snap.blueprint.grid?.size || gridSize)) : 1;
        const res = await placeBlueprint(snap.blueprint, {
          targetScene: scene,
          targetAnchor: {
            x: Math.round(targetCenter.x + snap.offsetX * scaleFactor),
            y: Math.round(targetCenter.y + snap.offsetY * scaleFactor)
          },
          rotationDeg: 0,
          flipX: false,
          flipY: false,
          scaleToTargetGrid: scaleToGrid,
          rotateFaNexusShadows: rotateShadows,
          prefabUuid: snap.prefabUuid
        });
        if (res?.instanceId) nextSelected.push(res.instanceId);
      }
      if (nextSelected.length) {
        this.closeHud();
        this.selectedIds = new Set(nextSelected);
        this.refreshOverlays();
      }
    } finally {
      this._busy = false;
    }
  }

  async toggleLockSelected() {
    if (this.selectedIds.size === 0 || this._busy) return;
    const primaryId = this._hudInstanceId || Array.from(this.selectedIds)[0];
    const primaryLocked = Boolean(this._instanceRects.get(primaryId)?.meta?.locked);
    const nextLocked = !primaryLocked;

    this._busy = true;
    try {
      await setPlacedInstancesLocked(canvas.scene, Array.from(this.selectedIds), nextLocked);
      this.refreshOverlays();
    } finally {
      this._busy = false;
    }
  }

  async rotateSelected(deltaDeg) {
    if (this.selectedIds.size === 0 || this._busy) return;
    const targets = this._getUnlockedSelectedIds();
    if (!targets.length) return;

    this._busy = true;
    try {
      const rotateShadows = Boolean(getSetting("rotateFaNexusShadows"));
      for (const id of targets) {
        await transformPlacedInstance(canvas.scene, id, {
          deltaRotationDeg: deltaDeg,
          rotateFaNexusShadows: rotateShadows
        });
      }
      this.refreshOverlays();
    } finally {
      this._busy = false;
    }
  }

  async flipSelected({ flipX = false, flipY = false } = {}) {
    if (this.selectedIds.size === 0 || this._busy) return;
    const targets = this._getUnlockedSelectedIds();
    if (!targets.length) return;

    this._busy = true;
    try {
      const rotateShadows = Boolean(getSetting("rotateFaNexusShadows"));
      for (const id of targets) {
        await transformPlacedInstance(canvas.scene, id, {
          flipX,
          flipY,
          rotateFaNexusShadows: rotateShadows
        });
      }
      this.refreshOverlays();
    } finally {
      this._busy = false;
    }
  }

  async duplicateSelected() {
    if (this.selectedIds.size === 0 || this._busy) return;
    this._busy = true;
    try {
      const gridSize = canvas.scene?.grid?.size || 100;
      const createdIds = [];
      for (const id of this.selectedIds) {
        const res = await duplicatePlacedInstance(canvas.scene, id, {
          offset: { x: gridSize, y: gridSize }
        });
        if (res?.instanceId) createdIds.push(res.instanceId);
      }
      if (createdIds.length) {
        this.closeHud();
        this.selectedIds = new Set(createdIds);
        this.refreshOverlays();
        ui.notifications.info(game.i18n.localize("PP_PREFABS.Instance.Duplicated"));
      }
    } finally {
      this._busy = false;
    }
  }

  async unlinkSelected() {
    if (this.selectedIds.size === 0 || this._busy) return;
    const targets = this._getUnlockedSelectedIds();
    if (!targets.length) return;

    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize("PP_PREFABS.Instance.UnlinkTitle") },
      content: `<p>${game.i18n.format("PP_PREFABS.Instance.UnlinkBody", { count: targets.length })}</p>`
    });
    if (!confirmed) return;

    this._busy = true;
    try {
      this.closeHud();
      await unlinkPlacedInstances(canvas.scene, targets);
      for (const id of targets) this.selectedIds.delete(id);
      this.refreshOverlays();
      ui.notifications.info(game.i18n.localize("PP_PREFABS.Instance.Unlinked"));
    } finally {
      this._busy = false;
    }
  }

  async deleteSelected() {
    if (this.selectedIds.size === 0 || this._busy) return;
    const targets = this._getUnlockedSelectedIds();
    if (!targets.length) return;

    let memberCount = 0;
    for (const id of targets) memberCount += this._instanceRects.get(id)?.memberCount || 0;
    const label = targets.length === 1
      ? (this._instanceRects.get(targets[0])?.meta?.prefabName || "Prefab")
      : game.i18n.format("PP_PREFABS.Instance.MultiSelected", { count: targets.length });

    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize("PP_PREFABS.Instance.DeleteTitle") },
      content: `<p>${game.i18n.format("PP_PREFABS.Instance.DeleteBody", {
        label: foundry.utils.escapeHTML(label),
        members: memberCount
      })}</p>`
    });
    if (!confirmed) return;

    this._busy = true;
    try {
      this.closeHud();
      await deletePlacedInstances(canvas.scene, targets);
      for (const id of targets) this.selectedIds.delete(id);
      this.refreshOverlays();
    } finally {
      this._busy = false;
    }
  }

  /**
   * Save live modifications on a placed instance back into its source World Prefab (or as a new Prefab).
   */
  async saveSelectedBackToPrefab() {
    if (this.selectedIds.size !== 1 || this._busy) return;
    const [instanceId] = this.selectedIds;
    const entry = this._instanceRects.get(instanceId);
    if (!entry) return;
    if (entry.meta?.locked) {
      this._notifyLocked();
      return;
    }

    const scene = canvas.scene;
    const rawMembers = getInstanceMembers(scene, instanceId);
    const activeMembers = filterActiveInstanceMembers(rawMembers);
    const level = resolveTargetLevel(scene, scene.levels?.get?.(entry.meta.levelId));
    const baseElevation = Number(level?.elevation?.bottom) || 0;

    // Check if source prefab exists as editable World JournalEntry
    const existingLoaded = entry.meta.prefabUuid
      ? await PrefabRepository.getBlueprint(entry.meta.prefabUuid)
      : await PrefabRepository.getBlueprint(entry.meta.prefabId);
    const canOverwrite = existingLoaded && existingLoaded.sourceType === "world";

    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize("PP_PREFABS.Instance.SaveBackTitle") },
      content: `<p>${game.i18n.format(
        canOverwrite ? "PP_PREFABS.Instance.SaveBackOverwriteBody" : "PP_PREFABS.Instance.SaveBackNewBody",
        { name: foundry.utils.escapeHTML(existingLoaded?.blueprint?.name || entry.meta.prefabName || "Prefab") }
      )}</p>`
    });
    if (!confirmed) return;

    this._busy = true;
    try {
      const prevBp = existingLoaded?.blueprint;
      const gridSize = scene.grid?.size || 100;
      const membersForSave = canOverwrite
        ? untransformMembersForSave(activeMembers, entry.meta, {
          sceneId: scene.id,
          gridSize,
          rotateFaNexusShadows: Boolean(getSetting("rotateFaNexusShadows"))
        })
        : activeMembers;

      const { blueprint } = serializeSelection({
        scene,
        selection: membersForSave,
        anchor: entry.meta.anchor,
        baseElevation,
        meta: {
          id: canOverwrite ? prevBp.id : undefined,
          name: prevBp?.name || entry.meta.prefabName || "Prefab",
          description: prevBp?.description || "",
          category: prevBp?.category,
          tags: prevBp?.tags || [],
          defaultSnap: prevBp?.defaultSnap || entry.meta.defaultSnap || "half",
          createdAt: canOverwrite ? prevBp.createdAt : Date.now()
        }
      });

      const thumb = await captureCanvasThumbnail({
        bounds: entry.bounds,
        prefabId: blueprint.id,
        scene,
        selection: activeMembers
      });
      if (thumb) blueprint.thumbnail = thumb;

      const saved = await PrefabRepository.saveWorldPrefab(blueprint, {
        existingUuid: canOverwrite ? existingLoaded.uuid : null
      });
      ui.notifications.info(
        game.i18n.format("PP_PREFABS.Studio.SavedSuccess", { name: saved.blueprint.name })
      );
    } finally {
      this._busy = false;
    }
  }

  _attachKeyListener() {
    this._detachKeyListener();
    this._boundKeyDown = (event) => {
      if (!this.layer?.active || this.layer.ghostPreview?.active || this.selectedIds.size === 0) return;
      const tag = event.target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || event.target?.isContentEditable) return;

      const key = event.key.toLowerCase();
      if (key === "q") {
        event.preventDefault();
        void this.rotateSelected(-90);
      } else if (key === "e") {
        event.preventDefault();
        void this.rotateSelected(90);
      } else if (key === "f") {
        event.preventDefault();
        void this.flipSelected({ flipX: true });
      } else if (key === "g") {
        event.preventDefault();
        void this.flipSelected({ flipY: true });
      } else if (key === "escape") {
        event.preventDefault();
        if (this.hud?.rendered) this.closeHud();
        else this.deselectAll();
      }
    };
    window.addEventListener("keydown", this._boundKeyDown, true);
  }

  _detachKeyListener() {
    if (this._boundKeyDown) {
      window.removeEventListener("keydown", this._boundKeyDown, true);
      this._boundKeyDown = null;
    }
  }
}
