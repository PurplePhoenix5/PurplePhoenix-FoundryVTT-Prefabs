import { PLACEABLE_COLLECTIONS } from "../constants.js";
import { resolveTargetLevel } from "../core/placement-engine.js";
import { computeDocumentBounds } from "../core/transform.js";
import { CaptureDialog } from "../apps/capture-dialog.js";

function docMatchesLevel(doc, docName, activeLevelId) {
  if (!activeLevelId) return true;
  if (docName === "Token") {
    return !doc.level || doc.level === activeLevelId;
  }
  const levels = doc.levels;
  if (!levels) return true;
  if (levels instanceof Set) return levels.size === 0 || levels.has(activeLevelId);
  if (Array.isArray(levels)) return levels.length === 0 || levels.includes(activeLevelId);
  return true;
}

function rectIntersects(a, b) {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

/**
 * Compute world AABB of a single placeable document (covers all 6 types & all 10 v14 Region shapes).
 */
function getDocWorldBounds(doc, collectionKey, docName, gridSize) {
  if (docName === "AmbientLight" || docName === "AmbientSound") {
    const x = Number(doc.x);
    const y = Number(doc.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { minX: x, minY: y, maxX: x, maxY: y, width: 0, height: 0 };
  }
  if (docName === "Region" && (!Array.isArray(doc.shapes) || doc.shapes.length === 0)) {
    return null;
  }
  const bounds = computeDocumentBounds({ [collectionKey]: [{ data: doc }] }, gridSize);
  return bounds;
}

/**
 * Collect all currently controlled placeables across Foundry's standard layers
 * ("Aus aktueller Auswahl Prefab erstellen").
 */
export function collectCurrentLayerSelection() {
  const selection = {
    tiles: [],
    walls: [],
    lights: [],
    sounds: [],
    tokens: [],
    regions: []
  };

  for (const { key, layerName } of PLACEABLE_COLLECTIONS) {
    const layer = canvas?.[layerName];
    const controlled = layer?.controlled || [];
    for (const placeable of controlled) {
      if (placeable?.document) selection[key].push(placeable.document);
    }
  }
  return selection;
}

/**
 * Marquee drag-selection tool on PrefabsLayer for capturing a rectangular region of a map
 * into a new Prefab (either saving directly or opening in Studio to refine).
 */
export class CaptureTool {
  constructor(layer) {
    this.layer = layer;
    this._origin = null;
    this._rect = null;
    this._gfx = null;
    this._label = null;
    this._candidates = null;
  }

  onDragStart(event) {
    this.cancel();
    const origin = event.interactionData?.origin || event.getLocalPosition(canvas.stage);
    this._origin = { x: origin.x, y: origin.y };
    this._rect = { minX: origin.x, minY: origin.y, maxX: origin.x, maxY: origin.y };
    this._candidates = this._prepareCandidates();

    this._gfx = new PIXI.Graphics();
    this._label = new PIXI.Text("", new PIXI.TextStyle({
      fontFamily: "Signika, sans-serif",
      fontSize: 13,
      fontWeight: "bold",
      fill: "#f3e8ff",
      stroke: "#0f172a",
      strokeThickness: 3
    }));

    this.layer.captureContainer.addChild(this._gfx, this._label);
  }

  onDragMove(event) {
    if (!this._origin || !this._gfx) return;
    const dest = event.interactionData?.destination || event.getLocalPosition(canvas.stage);
    this._rect = {
      minX: Math.min(this._origin.x, dest.x),
      minY: Math.min(this._origin.y, dest.y),
      maxX: Math.max(this._origin.x, dest.x),
      maxY: Math.max(this._origin.y, dest.y)
    };

    const w = this._rect.maxX - this._rect.minX;
    const h = this._rect.maxY - this._rect.minY;

    this._gfx.clear();
    this._gfx.lineStyle(2.5, 0x38bdf8, 0.95);
    this._gfx.beginFill(0x38bdf8, 0.12);
    this._gfx.drawRect(this._rect.minX, this._rect.minY, w, h);
    this._gfx.endFill();

    if (this._label) {
      let total = 0;
      for (const c of this._candidates || []) {
        if (rectIntersects(c.bounds, this._rect)) total += 1;
      }
      this._label.text = `${total} ${game.i18n.localize("PP_PREFABS.Common.Objects")}`;
      this._label.position.set(this._rect.minX + 8, this._rect.minY + 6);
    }
  }

  async onDragDrop() {
    if (!this._rect) return;
    const rect = { ...this._rect };
    const candidates = this._candidates;
    this.cancel();

    if ((rect.maxX - rect.minX) < 12 && (rect.maxY - rect.minY) < 12) return;

    const selection = this._collectInRect(rect, candidates);
    const total = PLACEABLE_COLLECTIONS.reduce((sum, { key }) => sum + selection[key].length, 0);
    if (total === 0) {
      ui.notifications.warn(game.i18n.localize("PP_PREFABS.Capture.EmptyArea"));
      return;
    }

    new CaptureDialog({ scene: canvas.scene, selection }).render({ force: true });
  }

  cancel() {
    this._origin = null;
    this._rect = null;
    this._candidates = null;
    if (this._gfx) {
      this._gfx.parent?.removeChild(this._gfx);
      this._gfx.destroy();
      this._gfx = null;
    }
    if (this._label) {
      this._label.parent?.removeChild(this._label);
      this._label.destroy();
      this._label = null;
    }
  }

  _prepareCandidates() {
    const scene = canvas.scene;
    const gridSize = scene?.grid?.size || 100;
    const activeLevelId = resolveTargetLevel(scene)?.id;
    const candidates = [];

    for (const { key, documentName } of PLACEABLE_COLLECTIONS) {
      for (const doc of scene?.[key]?.contents || []) {
        if (!docMatchesLevel(doc, documentName, activeLevelId)) continue;
        const bounds = getDocWorldBounds(doc, key, documentName, gridSize);
        if (bounds) candidates.push({ key, doc, bounds });
      }
    }
    return candidates;
  }

  _collectInRect(rect, precomputed = null) {
    const result = {
      tiles: [],
      walls: [],
      lights: [],
      sounds: [],
      tokens: [],
      regions: []
    };

    const list = precomputed || this._prepareCandidates();
    for (const item of list) {
      if (rectIntersects(item.bounds, rect)) {
        result[item.key].push(item.doc);
      }
    }
    return result;
  }
}
