import { deepClone } from "./schema.js";

const DEG_TO_RAD = Math.PI / 180;

/**
 * Normalize an angle in degrees into [0, 360).
 */
export function normalizeAngle(deg) {
  const n = Number(deg) || 0;
  return ((n % 360) + 360) % 360;
}

/**
 * Transform a point (dx, dy) relative to anchor (0, 0) into world coordinates.
 * Order: Scale → Mirror (flipX/flipY) → Rotate CW by rotationDeg → Translate by targetAnchor.
 */
export function transformPoint(dx, dy, {
  targetAnchor = { x: 0, y: 0 },
  rotationDeg = 0,
  flipX = false,
  flipY = false,
  scale = 1
} = {}) {
  let x = (Number(dx) || 0) * scale;
  let y = (Number(dy) || 0) * scale;
  if (flipX) x = -x;
  if (flipY) y = -y;

  const rad = normalizeAngle(rotationDeg) * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rx = (x * cos) - (y * sin);
  const ry = (x * sin) + (y * cos);

  return {
    x: targetAnchor.x + rx,
    y: targetAnchor.y + ry
  };
}

/**
 * Transform an existing world point around originAnchor into targetAnchor with delta rotation/flip/scale.
 */
export function transformWorldPoint(x, y, {
  originAnchor = { x: 0, y: 0 },
  targetAnchor = originAnchor,
  rotationDeg = 0,
  flipX = false,
  flipY = false,
  scale = 1
} = {}) {
  return transformPoint(x - originAnchor.x, y - originAnchor.y, {
    targetAnchor,
    rotationDeg,
    flipX,
    flipY,
    scale
  });
}

/**
 * Transform an object's rotation angle under mirror + CW rotation.
 * - Sprite/Rect angles (`mode: "sprite"`): odd reflection negates angle (`R(-a) * F = F * R(a)`).
 * - Foundry South-zero directional angles (`mode: "south"`, AmbientLight where 0° = South (+y)):
 *   flipX -> -a, flipY -> 180 - a, both -> a + 180.
 * - Foundry East-zero directional angles (`mode: "east"`, Region Cone/Line where 0° = East (+x)):
 *   flipX -> 180 - a, flipY -> -a, both -> a + 180.
 */
export function transformAngle(alpha, {
  rotationDeg = 0,
  flipX = false,
  flipY = false,
  isDirectional = false,
  directionMode = null
} = {}) {
  const mode = directionMode || (isDirectional ? "south" : "sprite");
  let angle = Number(alpha) || 0;
  if (mode === "south") {
    if (flipX && flipY) angle = angle + 180;
    else if (flipX) angle = -angle;
    else if (flipY) angle = 180 - angle;
  } else if (mode === "east") {
    if (flipX && flipY) angle = angle + 180;
    else if (flipX) angle = 180 - angle;
    else if (flipY) angle = -angle;
  } else {
    const oddFlip = Boolean(flipX) !== Boolean(flipY);
    if (oddFlip) angle = -angle;
  }
  return normalizeAngle(angle + rotationDeg);
}

/**
 * Snap an anchor point to the scene grid according to snapMode.
 * - "grid": nearest grid intersection (multiples of gridSize)
 * - "half": nearest half-grid point (multiples of gridSize / 2)
 * - "center": nearest cell center ((n + 0.5) * gridSize)
 * - "free": integer pixel coordinates without snapping
 */
export function snapAnchor(point, gridSize = 100, snapMode = "half") {
  const x = Number(point?.x) || 0;
  const y = Number(point?.y) || 0;
  const gs = Math.max(1, Number(gridSize) || 100);

  switch (snapMode) {
    case "free":
      return { x: Math.round(x), y: Math.round(y) };
    case "half": {
      const step = gs / 2;
      return {
        x: Math.round(x / step) * step,
        y: Math.round(y / step) * step
      };
    }
    case "center": {
      const half = gs / 2;
      return {
        x: Math.floor(x / gs) * gs + half,
        y: Math.floor(y / gs) * gs + half
      };
    }
    case "grid":
    default:
      return {
        x: Math.round(x / gs) * gs,
        y: Math.round(y / gs) * gs
      };
  }
}

