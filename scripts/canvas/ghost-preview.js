import { MODULE_ID } from "../constants.js";
import { placeBlueprint } from "../core/placement-engine.js";
import { isOverheadTileEntry, normalizeBlueprint } from "../core/schema.js";
import {
  normalizeAngle,
  snapAnchor,
  transformLightData,
  transformRegionData,
  transformSoundData,
  transformTileData,
  transformTokenData,
  transformWallData
} from "../core/transform.js";
import { getSetting } from "../settings.js";

function rectCornersPolygon(x, y, w, h, rotDeg = 0, ax = 0, ay = 0) {
  const rad = ((Number(rotDeg) || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const local = [
    [-ax * w, -ay * h],
    [(1 - ax) * w, -ay * h],
    [(1 - ax) * w, (1 - ay) * h],
    [-ax * w, (1 - ay) * h]
  ];
  const pts = [];
  for (const [lx, ly] of local) {
    pts.push(x + (lx * cos - ly * sin), y + (lx * sin + ly * cos));
  }
  return pts;
}

/**
 * Interactive PIXI Ghost-Preview & multi-stamping controller rendered inside PrefabsLayer.
 */
export class GhostPreview {
  constructor(layer) {
    this.layer = layer;
    this.active = false;
    this.blueprint = null;
    this.prefabUuid = null;
    this.rotation = 0;
    this.flipX = false;
    this.flipY = false;
    this.position = { x: 0, y: 0 };
    this.container = null;
    this._statusEl = null;
    this._boundMove = null;
    this._boundKeyDown = null;
    this._placing = false;
    this._textureCache = new Map();
    this._renderSeq = 0;
  }

  /**
   * Enter live ghost-preview placement mode for a Blueprint.
   */
  async start(rawBlueprint, { prefabUuid = null } = {}) {
    this.stop();
    if (!canvas?.ready || !canvas.scene) return;

    this.blueprint = normalizeBlueprint(rawBlueprint);
    this.prefabUuid = prefabUuid;
    this.rotation = 0;
    this.flipX = false;
    this.flipY = false;
    this.active = true;

    const pointerWorld = canvas.mousePosition || canvas.scene._viewPosition || { x: 1000, y: 1000 };
    this.position = this._computeSnappedAnchor(pointerWorld, false);

    this.container = new PIXI.Container();
    this.container.name = "pp-prefabs-ghost-preview";
    this.container.eventMode = "none";
    this.layer.previewContainer.addChild(this.container);

    this._mountStatusBar();
    await this._rebuildGraphics();
    this._attachListeners();
    Hooks.callAll("ppPrefabsStampStateChanged", {
      active: true,
      blueprint: this.blueprint,
      prefabUuid: this.prefabUuid
    });
  }

  /**
   * Exit ghost-preview placement mode and release PIXI objects & DOM listeners.
   */
  stop() {
    if (!this.active && !this.container) return;
    this.active = false;
    this.blueprint = null;
    this.prefabUuid = null;
    this._detachListeners();
    this._unmountStatusBar();
    if (this.container) {
      this.container.parent?.removeChild(this.container);
      this.container.destroy({ children: true });
      this.container = null;
    }
    Hooks.callAll("ppPrefabsStampStateChanged", { active: false, blueprint: null, prefabUuid: null });
  }

  rotateBy(deltaDeg) {
    if (!this.active) return;
    this.rotation = normalizeAngle(this.rotation + deltaDeg);
    this._updateStatusBar();
    void this._rebuildGraphics();
  }

  toggleFlipX() {
    if (!this.active) return;
    // World-space horizontal flip on the left: F_x * R(rot) * S = R(-rot) * F_x * S
    this.rotation = normalizeAngle(-this.rotation);
    this.flipX = !this.flipX;
    this._updateStatusBar();
    void this._rebuildGraphics();
  }

  toggleFlipY() {
    if (!this.active) return;
    // World-space vertical flip on the left: F_y * R(rot) * S = R(-rot) * F_y * S
    this.rotation = normalizeAngle(-this.rotation);
    this.flipY = !this.flipY;
    this._updateStatusBar();
    void this._rebuildGraphics();
  }

  onWheel(event) {
    if (!this.active) return false;
    const rawDelta = Number(event.delta ?? event.deltaY ?? 0);
    if (!rawDelta) return false;
    const dir = rawDelta > 0 ? 1 : -1;
    const isCtrl = event.ctrlKey || event.metaKey || game.keyboard?.isModifierActive?.("CONTROL");
    const step = isCtrl ? 90 : (event.shiftKey ? 15 : 45);
    this.rotateBy(dir * step);
    return true;
  }

  /**
   * Stamp one complete instance at the current ghost anchor & transform.
   * Keeps GhostPreview active so the GM can stamp multiple instances quickly.
   */
  async commitStamp() {
    if (!this.active || !this.blueprint || this._placing) return;
    this._placing = true;
    try {
      const result = await placeBlueprint(this.blueprint, {
        targetScene: canvas.scene,
        targetAnchor: { ...this.position },
        rotationDeg: this.rotation,
        flipX: this.flipX,
        flipY: this.flipY,
        scaleToTargetGrid: Boolean(getSetting("scaleToTargetGrid")),
        rotateFaNexusShadows: Boolean(getSetting("rotateFaNexusShadows")),
        tagAsInstance: true,
        prefabUuid: this.prefabUuid
      });
      this.layer.instanceController?.refreshOverlays();
      return result;
    } catch (err) {
      console.error(`${MODULE_ID} | Failed to place prefab:`, err);
      ui.notifications.error(game.i18n.format("PP_PREFABS.Errors.PlacementFailed", { error: err.message }));
      return null;
    } finally {
      this._placing = false;
    }
  }

  _computeSnappedAnchor(worldPoint, freeOverride = false) {
    const gridSize = canvas.scene?.grid?.size || 100;
    const mode = freeOverride ? "free" : (this.blueprint?.defaultSnap || getSetting("defaultSnapMode") || "half");
    return snapAnchor(worldPoint, gridSize, mode);
  }

  _attachListeners() {
    this._detachListeners();

    this._boundMove = (event) => {
      if (!this.active || !this.container) return;
      const worldPt = event.getLocalPosition(canvas.stage);
      const shiftHeld = Boolean(event.shiftKey || event.originalEvent?.shiftKey);
      const snapped = this._computeSnappedAnchor(worldPt, shiftHeld);
      if (snapped.x !== this.position.x || snapped.y !== this.position.y) {
        this.position = snapped;
        this.container.position.set(this.position.x, this.position.y);
      }
    };

    this._boundKeyDown = (event) => {
      if (!this.active) return;
      // Don't hijack typing inside inputs/textareas
      const tag = event.target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || event.target?.isContentEditable) return;

      const key = event.key.toLowerCase();
      if (key === "escape") {
        event.preventDefault();
        this.stop();
      } else if (key === "q") {
        event.preventDefault();
        this.rotateBy(-90);
      } else if (key === "e") {
        event.preventDefault();
        this.rotateBy(90);
      } else if (key === "f") {
        event.preventDefault();
        this.toggleFlipX();
      } else if (key === "g") {
        event.preventDefault();
        this.toggleFlipY();
      }
    };

    canvas.stage?.on("pointermove", this._boundMove);
    window.addEventListener("keydown", this._boundKeyDown, true);
  }

  _detachListeners() {
    if (this._boundMove) canvas.stage?.off("pointermove", this._boundMove);
    if (this._boundKeyDown) window.removeEventListener("keydown", this._boundKeyDown, true);
    this._boundMove = null;
    this._boundKeyDown = null;
  }

  async _loadTextureSafe(src) {
    if (!src) return null;
    if (this._textureCache.has(src)) return this._textureCache.get(src);
    try {
      const loader = foundry.canvas?.loadTexture || globalThis.loadTexture;
      const tex = loader ? await loader(src) : PIXI.Texture.from(src);
      const source = tex?.baseTexture?.resource?.source;
      if (typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement) {
        source.muted = true;
        source.loop = true;
        void source.play?.().catch(() => {});
      }
      if (tex) this._textureCache.set(src, tex);
      return tex || null;
    } catch {
      return null;
    }
  }

  /**
   * Rebuild ghost sprites & schematic overlays centered around local (0, 0),
   * then position container at `this.position` for zero-cost mousemove tracking.
   */
  async _rebuildGraphics() {
    if (!this.active || !this.blueprint || !this.container) return;
    const seq = ++this._renderSeq;

    const srcGridSize = this.blueprint.grid.size || 100;
    const dstGridSize = canvas.scene?.grid?.size || srcGridSize;
    const scale = getSetting("scaleToTargetGrid") ? (dstGridSize / srcGridSize) : 1;

    const opts = {
      originAnchor: { x: 0, y: 0 },
      targetAnchor: { x: 0, y: 0 },
      rotationDeg: this.rotation,
      flipX: this.flipX,
      flipY: this.flipY,
      scale,
      srcGridSize,
      dstGridSize
    };

    // Pre-load unique tile & token textures asynchronously
    const texSources = new Set();
    for (const t of this.blueprint.documents.tiles || []) {
      if (t.data?.texture?.src) texSources.add(t.data.texture.src);
    }
    for (const tok of this.blueprint.documents.tokens || []) {
      if (tok.data?.texture?.src) texSources.add(tok.data.texture.src);
    }
    await Promise.all(Array.from(texSources).map((s) => this._loadTextureSafe(s)));

    // Abort if another rebuild superseded this one or mode ended
    if (!this.active || !this.container || seq !== this._renderSeq) return;

    this.container.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.container.position.set(this.position.x, this.position.y);

    const spriteLayer = new PIXI.Container();
    const vectorGfx = new PIXI.Graphics();
    this.container.addChild(spriteLayer, vectorGfx);

    // 1. Tiles (sorted by elevationOffset then sort; v14 Tile x/y is anchor point, default 0.5/0.5)
    const sortedTiles = [...(this.blueprint.documents.tiles || [])].sort(
      (a, b) => ((a.elevationOffset || 0) - (b.elevationOffset || 0)) || ((a.data?.sort || 0) - (b.data?.sort || 0))
    );
    for (const entry of sortedTiles) {
      const td = transformTileData(entry.data, opts);
      const isHidden = Boolean(entry.data?.hidden);
      const rawAlpha = Number(td.alpha ?? 1);
      if (isHidden && rawAlpha <= 0) continue;

      const tex = this._textureCache.get(td.texture?.src);
      const ax = Number(td.texture?.anchorX ?? 0.5);
      const ay = Number(td.texture?.anchorY ?? 0.5);
      const overhead = isOverheadTileEntry(entry);

      if (tex) {
        const sprite = new PIXI.Sprite(tex);
        sprite.anchor.set(ax, ay);
        sprite.position.set(td.x, td.y);
        sprite.width = td.width * Math.abs(Number(td.texture?.scaleX ?? 1) || 1);
        sprite.height = td.height * Math.abs(Number(td.texture?.scaleY ?? 1) || 1);
        if ((td.texture?.scaleX ?? 1) < 0) sprite.scale.x *= -1;
        if ((td.texture?.scaleY ?? 1) < 0) sprite.scale.y *= -1;
        sprite.angle = td.rotation || 0;
        sprite.alpha = isHidden
          ? Math.min(0.18, rawAlpha * 0.25)
          : Math.min(0.82, rawAlpha * (overhead ? 0.55 : 0.78));
        if (td.texture?.tint) {
          try { sprite.tint = Color.from(td.texture.tint).valueOf(); } catch { /* ignore */ }
        }
        spriteLayer.addChild(sprite);
      } else {
        vectorGfx.lineStyle(1.5, overhead ? 0x38bdf8 : 0xa855f7, isHidden ? 0.35 : 0.8);
        vectorGfx.beginFill(overhead ? 0x38bdf8 : 0xa855f7, isHidden ? 0.05 : 0.12);
        vectorGfx.drawPolygon(rectCornersPolygon(td.x, td.y, td.width, td.height, td.rotation, ax, ay));
        vectorGfx.endFill();
      }
    }

    // 2. Tokens
    for (const entry of this.blueprint.documents.tokens || []) {
      const tk = transformTokenData(entry.data, opts);
      const wPx = (tk.width || 1) * dstGridSize;
      const hPx = (tk.height || 1) * dstGridSize;
      const cx = tk.x + wPx / 2;
      const cy = tk.y + hPx / 2;
      const tex = this._textureCache.get(tk.texture?.src);

      if (tex) {
        const sprite = new PIXI.Sprite(tex);
        sprite.anchor.set(0.5, 0.5);
        sprite.position.set(cx, cy);
        sprite.width = wPx * Math.abs(tk.texture?.scaleX ?? 1);
        sprite.height = hPx * Math.abs(tk.texture?.scaleY ?? 1);
        if ((tk.texture?.scaleX ?? 1) < 0) sprite.scale.x *= -1;
        if ((tk.texture?.scaleY ?? 1) < 0) sprite.scale.y *= -1;
        sprite.angle = tk.rotation || 0;
        sprite.alpha = 0.8;
        spriteLayer.addChild(sprite);
      }
      vectorGfx.lineStyle(2, 0xf97316, 0.9);
      vectorGfx.drawCircle(cx, cy, Math.min(wPx, hPx) * 0.45);
    }

    // 3. Regions (all 10 v14 shapes including rotated rectangles)
    const drawGhostShape = (s) => {
      if (!s || typeof s !== "object") return;
      if (s.type === "rectangle") {
        vectorGfx.drawPolygon(
          rectCornersPolygon(s.x, s.y, s.width, s.height, s.rotation || 0, s.anchorX ?? 0, s.anchorY ?? 0)
        );
      } else if (s.type === "circle") {
        vectorGfx.drawCircle(s.x, s.y, s.radius);
      } else if (s.type === "ring") {
        vectorGfx.drawCircle(s.x, s.y, (s.radius || 0) + (s.outerWidth || 0));
      } else if (s.type === "ellipse") {
        vectorGfx.drawPolygon(
          rectCornersPolygon(s.x, s.y, (s.radiusX || 0) * 2, (s.radiusY || 0) * 2, s.rotation || 0, 0.5, 0.5)
        );
      } else if (s.type === "cone") {
        const rad = ((Number(s.rotation) || 0) * Math.PI) / 180;
        const halfArc = (((Number(s.angle) || 60) * Math.PI) / 180) / 2;
        const r = Number(s.radius) || 0;
        const pts = [s.x, s.y];
        const steps = 8;
        for (let i = 0; i <= steps; i += 1) {
          const a = (rad - halfArc) + ((2 * halfArc * i) / steps);
          pts.push(s.x + Math.cos(a) * r, s.y + Math.sin(a) * r);
        }
        vectorGfx.drawPolygon(pts);
      } else if (s.type === "line") {
        vectorGfx.drawPolygon(
          rectCornersPolygon(s.x, s.y, s.length || 0, Math.max(4, s.width || 8), s.rotation || 0, 0, 0.5)
        );
      } else if (s.type === "polygon" && Array.isArray(s.points) && s.points.length >= 6) {
        vectorGfx.drawPolygon(s.points);
      } else if (s.type === "token") {
        vectorGfx.drawRect(s.x, s.y, (s.width || 1) * dstGridSize, (s.height || 1) * dstGridSize);
      } else if (s.type === "grid" && Array.isArray(s.offsets)) {
        for (const off of s.offsets) {
          vectorGfx.drawRect((off.j || 0) * dstGridSize, (off.i || 0) * dstGridSize, dstGridSize, dstGridSize);
        }
      } else if (s.type === "emanation" && s.base) {
        drawGhostShape(s.base);
      }
    };

    for (const entry of this.blueprint.documents.regions || []) {
      const rd = transformRegionData(entry.data, opts);
      let regColor = 0xa78bfa;
      try { if (rd.color) regColor = Color.from(rd.color).valueOf(); } catch { /* ignore */ }
      vectorGfx.lineStyle(2, regColor, 0.85);
      vectorGfx.beginFill(regColor, 0.14);
      for (const s of rd.shapes || []) drawGhostShape(s);
      vectorGfx.endFill();
    }

    // 4. Lights
    const gridDist = canvas.scene?.grid?.distance || 5;
    for (const entry of this.blueprint.documents.lights || []) {
      const ld = transformLightData(entry.data, opts);
      let col = 0xffbe55;
      try { if (ld.config?.color) col = Color.from(ld.config.color).valueOf(); } catch { /* ignore */ }
      const dimPx = ((ld.config?.dim || 10) / gridDist) * dstGridSize;
      vectorGfx.lineStyle(1.5, col, 0.6);
      vectorGfx.beginFill(col, 0.12);
      vectorGfx.drawCircle(ld.x, ld.y, Math.max(12, dimPx));
      vectorGfx.endFill();
      vectorGfx.beginFill(col, 0.95);
      vectorGfx.drawCircle(ld.x, ld.y, 6);
      vectorGfx.endFill();
    }

    // 5. Sounds
    for (const entry of this.blueprint.documents.sounds || []) {
      const sd = transformSoundData(entry.data, opts);
      const radPx = ((sd.radius || 10) / gridDist) * dstGridSize;
      vectorGfx.lineStyle(1.5, 0x4ade80, 0.75);
      vectorGfx.beginFill(0x4ade80, 0.08);
      vectorGfx.drawCircle(sd.x, sd.y, Math.max(12, radPx));
      vectorGfx.endFill();
      vectorGfx.beginFill(0x4ade80, 0.95);
      vectorGfx.drawCircle(sd.x, sd.y, 5);
      vectorGfx.endFill();
    }

    // 6. Walls (color-coded)
    for (const entry of this.blueprint.documents.walls || []) {
      const wd = transformWallData(entry.data, opts);
      const [x0, y0, x1, y1] = wd.c || [0, 0, 0, 0];
      const color = wd.door === 2
        ? 0xa612d4
        : (wd.door === 1 ? 0x6666ee : 0xffffbb);
      vectorGfx.lineStyle(wd.door ? 4 : 3, color, 0.95);
      vectorGfx.moveTo(x0, y0);
      vectorGfx.lineTo(x1, y1);
    }

    // 7. Anchor Crosshair at (0, 0)
    vectorGfx.lineStyle(2.5, 0xe6b84c, 1);
    vectorGfx.drawCircle(0, 0, 12);
    vectorGfx.moveTo(-20, 0);
    vectorGfx.lineTo(20, 0);
    vectorGfx.moveTo(0, -20);
    vectorGfx.lineTo(0, 20);
  }

  _mountStatusBar() {
    this._unmountStatusBar();
    const el = document.createElement("div");
    el.id = "pp-prefabs-stamp-pill";
    el.className = "pp-stamp-pill";
    document.body.appendChild(el);
    this._statusEl = el;
    this._updateStatusBar();
  }

  _updateStatusBar() {
    if (!this._statusEl || !this.blueprint) return;
    const mirrorFlags = [
      this.flipX ? "H" : "",
      this.flipY ? "V" : ""
    ].filter(Boolean).join("+");
    const mirrorBadge = mirrorFlags ? `<span class="pp-stamp-pill__tag">⇄ ${mirrorFlags}</span>` : "";

    this._statusEl.innerHTML = `
      <span class="pp-stamp-pill__title">
        <i class="fa-solid fa-stamp"></i>
        <strong>${foundry.utils.escapeHTML(this.blueprint.name)}</strong>
      </span>
      <span class="pp-stamp-pill__tag">${Math.round(this.rotation)}°</span>
      ${mirrorBadge}
      <span class="pp-stamp-pill__hints">${game.i18n.localize("PP_PREFABS.Ghost.ShortcutsHint")}</span>
      <button type="button" class="pp-stamp-pill__close" title="${game.i18n.localize("PP_PREFABS.Common.Cancel")}">
        <i class="fa-solid fa-xmark"></i>
      </button>
    `;
    this._statusEl.querySelector(".pp-stamp-pill__close")?.addEventListener("click", () => this.stop());
  }

  _unmountStatusBar() {
    this._statusEl?.remove();
    this._statusEl = null;
  }
}
