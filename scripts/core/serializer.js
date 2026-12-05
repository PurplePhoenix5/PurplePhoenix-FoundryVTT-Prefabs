import {
  DEFAULT_LEVEL_LOCAL_ID,
  MODULE_ID,
  PLACEABLE_COLLECTIONS,
  STUDIO_DEFAULT_GRID_SIZE
} from "../constants.js";
import { extractFaNexusSceneData, sanitizeFaNexusTileOnSave } from "./fa-nexus-adapter.js";
import {
  computeStats,
  deepClone,
  normalizeBlueprint
} from "./schema.js";
import {
  computeDocumentBounds,
  transformLightData,
  transformRegionData,
  transformSoundData,
  transformTileData,
  transformTokenData,
  transformWallData
} from "./transform.js";
import { extractInternalReferences } from "./uuid-remapper.js";

/**
 * Convert a Foundry Document or plain data object into a clean plain object snapshot.
 */
function toPlainData(doc) {
  if (!doc) return {};
  if (typeof doc.toObject === "function") return doc.toObject();
  return deepClone(doc);
}

/**
 * Strip volatile runtime fields that should never be stored in a reusable blueprint.
 */
function stripVolatileFields(docName, data) {
  const out = deepClone(data);
  delete out._id;
  delete out._stats;

  // Restore original locked state if capturing from an already-linked Prefab instance
  if (out.flags?.[MODULE_ID]) {
    if (typeof out.flags[MODULE_ID].origLocked === "boolean" && docName !== "Wall") {
      out.locked = out.flags[MODULE_ID].origLocked;
    }
    delete out.flags[MODULE_ID];
  }

  if (docName === "Tile") {
    sanitizeFaNexusTileOnSave(out);
    if (out.flags?.["monks-active-tiles"]?.history) {
      delete out.flags["monks-active-tiles"].history;
    }
    // Convert Set<number> occlusion.modes into plain array for JSON portability
    if (out.occlusion?.modes instanceof Set) {
      out.occlusion.modes = Array.from(out.occlusion.modes);
    }
  }

  if (docName === "Token") {
    delete out._movementHistory;
    delete out._regions;
    delete out.level;
  }

  if (docName === "Region") {
    delete out._shapeConstraints;
    if (Array.isArray(out.behaviors)) {
      out.behaviors = out.behaviors.map((b) => {
        const cb = deepClone(b);
        delete cb._id;
        delete cb._stats;
        return cb;
      });
    }
  }

  // Strip scene-specific `levels` arrays (replaced by portable levelRefs)
  delete out.levels;

  // Clean empty flags container
  if (out.flags && Object.keys(out.flags).length === 0) {
    out.flags = {};
  }

  return out;
}

/**
 * Compute default center anchor for a set of raw world documents (snapped optionally to grid).
 */
export function computeAutoAnchor(rawSelection, gridSize = STUDIO_DEFAULT_GRID_SIZE, snapToGrid = true) {
  const pseudoDocs = {};
  for (const { key } of PLACEABLE_COLLECTIONS) {
    pseudoDocs[key] = (rawSelection[key] || []).map((doc) => ({ data: toPlainData(doc) }));
  }
  const bounds = computeDocumentBounds(pseudoDocs, gridSize);
  let cx = bounds.minX + (bounds.width / 2);
  let cy = bounds.minY + (bounds.height / 2);
  if (snapToGrid && gridSize > 0) {
    const half = gridSize / 2;
    cx = Math.round(cx / half) * half;
    cy = Math.round(cy / half) * half;
  } else {
    cx = Math.round(cx);
    cy = Math.round(cy);
  }
  return { x: cx, y: cy };
}

/**
 * Serialize a scene selection (or entire Studio scene) into a normalized Blueprint + Integrity Report.
 *
 * @param {object} params
 * @param {object} params.scene              Source Foundry Scene (or mock scene in unit tests)
 * @param {object} params.selection          `{ tiles, walls, lights, sounds, tokens, regions }`
 * @param {{x:number,y:number}} [params.anchor]  Anchor in source scene pixel coordinates
 * @param {number} [params.baseElevation=0]  Base level elevation.bottom to compute elevationOffset from
 * @param {object} [params.meta={}]          Metadata overrides (`id`, `name`, `description`, `category`, `tags`, `thumbnail`, `defaultSnap`, `createdAt`)
 */