/**
 * Transform a TileDocument data object (relative or world coords via originAnchor).
 *
 * IMPORTANT (Foundry VTT v14): `TileDocument.x` and `TileDocument.y` represent the tile's
 * anchor point (`texture.anchorX`, `texture.anchorY`, defaulting to `0.5, 0.5` = geometric center),
 * NOT top-left. We compute the true geometric center using `anchorX`/`anchorY` and `rotation`,
 * transform that center around `originAnchor -> targetAnchor`, and map back to `(x, y)`.
 */
export function transformTileData(tileData, opts = {}) {
  const {
    originAnchor = { x: 0, y: 0 },
    targetAnchor = { x: 0, y: 0 },
    rotationDeg = 0,
    flipX = false,
    flipY = false,
    scale = 1,
    rotateFaNexusShadows = false
  } = opts;

  const out = deepClone(tileData);
  const w = Number(out.width) || 0;
  const h = Number(out.height) || 0;
  const ax = Number(out.texture?.anchorX ?? 0.5);
  const ay = Number(out.texture?.anchorY ?? 0.5);
  const curSxSign = Math.sign(Number(out.texture?.scaleX ?? 1)) || 1;
  const curSySign = Math.sign(Number(out.texture?.scaleY ?? 1)) || 1;
  const curRotRad = normalizeAngle(out.rotation) * DEG_TO_RAD;

  // Offset from tile anchor (x, y) to geometric center (0.5, 0.5) in tile-local space
  const localCx = (0.5 - ax) * w * curSxSign;
  const localCy = (0.5 - ay) * h * curSySign;
  const cx = (Number(out.x) || 0) + (localCx * Math.cos(curRotRad) - localCy * Math.sin(curRotRad));
  const cy = (Number(out.y) || 0) + (localCx * Math.sin(curRotRad) + localCy * Math.cos(curRotRad));

  const nextCenter = transformWorldPoint(cx, cy, {
    originAnchor,
    targetAnchor,
    rotationDeg,
    flipX,
    flipY,
    scale
  });

  const nextW = Math.max(1, Math.round(w * scale));
  const nextH = Math.max(1, Math.round(h * scale));
  const nextRot = transformAngle(out.rotation, { rotationDeg, flipX, flipY, directionMode: "sprite" });
  const nextRotRad = nextRot * DEG_TO_RAD;

  // When flipping a tile with a non-central anchor (anchorX/Y != 0.5), normalize to center (0.5, 0.5)
  // so Foundry v14's RectangleShapeData bounds and PIXI's negative-scale SpriteMesh always agree.
  let nextAx = ax;
  let nextAy = ay;
  if (flipX || flipY) {
    out.texture ??= {};
    const sx = Number(out.texture.scaleX ?? 1);
    const sy = Number(out.texture.scaleY ?? 1);
    if (flipX) out.texture.scaleX = -sx;
    if (flipY) out.texture.scaleY = -sy;
    if (ax !== 0.5 || ay !== 0.5) {
      nextAx = 0.5;
      nextAy = 0.5;
      out.texture.anchorX = 0.5;
      out.texture.anchorY = 0.5;
    }
  }

  const nextSxSign = Math.sign(Number(out.texture?.scaleX ?? 1)) || 1;
  const nextSySign = Math.sign(Number(out.texture?.scaleY ?? 1)) || 1;
  const nextLocalCx = (0.5 - nextAx) * nextW * nextSxSign;
  const nextLocalCy = (0.5 - nextAy) * nextH * nextSySign;
  out.width = nextW;
  out.height = nextH;
  out.rotation = nextRot;
  out.x = Math.round(nextCenter.x - (nextLocalCx * Math.cos(nextRotRad) - nextLocalCy * Math.sin(nextRotRad)));
  out.y = Math.round(nextCenter.y - (nextLocalCx * Math.sin(nextRotRad) + nextLocalCy * Math.cos(nextRotRad)));

  // Optional FA Nexus drop shadow angle/offset transform (default off: preserves scene sun direction)
  const faFlags = out.flags?.["fa-nexus"];
  if (faFlags && rotateFaNexusShadows) {
    if (Number.isFinite(Number(faFlags.shadowOffsetAngle))) {
      faFlags.shadowOffsetAngle = transformAngle(faFlags.shadowOffsetAngle, {
        rotationDeg,
        flipX,
        flipY,
        directionMode: "east"
      });
    }
    if (Number.isFinite(Number(faFlags.shadowOffsetX)) && Number.isFinite(Number(faFlags.shadowOffsetY))) {
      const vec = transformPoint(Number(faFlags.shadowOffsetX), Number(faFlags.shadowOffsetY), {
        targetAnchor: { x: 0, y: 0 },
        rotationDeg,
        flipX,
        flipY,
        scale: 1
      });
      faFlags.shadowOffsetX = Math.round(vec.x * 100) / 100;
      faFlags.shadowOffsetY = Math.round(vec.y * 100) / 100;
    }
  }

  return out;
}

