import { MODULE_ID } from "../constants.js";
import { getSetting } from "../settings.js";

const THUMB_WIDTH = 320;
const THUMB_HEIGHT = 240;

const VIDEO_EXT_RE = /\.(webm|mp4|m4v|ogv)(\?.*)?$/i;
const ensuredDirs = new Set();

function getFilePicker() {
  return foundry.applications.apps.FilePicker.implementation;
}

/**
 * Ensure a data directory path exists recursively (creating missing segments once per session).
 */
async function ensureDataDirectory(dirPath) {
  const FP = getFilePicker();
  const segments = String(dirPath || "").split("/").filter(Boolean);
  let current = "";
  for (const seg of segments) {
    current = current ? `${current}/${seg}` : seg;
    if (ensuredDirs.has(current)) continue;
    try {
      await FP.createDirectory("data", current);
    } catch {
      // Directory already exists — safe to ignore
    }
    ensuredDirs.add(current);
  }
}

/**
 * Upload a thumbnail File object into persistent module storage (or user's custom dir).
 */
export async function uploadThumbnailFile(file, prefabId) {
  const FP = getFilePicker();
  const customDir = String(getSetting("customThumbnailDir") || "").trim().replace(/^\/+|\/+$/g, "");

  if (customDir) {
    await ensureDataDirectory(customDir);
    const res = await FP.upload("data", customDir, file, {}, { notify: false });
    return res?.path || `${customDir}/${file.name}`;
  }

  const persistentTarget = `modules/${MODULE_ID}/storage/thumbnails`;
  await ensureDataDirectory(persistentTarget);
  const res = await FP.uploadPersistent(MODULE_ID, "thumbnails", file, {}, { notify: false });
  return res?.path || `${persistentTarget}/${file.name}`;
}

/**
 * Convert a base64 Data URL into a File and upload it to thumbnail storage.
 */
export async function uploadThumbnailDataUrl(dataUrl, prefabId) {
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  const ext = blob.type.includes("png") ? "png" : "webp";
  const safeId = String(prefabId || "prefab").replace(/[^a-zA-Z0-9_-]/g, "");
  const file = new File([blob], `${safeId}.${ext}`, { type: blob.type || "image/webp" });
  return uploadThumbnailFile(file, safeId);
}

/**
 * Check whether an HTML media element / canvas / ImageBitmap has valid pixels ready for drawImage().
 */
function isDrawableReady(source) {
  if (!source) return false;
  if (typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement) {
    return source.readyState >= 2 && source.videoWidth > 0 && source.videoHeight > 0;
  }
  if (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement) {
    return source.complete && source.naturalWidth > 0 && source.naturalHeight > 0;
  }
  if (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement) {
    return source.width > 0 && source.height > 0;
  }
  if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap) {
    return source.width > 0 && source.height > 0;
  }
  if (typeof OffscreenCanvas !== "undefined" && source instanceof OffscreenCanvas) {
    return source.width > 0 && source.height > 0;
  }
  return false;
}

/**
 * Load an image or video frame fallback from a Foundry asset URL for 2D canvas drawing.
 */
