import {
  DEFAULT_CATEGORIES,
  DEFAULT_LEVEL_LOCAL_ID,
  PLACEABLE_COLLECTIONS,
  SCHEMA_VERSION,
  STUDIO_DEFAULT_GRID_SIZE
} from "../constants.js";

const ID_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/**
 * Generate a 16-character Foundry-compatible alphanumeric ID.
 * Uses Foundry's built-in helper when running in-client and a pure fallback in Node tests.
 */
export function randomDocId(length = 16) {
  if (typeof globalThis.foundry?.utils?.randomID === "function") {
    return globalThis.foundry.utils.randomID(length);
  }
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += ID_ALPHABET[Math.floor(Math.random() * ID_ALPHABET.length)];
  }
  return out;
}

export function generatePrefabId() {
  return `pf_${randomDocId(16)}`;
}

export function generateInstanceId() {
  return `inst_${randomDocId(16)}`;
}

/**
 * Deep clone helper that works identically in Foundry and Node.js.
 */
export function deepClone(value) {
  if (value === undefined) return undefined;
  return structuredClone(value);
}

/**
 * Check whether a tile entry represents an overhead / roof tile under Foundry v14 semantics
 * (positive elevation offset above base level, or occlusion modes / weather-light restrictions set).
 */
export function isOverheadTileEntry(entry) {
  const elevOffset = Number(entry?.elevationOffset ?? entry?.data?.elevation ?? 0);
  const modes = entry?.data?.occlusion?.modes;
  const hasOcclusion = Array.isArray(modes) ? modes.length > 0 : (modes instanceof Set ? modes.size > 0 : false);
  const restricts = Boolean(entry?.data?.restrictions?.light || entry?.data?.restrictions?.weather);
  return elevOffset > 0 || hasOcclusion || restricts;
}

export function entryHasMatt(documents) {
  for (const tile of documents.tiles || []) {
    const matt = tile?.data?.flags?.["monks-active-tiles"];
    if (matt && (matt.active || (Array.isArray(matt.actions) && matt.actions.length > 0))) return true;
  }
  for (const wall of documents.walls || []) {
    if (wall?.data?.flags?.["monks-active-tiles"]?.entity) return true;
  }
  for (const region of documents.regions || []) {
    const behaviors = region?.data?.behaviors || [];
    if (behaviors.some((b) => b?.type === "monks-active-tiles.triggerTile")) return true;
  }
  return false;
}

export function entryHasFaNexus(documents, moduleData) {
  for (const { key } of PLACEABLE_COLLECTIONS) {
    for (const entry of documents[key] || []) {
      const fa = entry?.data?.flags?.["fa-nexus"];
      if (fa && typeof fa === "object" && Object.keys(fa).length > 0) return true;
    }
  }
  const rels = moduleData?.["fa-nexus"]?.compositionRelationships;
  return Array.isArray(rels) && rels.length > 0;
}

/**
 * Recompute summary statistics from a normalized blueprint's documents.
 */
export function computeStats(documents, moduleData = {}) {
  const tiles = documents.tiles?.length || 0;
  const walls = documents.walls?.length || 0;
  const lights = documents.lights?.length || 0;
  const sounds = documents.sounds?.length || 0;
  const tokens = documents.tokens?.length || 0;
  const regions = documents.regions?.length || 0;
  const total = tiles + walls + lights + sounds + tokens + regions;

  return {
    tiles,
    walls,
    lights,
    sounds,
    tokens,
    regions,
    total,
    hasFaNexus: entryHasFaNexus(documents, moduleData),
    hasMatt: entryHasMatt(documents),
    hasOverhead: (documents.tiles || []).some(isOverheadTileEntry)
  };
}

/**
 * Normalize raw tags (string or string[]) into deduplicated lowercase-trimmed display tags.
 */