/**
 * Transform a WallDocument data object.
 */
export function transformWallData(wallData, opts = {}) {
  const {
    originAnchor = { x: 0, y: 0 },
    targetAnchor = { x: 0, y: 0 },
    rotationDeg = 0,
    flipX = false,
    flipY = false,
    scale = 1
  } = opts;

  const out = deepClone(wallData);
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = Array.isArray(out.c) ? out.c : [0, 0, 0, 0];
  const p0 = transformWorldPoint(x0, y0, { originAnchor, targetAnchor, rotationDeg, flipX, flipY, scale });
  const p1 = transformWorldPoint(x1, y1, { originAnchor, targetAnchor, rotationDeg, flipX, flipY, scale });
  out.c = [Math.round(p0.x), Math.round(p0.y), Math.round(p1.x), Math.round(p1.y)];

  // Odd reflection reverses handedness: flip one-way wall direction (LEFT=1 <-> RIGHT=2) and door swing.
  const oddFlip = Boolean(flipX) !== Boolean(flipY);
  if (oddFlip) {
    if (out.dir === 1) out.dir = 2;
    else if (out.dir === 2) out.dir = 1;
    if (out.animation && typeof out.animation === "object") {
      if (out.animation.direction === 1) out.animation.direction = -1;
      else if (out.animation.direction === -1) out.animation.direction = 1;
      out.animation.flip = !out.animation.flip;
    }
  }

  return out;
}

/**
 * Transform an AmbientLightDocument data object.
 * Note: config.dim & config.bright are in scene grid units (feet/meters), NOT pixels.
 */
export function transformLightData(lightData, opts = {}) {
  const {
    originAnchor = { x: 0, y: 0 },
    targetAnchor = { x: 0, y: 0 },
    rotationDeg = 0,
    flipX = false,
    flipY = false,
    scale = 1
  } = opts;

  const out = deepClone(lightData);
  const p = transformWorldPoint(Number(out.x) || 0, Number(out.y) || 0, {
    originAnchor,
    targetAnchor,
    rotationDeg,
    flipX,
    flipY,
    scale
  });
  out.x = Math.round(p.x);
  out.y = Math.round(p.y);
  out.rotation = transformAngle(out.rotation, { rotationDeg, flipX, flipY, isDirectional: true });
  return out;
}

/**
 * Transform an AmbientSoundDocument data object.
 * Note: radius is in scene grid units, NOT pixels.
 */
export function transformSoundData(soundData, opts = {}) {
  const {
    originAnchor = { x: 0, y: 0 },
    targetAnchor = { x: 0, y: 0 },
    rotationDeg = 0,
    flipX = false,
    flipY = false,
    scale = 1
  } = opts;

  const out = deepClone(soundData);
  const p = transformWorldPoint(Number(out.x) || 0, Number(out.y) || 0, {
    originAnchor,
    targetAnchor,
    rotationDeg,
    flipX,
    flipY,
    scale
  });
  out.x = Math.round(p.x);
  out.y = Math.round(p.y);
  return out;
}

