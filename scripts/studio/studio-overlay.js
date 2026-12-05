import { PLACEABLE_COLLECTIONS } from "../constants.js";
import { computeDocumentBounds, snapAnchor } from "../core/transform.js";

/**
 * Persistent PIXI overlay rendered directly on `canvas.interface` during Studio Mode.
 * Because it lives outside any single InteractionLayer, it stays visible even when the GM
 * switches between Tiles, Walls, Lights, Sounds, Tokens, Regions, or FA Nexus tools.
 */
export class StudioOverlay {
  constructor() {
    this.container = null;
    this.boundsGfx = null;
    this.anchorGfx = null;
    this.anchorLabel = null;
    this.pickPreviewGfx = null;
    this._pickingAnchor = false;
    this._pickCallback = null;
    this._boundPointerMove = null;
    this._boundPointerDown = null;
    this._boundKeyDown = null;
  }

  mount(anchor) {
    this.unmount();
    if (!canvas?.ready || !canvas.interface) return;

    this.container = new PIXI.Container();
    this.container.name = "pp-prefabs-studio-overlay";
    this.container.eventMode = "none";
    this.container.zIndex = 900;

    this.boundsGfx = new PIXI.Graphics();
    this.anchorGfx = new PIXI.Graphics();
    this.pickPreviewGfx = new PIXI.Graphics();

    const style = new PIXI.TextStyle({
      fontFamily: "Signika, sans-serif",
      fontSize: 13,
      fontWeight: "bold",
      fill: "#f3e8ff",
      stroke: "#1e1b4b",
      strokeThickness: 3
    });
    this.anchorLabel = new PIXI.Text("Anker (0,0)", style);
    this.anchorLabel.anchor.set(0, 1);

    this.container.addChild(this.boundsGfx, this.anchorGfx, this.anchorLabel, this.pickPreviewGfx);
    canvas.interface.addChild(this.container);
    this.refresh(anchor);
  }

  unmount() {
    this.cancelAnchorPick();
    if (this.container) {
      this.container.parent?.removeChild(this.container);
      this.container.destroy({ children: true });
    }
    this.container = null;
    this.boundsGfx = null;
    this.anchorGfx = null;
    this.anchorLabel = null;
    this.pickPreviewGfx = null;
  }

  setVisible(visible) {
    if (this.container) this.container.visible = Boolean(visible);
  }

  /**
   * Redraw content bounding box & anchor crosshair at world coordinates `anchor`.
   */
  refresh(anchor, precomputedWorldBounds = null, precomputedTotal = null) {
    if (!this.container || !canvas?.ready || !canvas.scene) return;
    const ax = Number(anchor?.x) || 1500;
    const ay = Number(anchor?.y) || 1500;
    const gridSize = canvas.scene.grid?.size || 100;

    // 1. Compute live world bounds across all documents on Studio scene (reuse precomputed if given)
    let bounds = precomputedWorldBounds;
    let total = precomputedTotal;
    if (!bounds || total === null) {
      const pseudoDocs = {};
      total = 0;
      for (const { key } of PLACEABLE_COLLECTIONS) {
        const list = canvas.scene[key]?.contents || [];
        total += list.length;
        pseudoDocs[key] = list.map((doc) => ({ data: doc }));
      }
      if (total > 0) {
        bounds = computeDocumentBounds(pseudoDocs, gridSize);
      }
    }

    this.boundsGfx.clear();
    if (total > 0 && bounds) {
      if (bounds.width > 0 || bounds.height > 0) {
        this._drawDashedRect(
          this.boundsGfx,
          bounds.minX,
          bounds.minY,
          Math.max(bounds.width, 4),
          Math.max(bounds.height, 4),
          0xa855f7,
          0.9,
          2.5,
          10,
          6
        );
      }
    }

    // 2. Draw crisp Anchor Crosshair (0, 0)
    this.anchorGfx.clear();
    // Outer soft halo
    this.anchorGfx.lineStyle(4, 0x1e1b4b, 0.75);
    this.anchorGfx.drawCircle(ax, ay, 18);
    // Main purple crosshair ring
    this.anchorGfx.lineStyle(2.5, 0xc084fc, 1);
    this.anchorGfx.drawCircle(ax, ay, 18);
    // Cross bars
    this.anchorGfx.moveTo(ax - 30, ay);
    this.anchorGfx.lineTo(ax - 8, ay);
    this.anchorGfx.moveTo(ax + 8, ay);
    this.anchorGfx.lineTo(ax + 30, ay);
    this.anchorGfx.moveTo(ax, ay - 30);
    this.anchorGfx.lineTo(ax, ay - 8);
    this.anchorGfx.moveTo(ax, ay + 8);
    this.anchorGfx.lineTo(ax, ay + 30);
    // Center dot
    this.anchorGfx.lineStyle(0);
    this.anchorGfx.beginFill(0xe879f9, 1);
    this.anchorGfx.drawCircle(ax, ay, 4);
    this.anchorGfx.endFill();

    if (this.anchorLabel) {
      this.anchorLabel.text = game.i18n.localize("PP_PREFABS.Studio.AnchorLabel");
      this.anchorLabel.position.set(ax + 22, ay - 8);
    }
  }