export function serializeSelection({
  scene,
  selection = {},
  anchor = null,
  baseElevation = 0,
  meta = {}
} = {}) {
  const sourceSceneId = String(scene?.id || scene?._id || "");
  const gridSize = Math.max(20, Math.round(Number(scene?.grid?.size) || STUDIO_DEFAULT_GRID_SIZE));
  const resolvedAnchor = anchor && Number.isFinite(Number(anchor.x)) && Number.isFinite(Number(anchor.y))
    ? { x: Number(anchor.x), y: Number(anchor.y) }
    : computeAutoAnchor(selection, gridSize, true);

  const uuidToLocalMap = new Map();
  const idToLocalByType = new Map();
  const rawDocs = {
    tiles: [],
    walls: [],
    lights: [],
    sounds: [],
    tokens: [],
    regions: []
  };
  const worldActors = [];

  const relTransformOpts = {
    originAnchor: resolvedAnchor,
    targetAnchor: { x: 0, y: 0 },
    rotationDeg: 0,
    flipX: false,
    flipY: false,
    scale: 1,
    srcGridSize: gridSize,
    dstGridSize: gridSize
  };

  // Pass 1: Assign stable localIds, build UUID/ID lookup maps, normalize coordinates relative to anchor (0, 0)
  for (const { key, documentName, prefix } of PLACEABLE_COLLECTIONS) {
    const sourceList = Array.isArray(selection[key]) ? selection[key] : [];
    sourceList.forEach((doc, index) => {
      const plain = toPlainData(doc);
      const origId = String(doc?.id || plain._id || "");
      const localId = `${prefix}_${index + 1}`;

      if (origId) {
        idToLocalByType.set(`${documentName}:${origId}`, localId);
        if (sourceSceneId) {
          uuidToLocalMap.set(`Scene.${sourceSceneId}.${documentName}.${origId}`, localId);
        }
      }

      // Record embedded RegionBehavior localIds before stripping _id
      const behaviorLocalIds = {};
      if (documentName === "Region" && Array.isArray(plain.behaviors)) {
        plain.behaviors.forEach((beh, bIdx) => {
          const origBehId = String(beh?._id || beh?.id || "");
          const rbLocal = `rb_${bIdx + 1}`;
          if (origBehId) {
            behaviorLocalIds[origBehId] = rbLocal;
            if (sourceSceneId && origId) {
              uuidToLocalMap.set(
                `Scene.${sourceSceneId}.Region.${origId}.RegionBehavior.${origBehId}`,
                `${localId}.${rbLocal}`
              );
            }
          }
        });
      }

      const cleaned = stripVolatileFields(documentName, plain);
      let relativeData = cleaned;
      switch (documentName) {
        case "Tile":
          relativeData = transformTileData(cleaned, relTransformOpts);
          break;
        case "Wall":
          relativeData = transformWallData(cleaned, relTransformOpts);
          break;
        case "AmbientLight":
          relativeData = transformLightData(cleaned, relTransformOpts);
          break;
        case "AmbientSound":
          relativeData = transformSoundData(cleaned, relTransformOpts);
          break;
        case "Token":
          relativeData = transformTokenData(cleaned, relTransformOpts);
          break;
        case "Region":
          relativeData = transformRegionData(cleaned, relTransformOpts);
          break;
      }

      const entry = { localId, data: relativeData };

      if (documentName === "Token") {
        entry.levelRef = DEFAULT_LEVEL_LOCAL_ID;
        entry.elevationOffset = (Number(cleaned.elevation) || 0) - baseElevation;
        const actor = doc?.actor || (cleaned.actorId && globalThis.game?.actors?.get?.(cleaned.actorId)) || null;
        const compendiumUuid = actor?._stats?.compendiumSource
          || actor?.flags?.core?.sourceId
          || null;
        entry.actorMeta = {
          actorId: cleaned.actorId || null,
          actorUuid: actor?.uuid || (cleaned.actorId ? `Actor.${cleaned.actorId}` : null),
          actorName: actor?.name || cleaned.name || "",
          ...(compendiumUuid ? { compendiumUuid } : {})
        };
        if (cleaned.actorId && !compendiumUuid) {
          worldActors.push({ localId, ...entry.actorMeta });
        }
      } else if (documentName === "Region") {
        entry.levelRefs = [DEFAULT_LEVEL_LOCAL_ID];
        entry.behaviorLocalIds = Object.values(behaviorLocalIds);
        const bottom = cleaned.elevation?.bottom;
        const top = cleaned.elevation?.top;
        entry.elevationBottomOffset = (bottom !== null && bottom !== undefined && Number.isFinite(Number(bottom)))
          ? Number(bottom) - baseElevation
          : null;
        entry.elevationTopOffset = (top !== null && top !== undefined && Number.isFinite(Number(top)))
          ? Number(top) - baseElevation
          : null;
      } else if (documentName === "Wall") {
        entry.levelRefs = [DEFAULT_LEVEL_LOCAL_ID];
      } else {
        entry.levelRefs = [DEFAULT_LEVEL_LOCAL_ID];
        entry.elevationOffset = (Number(cleaned.elevation) || 0) - baseElevation;
      }

      rawDocs[key].push(entry);
    });
  }

  // Pass 2: Rewrite internal UUIDs / IDs / MATT coordinate locations into portable placeholders
  const { documents: remappedDocs, report: remapReport } = extractInternalReferences(rawDocs, {
    sourceSceneId,
    anchor: resolvedAnchor,
    uuidToLocalMap,
    idToLocalByType
  });

  // Pass 3: Capture scoped FA Nexus scene composition relationships (if any)
  const moduleData = {};
  const faSceneData = extractFaNexusSceneData(scene, uuidToLocalMap);
  if (faSceneData) {
    moduleData["fa-nexus"] = faSceneData;
  }

  const bounds = computeDocumentBounds(remappedDocs, gridSize);
  const now = Date.now();
  const blueprint = normalizeBlueprint({
    ...meta,
    grid: {
      size: gridSize,
      distance: Number(scene?.grid?.distance) || 5,
      units: String(scene?.grid?.units || "ft"),
      type: Number.isFinite(Number(scene?.grid?.type)) ? Number(scene.grid.type) : 1
    },
    bounds,
    levels: [{
      localId: DEFAULT_LEVEL_LOCAL_ID,
      name: "Ground",
      elevationBottom: 0,
      elevationTop: Number(scene?.grid?.distance) ? Number(scene.grid.distance) * 2 : 10,
      sort: 0
    }],
    documents: remappedDocs,
    moduleData,
    stats: computeStats(remappedDocs, moduleData),
    createdAt: meta.createdAt || now,
    updatedAt: now
  });

  const integrityReport = buildIntegrityReport(blueprint, remapReport, worldActors);
  return { blueprint, integrityReport, anchor: resolvedAnchor };
}