/**
 * Transform a TokenDocument data object.
 * Token width & height are in grid spaces, while x & y are top-left pixel coordinates.
 */
export function transformTokenData(tokenData, opts = {}) {
  const {
    originAnchor = { x: 0, y: 0 },
    targetAnchor = { x: 0, y: 0 },
    rotationDeg = 0,
    flipX = false,
    flipY = false,
    scale = 1,
    srcGridSize = 100,
    dstGridSize = srcGridSize * scale
  } = opts;

  const out = deepClone(tokenData);
  const wUnits = Number(out.width) || 1;
  const hUnits = Number(out.height) || 1;
  const cx = (Number(out.x) || 0) + ((wUnits * srcGridSize) / 2);
  const cy = (Number(out.y) || 0) + ((hUnits * srcGridSize) / 2);

  const nextCenter = transformWorldPoint(cx, cy, {
    originAnchor,
    targetAnchor,
    rotationDeg,
    flipX,
    flipY,
    scale
  });

  // For non-square tokens rotated by ~90° or ~270°, swap footprint width/height
  const normRot = normalizeAngle(rotationDeg);
  const swapDims = (wUnits !== hUnits) && (Math.abs(normRot - 90) < 1e-3 || Math.abs(normRot - 270) < 1e-3);
  const nextWUnits = swapDims ? hUnits : wUnits;
  const nextHUnits = swapDims ? wUnits : hUnits;
  out.width = nextWUnits;
  out.height = nextHUnits;

  out.x = Math.round(nextCenter.x - ((nextWUnits * dstGridSize) / 2));
  out.y = Math.round(nextCenter.y - ((nextHUnits * dstGridSize) / 2));

  if (!out.lockRotation) {
    out.rotation = transformAngle(out.rotation, { rotationDeg, flipX, flipY, directionMode: "sprite" });
  }
  if (flipX || flipY) {
    out.texture ??= {};
    const sx = Number(out.texture.scaleX ?? 1);
    const sy = Number(out.texture.scaleY ?? 1);
    if (flipX) out.texture.scaleX = -sx;
    if (flipY) out.texture.scaleY = -sy;
  }

  return out;
}

/**
 * Transform a single Foundry v14 BaseShapeData object (all 10 v14 shape types supported).
 */