  /**
   * Enter interactive click-to-set anchor picking mode on the canvas stage.
   */
  startAnchorPick(onPicked) {
    this.cancelAnchorPick();
    if (!canvas?.ready || !canvas.stage) return;

    this._pickingAnchor = true;
    this._pickCallback = onPicked;
    document.body.classList.add("pp-prefabs-picking-anchor");

    const getSnappedPoint = (event) => {
      const pos = event.getLocalPosition(canvas.stage);
      const gridSize = canvas.scene?.grid?.size || 100;
      const free = Boolean(event.shiftKey || event.originalEvent?.shiftKey);
      return snapAnchor(pos, gridSize, free ? "free" : "half");
    };

    this._boundPointerMove = (event) => {
      if (!this._pickingAnchor || !this.pickPreviewGfx) return;
      const p = getSnappedPoint(event);
      this.pickPreviewGfx.clear();
      this.pickPreviewGfx.lineStyle(2, 0x38bdf8, 0.95);
      this.pickPreviewGfx.drawCircle(p.x, p.y, 16);
      this.pickPreviewGfx.moveTo(p.x - 24, p.y);
      this.pickPreviewGfx.lineTo(p.x + 24, p.y);
      this.pickPreviewGfx.moveTo(p.x, p.y - 24);
      this.pickPreviewGfx.lineTo(p.x, p.y + 24);
    };

    this._boundPointerDown = (event) => {
      if (!this._pickingAnchor) return;
      const button = event.button ?? event.originalEvent?.button ?? 0;
      if (button === 2) {
        this.cancelAnchorPick();
        return;
      }
      if (button !== 0) return;
      event.stopPropagation?.();
      const p = getSnappedPoint(event);
      const cb = this._pickCallback;
      this.cancelAnchorPick();
      cb?.(p);
    };

    this._boundKeyDown = (event) => {
      if (event.key === "Escape") {
        this.cancelAnchorPick();
      }
    };

    canvas.stage.on("pointermove", this._boundPointerMove);
    canvas.stage.on("pointerdown", this._boundPointerDown);
    window.addEventListener("keydown", this._boundKeyDown, true);
  }

  cancelAnchorPick() {
    if (!this._pickingAnchor) return;
    this._pickingAnchor = false;
    this._pickCallback = null;
    document.body.classList.remove("pp-prefabs-picking-anchor");
    if (this._boundPointerMove) canvas?.stage?.off?.("pointermove", this._boundPointerMove);
    if (this._boundPointerDown) canvas?.stage?.off?.("pointerdown", this._boundPointerDown);
    if (this._boundKeyDown) window.removeEventListener("keydown", this._boundKeyDown, true);
    this._boundPointerMove = null;
    this._boundPointerDown = null;
    this._boundKeyDown = null;
    this.pickPreviewGfx?.clear?.();
  }

  _drawDashedRect(gfx, x, y, w, h, color, alpha, lineWidth, dash = 10, gap = 6) {
    gfx.lineStyle(lineWidth, color, alpha);
    const drawSegment = (x0, y0, x1, y1) => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dist = Math.hypot(dx, dy);
      if (dist <= 0) return;
      const ux = dx / dist;
      const uy = dy / dist;
      let pos = 0;
      while (pos < dist) {
        const end = Math.min(pos + dash, dist);
        gfx.moveTo(x0 + ux * pos, y0 + uy * pos);
        gfx.lineTo(x0 + ux * end, y0 + uy * end);
        pos += dash + gap;
      }
    };
    drawSegment(x, y, x + w, y);
    drawSegment(x + w, y, x + w, y + h);
    drawSegment(x + w, y + h, x, y + h);
    drawSegment(x, y + h, x, y);
  }
}