export function normalizeTags(tags) {
  const list = Array.isArray(tags)
    ? tags
    : (typeof tags === "string" ? tags.split(",") : []);
  const seen = new Set();
  const result = [];
  for (const raw of list) {
    const clean = String(raw || "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }
  return result;
}

/**
 * Normalize and migrate any blueprint object into canonical schemaVersion 1 format.
 */
export function normalizeBlueprint(raw = {}) {
  const cloned = deepClone(raw || {});
  const now = Date.now();

  const documents = {
    tiles: Array.isArray(cloned.documents?.tiles) ? cloned.documents.tiles : [],
    walls: Array.isArray(cloned.documents?.walls) ? cloned.documents.walls : [],
    lights: Array.isArray(cloned.documents?.lights) ? cloned.documents.lights : [],
    sounds: Array.isArray(cloned.documents?.sounds) ? cloned.documents.sounds : [],
    tokens: Array.isArray(cloned.documents?.tokens) ? cloned.documents.tokens : [],
    regions: Array.isArray(cloned.documents?.regions) ? cloned.documents.regions : []
  };

  // Ensure every entry has a localId and levelRefs
  for (const { key, prefix } of PLACEABLE_COLLECTIONS) {
    documents[key] = documents[key].map((entry, idx) => {
      const normalized = { ...entry };
      normalized.localId = String(normalized.localId || `${prefix}_${idx + 1}`);
      if (key === "tokens") {
        normalized.levelRef = String(normalized.levelRef || DEFAULT_LEVEL_LOCAL_ID);
      } else {
        normalized.levelRefs = Array.isArray(normalized.levelRefs) && normalized.levelRefs.length
          ? normalized.levelRefs.map(String)
          : [DEFAULT_LEVEL_LOCAL_ID];
      }
      normalized.data = normalized.data && typeof normalized.data === "object" ? normalized.data : {};
      return normalized;
    });
  }

  const gridSize = Math.max(20, Math.round(Number(cloned.grid?.size) || STUDIO_DEFAULT_GRID_SIZE));
  const grid = {
    size: gridSize,
    distance: Number(cloned.grid?.distance) || 5,
    units: String(cloned.grid?.units || "ft"),
    type: Number.isFinite(Number(cloned.grid?.type)) ? Number(cloned.grid.type) : 1
  };

  const bounds = {
    minX: Number(cloned.bounds?.minX) || 0,
    minY: Number(cloned.bounds?.minY) || 0,
    maxX: Number(cloned.bounds?.maxX) || 0,
    maxY: Number(cloned.bounds?.maxY) || 0,
    width: Math.max(0, Number(cloned.bounds?.width) || 0),
    height: Math.max(0, Number(cloned.bounds?.height) || 0)
  };

  const levels = Array.isArray(cloned.levels) && cloned.levels.length
    ? cloned.levels.map((lvl, idx) => ({
      localId: String(lvl.localId || `L${idx}`),
      name: String(lvl.name || "Ground"),
      elevationBottom: Number(lvl.elevationBottom) || 0,
      elevationTop: Number.isFinite(Number(lvl.elevationTop)) ? Number(lvl.elevationTop) : 10,
      sort: Number(lvl.sort) || idx
    }))
    : [{
      localId: DEFAULT_LEVEL_LOCAL_ID,
      name: "Ground",
      elevationBottom: 0,
      elevationTop: 10,
      sort: 0
    }];

  const moduleData = cloned.moduleData && typeof cloned.moduleData === "object" ? cloned.moduleData : {};
  const stats = computeStats(documents, moduleData);

  return {
    schemaVersion: SCHEMA_VERSION,
    id: String(cloned.id || generatePrefabId()),
    name: String(cloned.name || "Untitled Prefab").trim() || "Untitled Prefab",
    description: String(cloned.description || "").trim(),
    category: String(cloned.category || DEFAULT_CATEGORIES[DEFAULT_CATEGORIES.length - 1]).trim() || DEFAULT_CATEGORIES[DEFAULT_CATEGORIES.length - 1],
    tags: normalizeTags(cloned.tags),
    thumbnail: cloned.thumbnail ? String(cloned.thumbnail) : "",
    grid,
    bounds,
    defaultSnap: ["grid", "half", "center", "free"].includes(cloned.defaultSnap) ? cloned.defaultSnap : "half",
    levels,
    documents,
    moduleData,
    stats,
    createdAt: Number(cloned.createdAt) || now,
    updatedAt: Number(cloned.updatedAt) || now,
    moduleVersion: String(cloned.moduleVersion || "1.0.0")
  };
}

/**
 * Extract compact metadata for fast Compendium index queries & Browser card rendering.
 */
export function extractMeta(blueprint) {
  const bp = normalizeBlueprint(blueprint);
  const gridSize = bp.grid.size || STUDIO_DEFAULT_GRID_SIZE;
  const gridCols = Math.max(1, Math.round((bp.bounds.width / gridSize) * 10) / 10);
  const gridRows = Math.max(1, Math.round((bp.bounds.height / gridSize) * 10) / 10);

  return {
    schemaVersion: bp.schemaVersion,
    id: bp.id,
    name: bp.name,
    description: bp.description,
    category: bp.category,
    tags: bp.tags,
    thumbnail: bp.thumbnail,
    gridSize,
    gridCols,
    gridRows,
    bounds: bp.bounds,
    stats: bp.stats,
    createdAt: bp.createdAt,
    updatedAt: bp.updatedAt
  };
}

/**
 * Validate a blueprint prior to saving or importing.
 */
export function validateBlueprint(blueprint) {
  const errors = [];
  const warnings = [];

  if (!blueprint || typeof blueprint !== "object") {
    return { valid: false, errors: ["Blueprint must be an object."], warnings };
  }
  if (!blueprint.name || !String(blueprint.name).trim()) {
    errors.push("Blueprint requires a non-empty name.");
  }
  const version = Number(blueprint.schemaVersion ?? SCHEMA_VERSION);
  if (!Number.isInteger(version) || version < 1 || version > SCHEMA_VERSION) {
    errors.push(`Unsupported schemaVersion: ${blueprint.schemaVersion}`);
  }
  const docs = blueprint.documents;
  if (!docs || typeof docs !== "object") {
    errors.push("Blueprint is missing documents object.");
  } else {
    const total = PLACEABLE_COLLECTIONS.reduce((sum, { key }) => sum + (Array.isArray(docs[key]) ? docs[key].length : 0), 0);
    if (total === 0) {
      warnings.push("Blueprint contains 0 placeable objects.");
    }
  }
  return { valid: errors.length === 0, errors, warnings };
}