export function transformRegionShape(shape, opts = {}) {
  const {
    originAnchor = { x: 0, y: 0 },
    targetAnchor = { x: 0, y: 0 },
    rotationDeg = 0,
    flipX = false,
    flipY = false,
    scale = 1,
    srcGridSize = 100,
    dstGridSize = srcGridSize * scale
  } = opts;

  const out = deepClone(shape);
  const ptOpts = { originAnchor, targetAnchor, rotationDeg, flipX, flipY, scale };

  switch (out.type) {
    case "rectangle": {
      const w = Number(out.width) || 0;
      const h = Number(out.height) || 0;
      const ax = Number(out.anchorX ?? 0);
      const ay = Number(out.anchorY ?? 0);
      const rotRad = normalizeAngle(out.rotation) * DEG_TO_RAD;
      // Local offset from rectangle origin (x, y) to its geometric center before rotation
      const localCx = (0.5 - ax) * w;
      const localCy = (0.5 - ay) * h;
      const worldCx = (Number(out.x) || 0) + (localCx * Math.cos(rotRad) - localCy * Math.sin(rotRad));
      const worldCy = (Number(out.y) || 0) + (localCx * Math.sin(rotRad) + localCy * Math.cos(rotRad));

      const nextCenter = transformWorldPoint(worldCx, worldCy, ptOpts);
      const nextW = w * scale;
      const nextH = h * scale;
      const nextRot = transformAngle(out.rotation, { rotationDeg, flipX, flipY, isDirectional: false });
      const nextRotRad = nextRot * DEG_TO_RAD;

      // Recompute origin (x, y) keeping anchorX/anchorY consistent
      const nextLocalCx = (0.5 - ax) * nextW;
      const nextLocalCy = (0.5 - ay) * nextH;
      out.width = Math.round(nextW * 100) / 100;
      out.height = Math.round(nextH * 100) / 100;
      out.rotation = nextRot;
      out.x = Math.round((nextCenter.x - (nextLocalCx * Math.cos(nextRotRad) - nextLocalCy * Math.sin(nextRotRad))) * 100) / 100;
      out.y = Math.round((nextCenter.y - (nextLocalCx * Math.sin(nextRotRad) + nextLocalCy * Math.cos(nextRotRad))) * 100) / 100;
      break;
    }

    case "circle": {
      const p = transformWorldPoint(Number(out.x) || 0, Number(out.y) || 0, ptOpts);
      out.x = Math.round(p.x * 100) / 100;
      out.y = Math.round(p.y * 100) / 100;
      out.radius = Math.round((Number(out.radius) || 0) * scale * 100) / 100;
      break;
    }

    case "ellipse": {
      const p = transformWorldPoint(Number(out.x) || 0, Number(out.y) || 0, ptOpts);
      out.x = Math.round(p.x * 100) / 100;
      out.y = Math.round(p.y * 100) / 100;
      out.radiusX = Math.round((Number(out.radiusX) || 0) * scale * 100) / 100;
      out.radiusY = Math.round((Number(out.radiusY) || 0) * scale * 100) / 100;
      out.rotation = transformAngle(out.rotation, { rotationDeg, flipX, flipY, isDirectional: false });
      break;
    }

    case "ring": {
      const p = transformWorldPoint(Number(out.x) || 0, Number(out.y) || 0, ptOpts);
      out.x = Math.round(p.x * 100) / 100;
      out.y = Math.round(p.y * 100) / 100;
      out.radius = Math.round((Number(out.radius) || 0) * scale * 100) / 100;
      out.innerWidth = Math.round((Number(out.innerWidth) || 0) * scale * 100) / 100;
      out.outerWidth = Math.round((Number(out.outerWidth) || 0) * scale * 100) / 100;
      break;
    }

    case "cone": {
      const p = transformWorldPoint(Number(out.x) || 0, Number(out.y) || 0, ptOpts);
      out.x = Math.round(p.x * 100) / 100;
      out.y = Math.round(p.y * 100) / 100;
      out.radius = Math.round((Number(out.radius) || 0) * scale * 100) / 100;
      out.rotation = transformAngle(out.rotation, { rotationDeg, flipX, flipY, directionMode: "east" });
      break;
    }

    case "line": {
      const p = transformWorldPoint(Number(out.x) || 0, Number(out.y) || 0, ptOpts);
      out.x = Math.round(p.x * 100) / 100;
      out.y = Math.round(p.y * 100) / 100;
      out.length = Math.round((Number(out.length) || 0) * scale * 100) / 100;
      out.width = Math.round((Number(out.width) || 0) * scale * 100) / 100;
      out.rotation = transformAngle(out.rotation, { rotationDeg, flipX, flipY, directionMode: "east" });
      break;
    }

    case "polygon": {
      if (Array.isArray(out.points)) {
        const nextPts = [];
        for (let i = 0; i < out.points.length; i += 2) {
          const p = transformWorldPoint(out.points[i], out.points[i + 1], ptOpts);
          nextPts.push(Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100);
        }
        out.points = nextPts;
      }
      if (out.origin && typeof out.origin === "object") {
        const po = transformWorldPoint(out.origin.x, out.origin.y, ptOpts);
        out.origin = { x: Math.round(po.x * 100) / 100, y: Math.round(po.y * 100) / 100 };
      }
      break;
    }

    case "emanation": {
      if (out.base) out.base = transformRegionShape(out.base, opts);
      out.radius = Math.round((Number(out.radius) || 0) * scale * 100) / 100;
      break;
    }

    case "token": {
      const wUnits = Number(out.width) || 1;
      const hUnits = Number(out.height) || 1;
      const cx = (Number(out.x) || 0) + ((wUnits * srcGridSize) / 2);
      const cy = (Number(out.y) || 0) + ((hUnits * srcGridSize) / 2);
      const nextCenter = transformWorldPoint(cx, cy, ptOpts);
      const normRot = normalizeAngle(rotationDeg);
      const swapDims = (wUnits !== hUnits) && (Math.abs(normRot - 90) < 1e-3 || Math.abs(normRot - 270) < 1e-3);
      out.width = swapDims ? hUnits : wUnits;
      out.height = swapDims ? wUnits : hUnits;
      out.x = Math.round(nextCenter.x - ((out.width * dstGridSize) / 2));
      out.y = Math.round(nextCenter.y - ((out.height * dstGridSize) / 2));
      break;
    }

    case "grid": {
      // Offsets are stored as [{ i: row, j: col }, ...]
      if (Array.isArray(out.offsets)) {
        const seen = new Set();
        const nextOffsets = [];
        for (const offset of out.offsets) {
          const cx = ((Number(offset.j) || 0) + 0.5) * srcGridSize;
          const cy = ((Number(offset.i) || 0) + 0.5) * srcGridSize;
          const p = transformWorldPoint(cx, cy, ptOpts);
          const nextJ = Math.floor(p.x / dstGridSize);
          const nextI = Math.floor(p.y / dstGridSize);
          const key = `${nextI}:${nextJ}`;
          if (!seen.has(key)) {
            seen.add(key);
            nextOffsets.push({ i: nextI, j: nextJ });
          }
        }
        out.offsets = nextOffsets;
      }
      if (out.origin && typeof out.origin === "object") {
        const po = transformWorldPoint(out.origin.x, out.origin.y, ptOpts);
        out.origin = { x: Math.round(po.x * 100) / 100, y: Math.round(po.y * 100) / 100 };
      }
      break;
    }
  }

  return out;
}