/**
 * Build structured, user-friendly integrity items for the Studio Inspector & Capture Dialog.
 */
export function buildIntegrityReport(blueprint, remapReport, worldActors = []) {
  const items = [];
  const internalCount = remapReport?.internalLinks?.length || 0;
  const relCoordCount = remapReport?.mattRelativeLocations || 0;
  const externalCount = remapReport?.externalSceneLinks?.length || 0;

  if (internalCount > 0) {
    items.push({
      level: "ok",
      key: "PP_PREFABS.Integrity.InternalLinks",
      data: { count: internalCount }
    });
  }
  if (relCoordCount > 0) {
    items.push({
      level: "ok",
      key: "PP_PREFABS.Integrity.MattRelativeLocations",
      data: { count: relCoordCount }
    });
  }
  if (blueprint.stats.hasFaNexus) {
    items.push({
      level: "ok",
      key: "PP_PREFABS.Integrity.FaNexusPreserved",
      data: {}
    });
  }
  if (blueprint.stats.hasOverhead) {
    items.push({
      level: "ok",
      key: "PP_PREFABS.Integrity.OverheadPreserved",
      data: {}
    });
  }
  if (worldActors.length > 0) {
    items.push({
      level: "warn",
      key: "PP_PREFABS.Integrity.WorldActors",
      data: { count: worldActors.length }
    });
  }
  if (externalCount > 0) {
    items.push({
      level: "warn",
      key: "PP_PREFABS.Integrity.ExternalSceneLinks",
      data: { count: externalCount }
    });
  }
  if (blueprint.stats.total === 0) {
    items.push({
      level: "info",
      key: "PP_PREFABS.Integrity.Empty",
      data: {}
    });
  }

  return {
    items,
    internalLinkCount: internalCount,
    externalSceneLinkCount: externalCount,
    worldActorCount: worldActors.length,
    mattRelativeLocations: relCoordCount
  };
}