async function loadMediaFallback(src) {
  if (!src) return null;
  if (VIDEO_EXT_RE.test(src)) {
    return await new Promise((resolve) => {
      const video = document.createElement("video");
      video.crossOrigin = "anonymous";
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      const finish = (val) => {
        clearTimeout(timer);
        resolve(val);
      };
      const timer = setTimeout(() => finish(null), 2500);
      video.addEventListener("loadeddata", () => {
        finish(video.videoWidth > 0 ? video : null);
      }, { once: true });
      video.addEventListener("error", () => finish(null), { once: true });
      video.src = src;
      try { video.load(); } catch { /* ignore */ }
    });
  }

  return await new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const finish = (val) => {
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 2500);
    img.onload = () => finish(img.naturalWidth > 0 ? img : null);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

/**
 * Resolve the best drawable media source (HTMLImageElement, live HTMLVideoElement frame,
 * or ImageBitmap) for a Tile or Token document on the current scene.
 */
async function resolveDrawableForPlaceable(doc, layerCollection) {
  const placeable = layerCollection?.get?.(doc.id);
  const candidates = [
    placeable?.sourceElement,
    placeable?.texture?.baseTexture?.resource?.source,
    placeable?.mesh?.texture?.baseTexture?.resource?.source
  ];
  for (const src of candidates) {
    if (isDrawableReady(src)) return src;
  }
  return loadMediaFallback(doc?.texture?.src);
}

/**
 * Draw a sprite with optional non-white tint onto the 2D thumbnail canvas.
 */
function drawSpriteTo2D(ctx, media, { x, y, width, height, anchorX, anchorY, rotation, scaleX, scaleY, alpha, tint }) {
  if (!media || width <= 0 || height <= 0) return;

  const drawSource = (() => {
    const cleanTint = tint ? String(tint).trim().toLowerCase() : "";
    if (!cleanTint || cleanTint === "#ffffff" || cleanTint === "#fff") return media;
    // Apply multiplicative tint on a tiny scratch canvas
    try {
      const tw = Math.max(1, Math.min(256, Math.round(width)));
      const th = Math.max(1, Math.min(256, Math.round(height)));
      const tmp = document.createElement("canvas");
      tmp.width = tw;
      tmp.height = th;
      const tctx = tmp.getContext("2d");
      tctx.drawImage(media, 0, 0, tw, th);
      tctx.globalCompositeOperation = "multiply";
      tctx.fillStyle = cleanTint;
      tctx.fillRect(0, 0, tw, th);
      tctx.globalCompositeOperation = "destination-in";
      tctx.drawImage(media, 0, 0, tw, th);
      return tmp;
    } catch {
      return media;
    }
  })();

  ctx.save();
  try {
    ctx.globalAlpha = Math.max(0, Math.min(1, Number(alpha ?? 1)));
    ctx.translate(x, y);
    ctx.rotate(((Number(rotation) || 0) * Math.PI) / 180);
    const sx = Math.sign(Number(scaleX ?? 1)) || 1;
    const sy = Math.sign(Number(scaleY ?? 1)) || 1;
    ctx.scale(sx, sy);
    ctx.drawImage(drawSource, -anchorX * width, -anchorY * height, width, height);
  } catch {
    // Skip unreadable/tainted media gracefully
  } finally {
    ctx.restore();
  }
}

/**
 * Capture a crisp cropped WebP thumbnail of the current scene around the given world bounds.
 * Directly composites Tiles (including animated .webm videos & FA Nexus tiles), Tokens,
 * Lights, Sounds, Regions, and Walls on a 2D canvas for 100% WebGL-independent reliability.
 */
export async function captureCanvasThumbnail({
  bounds,
  prefabId,
  scene = canvas?.scene,
  selection = null,
  width = THUMB_WIDTH,
  height = THUMB_HEIGHT
} = {}) {
  if (!scene) return "";

  const gridSize = scene.grid?.size || 100;
  const pad = Math.max(gridSize * 0.4, Math.max(bounds?.width || 0, bounds?.height || 0) * 0.12);
  const rawW = Math.max((bounds?.width || 0) + pad * 2, gridSize * 1.8);
  const rawH = Math.max((bounds?.height || 0) + pad * 2, gridSize * 1.8);
  const centerX = (bounds?.minX ?? 0) + ((bounds?.width || 0) / 2);
  const centerY = (bounds?.minY ?? 0) + ((bounds?.height || 0) / 2);

  // Fit world capture rect into target aspect ratio (width / height)
  const targetAspect = width / height;
  let captureW = rawW;
  let captureH = rawH;
  if (captureW / captureH > targetAspect) {
    captureH = captureW / targetAspect;
  } else {
    captureW = captureH * targetAspect;
  }
  const worldLeft = centerX - (captureW / 2);
  const worldTop = centerY - (captureH / 2);
  const worldRight = worldLeft + captureW;
  const worldBottom = worldTop + captureH;
  const scale = width / captureW;

  const outCanvas = document.createElement("canvas");
  outCanvas.width = width;
  outCanvas.height = height;
  const ctx = outCanvas.getContext("2d");

  // Blueprint dark backdrop + subtle grid
  ctx.fillStyle = "#1b2230";
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "rgba(139, 92, 246, 0.16)";
  ctx.lineWidth = 1;
  const stepPx = gridSize * scale;
  if (stepPx >= 8) {
    const startX = ((((0 - worldLeft) % gridSize) + gridSize) % gridSize) * scale;
    const startY = ((((0 - worldTop) % gridSize) + gridSize) % gridSize) * scale;
    ctx.beginPath();
    for (let x = startX; x < width; x += stepPx) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = startY; y < height; y += stepPx) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
  }

  const toThumb = (wx, wy) => [
    (wx - worldLeft) * scale,
    (wy - worldTop) * scale
  ];

  const srcTiles = selection ? (selection.tiles || []) : (scene.tiles?.contents || []);
  const srcTokens = selection ? (selection.tokens || []) : (scene.tokens?.contents || []);
  const srcLights = selection ? (selection.lights || []) : (scene.lights?.contents || []);
  const srcSounds = selection ? (selection.sounds || []) : (scene.sounds?.contents || []);
  const srcRegions = selection ? (selection.regions || []) : (scene.regions?.contents || []);
  const srcWalls = selection ? (selection.walls || []) : (scene.walls?.contents || []);

  // Skip hidden controller/landing tiles & tokens unless the entire prefab has nothing else visible
  let visibleTiles = srcTiles.filter((d) => !d.hidden && Number(d.alpha ?? 1) > 0);
  const visibleTokens = srcTokens.filter((d) => !d.hidden && Number(d.alpha ?? 1) > 0);
  if (
    visibleTiles.length === 0
    && visibleTokens.length === 0
    && srcWalls.length === 0
    && srcRegions.length === 0
    && srcLights.length === 0
    && srcSounds.length === 0
  ) {
    visibleTiles = srcTiles.filter((d) => Number(d.alpha ?? 1) > 0);
  }

  // Viewport-cull tiles & tokens before loading media, then resolve drawables in parallel
  const culledTiles = visibleTiles
    .filter((d) => {
      const maxReach = Math.hypot(
        (Number(d.width) || 0) * Math.abs(Number(d.texture?.scaleX ?? 1) || 1),
        (Number(d.height) || 0) * Math.abs(Number(d.texture?.scaleY ?? 1) || 1)
      );
      return (d.x + maxReach >= worldLeft) && (d.x - maxReach <= worldRight)
        && (d.y + maxReach >= worldTop) && (d.y - maxReach <= worldBottom);
    })
    .sort((a, b) => ((a.elevation || 0) - (b.elevation || 0)) || ((a.sort || 0) - (b.sort || 0)));

  const culledTokens = visibleTokens
    .filter((d) => {
      const wPx = (Number(d.width) || 1) * gridSize;
      const hPx = (Number(d.height) || 1) * gridSize;
      const cx = d.x + wPx / 2;
      const cy = d.y + hPx / 2;
      const maxReach = Math.hypot(wPx * Math.abs(d.texture?.scaleX ?? 1), hPx * Math.abs(d.texture?.scaleY ?? 1));
      return (cx + maxReach >= worldLeft) && (cx - maxReach <= worldRight)
        && (cy + maxReach >= worldTop) && (cy - maxReach <= worldBottom);
    })
    .sort((a, b) => ((a.elevation || 0) - (b.elevation || 0)) || ((a.sort || 0) - (b.sort || 0)));

  const [tileMediaList, tokenMediaList] = await Promise.all([
    Promise.all(culledTiles.map((tileDoc) => resolveDrawableForPlaceable(tileDoc, canvas?.tiles))),
    Promise.all(culledTokens.map((tokDoc) => resolveDrawableForPlaceable(tokDoc, canvas?.tokens)))
  ]);

  // 1. Tiles (sorted by elevation then sort; supports static images AND animated .webm/.mp4 videos!)
  for (let i = 0; i < culledTiles.length; i += 1) {
    const tileDoc = culledTiles[i];
    const media = tileMediaList[i];
    if (!media) continue;
    const [tx, ty] = toThumb(tileDoc.x, tileDoc.y);
    drawSpriteTo2D(ctx, media, {
      x: tx,
      y: ty,
      width: (Number(tileDoc.width) || 0) * Math.abs(Number(tileDoc.texture?.scaleX ?? 1) || 1) * scale,
      height: (Number(tileDoc.height) || 0) * Math.abs(Number(tileDoc.texture?.scaleY ?? 1) || 1) * scale,
      anchorX: Number(tileDoc.texture?.anchorX ?? 0.5),
      anchorY: Number(tileDoc.texture?.anchorY ?? 0.5),
      rotation: tileDoc.rotation || 0,
      scaleX: tileDoc.texture?.scaleX ?? 1,
      scaleY: tileDoc.texture?.scaleY ?? 1,
      alpha: tileDoc.alpha ?? 1,
      tint: tileDoc.texture?.tint?.css || tileDoc.texture?.tint || ""
    });
  }

  // 2. Tokens (top-left x/y in grid units)
  for (let i = 0; i < culledTokens.length; i += 1) {
    const tokDoc = culledTokens[i];
    const media = tokenMediaList[i];
    if (!media) continue;
    const wPx = (Number(tokDoc.width) || 1) * gridSize;
    const hPx = (Number(tokDoc.height) || 1) * gridSize;
    const [cx, cy] = toThumb(tokDoc.x + wPx / 2, tokDoc.y + hPx / 2);
    drawSpriteTo2D(ctx, media, {
      x: cx,
      y: cy,
      width: wPx * Math.abs(tokDoc.texture?.scaleX ?? 1) * scale,
      height: hPx * Math.abs(tokDoc.texture?.scaleY ?? 1) * scale,
      anchorX: 0.5,
      anchorY: 0.5,
      rotation: tokDoc.rotation || 0,
      scaleX: tokDoc.texture?.scaleX ?? 1,
      scaleY: tokDoc.texture?.scaleY ?? 1,
      alpha: tokDoc.alpha ?? 1,
      tint: tokDoc.texture?.tint?.css || tokDoc.texture?.tint || ""
    });
  }

  // 3. Lights (subtle warm/colored radial glow)
  for (const light of srcLights) {
    const [lx, ly] = toThumb(light.x, light.y);
    const radiusPx = Math.max(
      10,
      Math.min(54, ((light.config?.bright || light.config?.dim || 10) / (scene.grid?.distance || 5)) * gridSize * scale * 0.5)
    );
    const grad = ctx.createRadialGradient(lx, ly, 2, lx, ly, radiusPx);
    const col = light.config?.color?.css || (typeof light.config?.color === "string" ? light.config.color : "#ffbe55");
    grad.addColorStop(0, col.startsWith("#") && col.length === 7 ? `${col}88` : "rgba(255, 190, 85, 0.55)");
    grad.addColorStop(1, "rgba(255, 190, 85, 0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(lx, ly, radiusPx, 0, Math.PI * 2);
    ctx.fill();
  }

  // 4. Sounds
  for (const sound of srcSounds) {
    const [sx, sy] = toThumb(sound.x, sound.y);
    ctx.save();
    ctx.strokeStyle = "rgba(74, 222, 128, 0.85)";
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(sx, sy, 14, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 5. Regions
  for (const region of srcRegions) {
    ctx.save();
    ctx.strokeStyle = region.color?.css || "#a78bfa";
    ctx.fillStyle = "rgba(167, 139, 250, 0.14)";
    ctx.lineWidth = 1.5;
    for (const shape of region.shapes || []) {
      if (shape.type === "rectangle") {
        const [rx, ry] = toThumb(shape.x, shape.y);
        const rw = (Number(shape.width) || 0) * scale;
        const rh = (Number(shape.height) || 0) * scale;
        const ax = Number(shape.anchorX ?? 0);
        const ay = Number(shape.anchorY ?? 0);
        const rad = ((Number(shape.rotation) || 0) * Math.PI) / 180;
        ctx.save();
        ctx.translate(rx, ry);
        ctx.rotate(rad);
        ctx.fillRect(-ax * rw, -ay * rh, rw, rh);
        ctx.strokeRect(-ax * rw, -ay * rh, rw, rh);
        ctx.restore();
      } else if (shape.type === "circle") {
        const [cx, cy] = toThumb(shape.x, shape.y);
        ctx.beginPath();
        ctx.arc(cx, cy, shape.radius * scale, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (shape.type === "polygon" && Array.isArray(shape.points) && shape.points.length >= 6) {
        ctx.beginPath();
        const [p0x, p0y] = toThumb(shape.points[0], shape.points[1]);
        ctx.moveTo(p0x, p0y);
        for (let i = 2; i < shape.points.length; i += 2) {
          const [px, py] = toThumb(shape.points[i], shape.points[i + 1]);
          ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 6. Walls (color-coded for doors / secret doors / regular walls)
  for (const wall of srcWalls) {
    const [x0, y0, x1, y1] = wall.c || [];
    const [ax, ay] = toThumb(x0, y0);
    const [bx, by] = toThumb(x1, y1);
    ctx.save();
    ctx.lineWidth = wall.door ? 3 : 2;
    ctx.strokeStyle = wall.door === 2
      ? "#c084fc"
      : (wall.door === 1 ? "#60a5fa" : "#fde047");
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.restore();
  }

  // Encode WebP (with PNG fallback)
  let blob = null;
  try {
    blob = await new Promise((resolve) => {
      outCanvas.toBlob((b) => {
        if (b) return resolve(b);
        outCanvas.toBlob((png) => resolve(png), "image/png");
      }, "image/webp", 0.86);
    });
  } catch (err) {
    console.warn(`${MODULE_ID} | Thumbnail canvas export failed (possibly cross-origin asset):`, err);
    return "";
  }
  if (!blob) return "";

  const ext = blob.type.includes("png") ? "png" : "webp";
  const safeId = String(prefabId || `pf_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, "");
  const file = new File([blob], `${safeId}.${ext}`, { type: blob.type || "image/webp" });

  try {
    const uploadedPath = await uploadThumbnailFile(file, safeId);
    // Append cache-buster so re-captured thumbnails refresh immediately in Browser & Inspector
    return uploadedPath ? `${uploadedPath.split("?")[0]}?v=${Date.now()}` : "";
  } catch (err) {
    console.error(`${MODULE_ID} | Failed to upload thumbnail:`, err);
    return "";
  }
}