/**
 * Transform a RegionDocument data object.
 */
export function transformRegionData(regionData, opts = {}) {
  const out = deepClone(regionData);
  if (Array.isArray(out.shapes)) {
    out.shapes = out.shapes.map((shape) => transformRegionShape(shape, opts));
  }
  return out;
}

/**
 * Compute tight bounding box across a set of normalized relative blueprint documents.
 */
export function computeDocumentBounds(documents, gridSize = 100) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const includePoint = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  const includeRect = (x, y, w, h, rotDeg = 0, ax = 0, ay = 0) => {
    const rad = normalizeAngle(rotDeg) * DEG_TO_RAD;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const corners = [
      [-ax * w, -ay * h],
      [(1 - ax) * w, -ay * h],
      [(1 - ax) * w, (1 - ay) * h],
      [-ax * w, (1 - ay) * h]
    ];
    for (const [lx, ly] of corners) {
      includePoint(x + (lx * cos - ly * sin), y + (lx * sin + ly * cos));
    }
  };

  for (const entry of documents.tiles || []) {
    const d = entry.data || entry;
    const w = Number(d.width) || 0;
    const h = Number(d.height) || 0;
    const ax = Number(d.texture?.anchorX ?? 0.5);
    const ay = Number(d.texture?.anchorY ?? 0.5);
    includeRect(Number(d.x) || 0, Number(d.y) || 0, w, h, d.rotation, ax, ay);
  }

  for (const entry of documents.walls || []) {
    const d = entry.data || entry;
    if (Array.isArray(d.c) && d.c.length >= 4) {
      includePoint(d.c[0], d.c[1]);
      includePoint(d.c[2], d.c[3]);
    }
  }

  for (const entry of documents.lights || []) {
    const d = entry.data || entry;
    const pad = gridSize * 0.25;
    includePoint((Number(d.x) || 0) - pad, (Number(d.y) || 0) - pad);
    includePoint((Number(d.x) || 0) + pad, (Number(d.y) || 0) + pad);
  }

  for (const entry of documents.sounds || []) {
    const d = entry.data || entry;
    const pad = gridSize * 0.25;
    includePoint((Number(d.x) || 0) - pad, (Number(d.y) || 0) - pad);
    includePoint((Number(d.x) || 0) + pad, (Number(d.y) || 0) + pad);
  }

  for (const entry of documents.tokens || []) {
    const d = entry.data || entry;
    const w = (Number(d.width) || 1) * gridSize;
    const h = (Number(d.height) || 1) * gridSize;
    includePoint(Number(d.x) || 0, Number(d.y) || 0);
    includePoint((Number(d.x) || 0) + w, (Number(d.y) || 0) + h);
  }

  const includeShape = (shape) => {
    if (!shape || typeof shape !== "object") return;
    switch (shape.type) {
      case "rectangle":
        includeRect(shape.x, shape.y, shape.width, shape.height, shape.rotation, shape.anchorX ?? 0, shape.anchorY ?? 0);
        break;
      case "circle":
        includePoint(shape.x - shape.radius, shape.y - shape.radius);
        includePoint(shape.x + shape.radius, shape.y + shape.radius);
        break;
      case "ellipse": {
        const r = Math.max(shape.radiusX || 0, shape.radiusY || 0);
        includePoint(shape.x - r, shape.y - r);
        includePoint(shape.x + r, shape.y + r);
        break;
      }
      case "ring": {
        const r = (Number(shape.radius) || 0) + (Number(shape.outerWidth) || 0);
        includePoint(shape.x - r, shape.y - r);
        includePoint(shape.x + r, shape.y + r);
        break;
      }
      case "cone":
        includePoint(shape.x - shape.radius, shape.y - shape.radius);
        includePoint(shape.x + shape.radius, shape.y + shape.radius);
        break;
      case "line": {
        const sx = Number(shape.x) || 0;
        const sy = Number(shape.y) || 0;
        const len = Number(shape.length) || 0;
        const halfW = (Number(shape.width) || 0) / 2;
        const rad = normalizeAngle(shape.rotation) * DEG_TO_RAD;
        const ex = sx + Math.cos(rad) * len;
        const ey = sy + Math.sin(rad) * len;
        const px = Math.abs(Math.sin(rad)) * halfW;
        const py = Math.abs(Math.cos(rad)) * halfW;
        includePoint(sx - px, sy - py);
        includePoint(sx + px, sy + py);
        includePoint(ex - px, ey - py);
        includePoint(ex + px, ey + py);
        break;
      }
      case "polygon":
        if (Array.isArray(shape.points)) {
          for (let i = 0; i < shape.points.length; i += 2) {
            includePoint(shape.points[i], shape.points[i + 1]);
          }
        }
        break;
      case "emanation": {
        if (shape.base) {
          const prevMinX = minX, prevMinY = minY, prevMaxX = maxX, prevMaxY = maxY;
          minX = Infinity; minY = Infinity; maxX = -Infinity; maxY = -Infinity;
          includeShape(shape.base);
          const bMinX = minX, bMinY = minY, bMaxX = maxX, bMaxY = maxY;
          minX = prevMinX; minY = prevMinY; maxX = prevMaxX; maxY = prevMaxY;
          if (Number.isFinite(bMinX)) {
            const r = Math.max(0, Number(shape.radius) || 0);
            includePoint(bMinX - r, bMinY - r);
            includePoint(bMaxX + r, bMaxY + r);
          }
        }
        break;
      }
      case "token":
        includePoint(shape.x, shape.y);
        includePoint(shape.x + (shape.width || 1) * gridSize, shape.y + (shape.height || 1) * gridSize);
        break;
      case "grid":
        for (const offset of shape.offsets || []) {
          includePoint(offset.j * gridSize, offset.i * gridSize);
          includePoint((offset.j + 1) * gridSize, (offset.i + 1) * gridSize);
        }
        break;
    }
  };

  for (const entry of documents.regions || []) {
    const d = entry.data || entry;
    for (const shape of d.shapes || []) includeShape(shape);
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }

  minX = Math.round(minX);
  minY = Math.round(minY);
  maxX = Math.round(maxX);
  maxY = Math.round(maxY);

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY)
  };
}
