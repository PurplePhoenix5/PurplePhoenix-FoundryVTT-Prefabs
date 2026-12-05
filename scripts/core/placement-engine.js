import {
  FA_NEXUS_SAFE_DELETE_OPTIONS,
  FA_NEXUS_SAFE_UPDATE_OPTIONS,
  MODULE_ID,
  PLACEABLE_COLLECTIONS
} from "../constants.js";
import {
  mergeFaNexusCompositionRegistry,
  prepareFaNexusTileOnPlace,
  pruneFaNexusCompositionRegistry
} from "./fa-nexus-adapter.js";
import {
  deepClone,
  generateInstanceId,
  normalizeBlueprint,
  randomDocId
} from "./schema.js";
import { serializeSelection } from "./serializer.js";
import {
  computeDocumentBounds,
  normalizeAngle,
  transformAngle,
  transformLightData,
  transformRegionData,
  transformSoundData,
  transformTileData,
  transformTokenData,
  transformWallData
} from "./transform.js";
import {
  applyInternalReferences,
  transformMattActionsCoordinates
} from "./uuid-remapper.js";

/**
 * Derive a short, Tagger-safe per-instance tag suffix (e.g. "-pp4f9a2c") from an instanceId.
 */
export function makeInstanceTagSuffix(instanceId) {
  if (!instanceId) return "";
  const clean = String(instanceId).replace(/[^a-z0-9]/gi, "").toLowerCase();
  const tail = clean.slice(-6).padStart(6, "0");
  return `-pp${tail}`;
}

/**
 * Build a Foundry v14-compatible forced-deletion update patch (uses `ForcedDeletion`
 * when running inside Foundry v14 to avoid deprecation warnings, falling back to `-=` in Node tests).
 */
export function makeDeletePatch(dotPath) {
  const ForcedDeletion = globalThis.foundry?.data?.operators?.ForcedDeletion;
  if (typeof ForcedDeletion === "function") {
    return { [dotPath]: new ForcedDeletion() };
  }
  const parts = String(dotPath).split(".");
  const leaf = parts.pop();
  return { [[...parts, `-=${leaf}`].join(".")]: null };
}

/**
 * Resolve the active/target Level object on a Foundry v14 Scene.
 */
export function resolveTargetLevel(scene, explicitLevel = null) {
  if (explicitLevel) return explicitLevel;
  if (globalThis.canvas?.scene?.id === scene?.id && globalThis.canvas?.level) {
    return globalThis.canvas.level;
  }
  const levels = scene?.levels;
  if (levels) {
    const initialId = scene.initialLevel;
    if (initialId && typeof levels.get === "function") {
      const found = levels.get(initialId);
      if (found) return found;
    }
    const first = Array.isArray(levels) ? levels[0] : levels.contents?.[0];
    if (first) return first;
  }
  return {
    id: scene?.initialLevel || "defaultLevel0000",
    elevation: { bottom: 0, top: 10 }
  };
}

/**
 * Generate a collision-free 16-char Foundry document ID within a scene embedded collection.
 */
function allocateUniqueId(existingSet, usedSet) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = randomDocId(16);
    if (!existingSet.has(candidate) && !usedSet.has(candidate)) {
      usedSet.add(candidate);
      return candidate;
    }
  }
  const fallback = randomDocId(16);
  usedSet.add(fallback);
  return fallback;
}

function getCollectionExistingIds(scene, collectionKey) {
  const col = scene?.[collectionKey];
  const ids = new Set();
  if (!col) return ids;
  if (typeof col.keys === "function") {
    for (const id of col.keys()) ids.add(id);
  } else if (Array.isArray(col)) {
    for (const item of col) {
      if (item?.id || item?._id) ids.add(item.id || item._id);
    }
  }
  return ids;
}

/**
 * Pure payload builder for placing a Blueprint onto a target Scene (unit-testable without Foundry runtime).
 * Pre-generates collision-free 16-char IDs for every embedded document & RegionBehavior so all
 * MATT/v14/FA-Nexus internal UUID references are completely resolved BEFORE database creation.
 */
export function buildPlacementPayload({
  blueprint: rawBlueprint,
  targetScene,
  targetAnchor = { x: 0, y: 0 },
  targetLevel = null,
  rotationDeg = 0,
  flipX = false,
  flipY = false,
  scaleToTargetGrid = true,
  rotateFaNexusShadows = false,
  tagAsInstance = true,
  instanceId = null,
  prefabUuid = null,
  worldActors = null,
  compendiumActorMap = null
} = {}) {
  const blueprint = normalizeBlueprint(rawBlueprint);
  const sceneId = String(targetScene?.id || targetScene?._id || "");
  const level = resolveTargetLevel(targetScene, targetLevel);
  const targetLevelId = level.id;
  const baseElevation = Number(level.elevation?.bottom) || 0;

  const srcGridSize = blueprint.grid.size || 100;
  const dstGridSize = Math.max(20, Math.round(Number(targetScene?.grid?.size) || srcGridSize));
  const scale = scaleToTargetGrid ? (dstGridSize / srcGridSize) : 1;

  const resolvedInstanceId = tagAsInstance ? (instanceId || generateInstanceId()) : null;
  const transformOpts = {
    originAnchor: { x: 0, y: 0 },
    targetAnchor: { x: Number(targetAnchor.x) || 0, y: Number(targetAnchor.y) || 0 },
    rotationDeg: normalizeAngle(rotationDeg),
    flipX: Boolean(flipX),
    flipY: Boolean(flipY),
    scale,
    srcGridSize,
    dstGridSize,
    rotateFaNexusShadows: Boolean(rotateFaNexusShadows)
  };

  const localToNewIdMap = new Map();
  const localToNewUuidMap = new Map();
  const preparedByType = {
    tiles: [],
    walls: [],
    lights: [],
    sounds: [],
    tokens: [],
    regions: []
  };
  const warnings = [];
  const actorLookup = worldActors || globalThis.game?.actors || null;

  // Step 1: Allocate unique IDs & transform geometry
  for (const { key, documentName } of PLACEABLE_COLLECTIONS) {
    const existingIds = getCollectionExistingIds(targetScene, key);
    const usedIds = new Set();

    for (const entry of blueprint.documents[key] || []) {
      const newId = allocateUniqueId(existingIds, usedIds);
      localToNewIdMap.set(entry.localId, newId);
      if (sceneId) {
        localToNewUuidMap.set(entry.localId, `Scene.${sceneId}.${documentName}.${newId}`);
      }

      let data = deepClone(entry.data || {});
      switch (documentName) {
        case "Tile":
          data = transformTileData(data, transformOpts);
          data.elevation = baseElevation + (Number(entry.elevationOffset) || 0);
          data.levels = [targetLevelId];
          prepareFaNexusTileOnPlace(data, { targetLevelId });
          break;

        case "Wall":
          data = transformWallData(data, transformOpts);
          data.levels = [targetLevelId];
          break;

        case "AmbientLight":
          data = transformLightData(data, transformOpts);
          data.elevation = baseElevation + (Number(entry.elevationOffset) || 0);
          data.levels = [targetLevelId];
          break;

        case "AmbientSound":
          data = transformSoundData(data, transformOpts);
          data.elevation = baseElevation + (Number(entry.elevationOffset) || 0);
          data.levels = [targetLevelId];
          break;

        case "Token": {
          data = transformTokenData(data, transformOpts);
          data.elevation = baseElevation + (Number(entry.elevationOffset) || 0);
          data.level = targetLevelId;
          // Resolve actorId from World Actors or pre-resolved Compendium Actors; graceful fallback if missing
          const requestedActorId = data.actorId || entry.actorMeta?.actorId || null;
          const compendiumUuid = entry.actorMeta?.compendiumUuid || null;
          const resolvedCompActorId = compendiumUuid && compendiumActorMap?.get?.(compendiumUuid)
            ? compendiumActorMap.get(compendiumUuid)
            : null;
          if (requestedActorId) {
            const hasActor = typeof actorLookup?.get === "function"
              ? Boolean(actorLookup.get(requestedActorId))
              : (typeof actorLookup?.has === "function" ? actorLookup.has(requestedActorId) : true);
            if (hasActor) {
              data.actorId = requestedActorId;
            } else if (resolvedCompActorId) {
              data.actorId = resolvedCompActorId;
            } else {
              warnings.push({
                type: "missingActor",
                localId: entry.localId,
                actorId: requestedActorId,
                actorName: entry.actorMeta?.actorName || data.name || entry.localId
              });
              data.actorId = null;
              data.actorLink = false;
            }
          } else if (resolvedCompActorId) {
            data.actorId = resolvedCompActorId;
          }
          break;
        }

        case "Region": {
          data = transformRegionData(data, transformOpts);
          data.levels = [targetLevelId];
          data.elevation ??= { bottom: null, top: null, topInclusive: false };
          if (entry.elevationBottomOffset !== null && entry.elevationBottomOffset !== undefined) {
            data.elevation.bottom = baseElevation + Number(entry.elevationBottomOffset);
          }
          if (entry.elevationTopOffset !== null && entry.elevationTopOffset !== undefined) {
            data.elevation.top = baseElevation + Number(entry.elevationTopOffset);
          }

          // Pre-generate embedded RegionBehavior IDs so toggleBehavior UUIDs resolve cleanly
          const usedBehIds = new Set();
          if (Array.isArray(data.behaviors)) {
            data.behaviors = data.behaviors.map((beh, bIdx) => {
              const nextBeh = deepClone(beh);
              const behId = allocateUniqueId(new Set(), usedBehIds);
              nextBeh._id = behId;
              const rbLocal = entry.behaviorLocalIds?.[bIdx] || `rb_${bIdx + 1}`;
              const compositeKey = `${entry.localId}.${rbLocal}`;
              localToNewIdMap.set(compositeKey, behId);
              if (sceneId) {
                localToNewUuidMap.set(compositeKey, `Scene.${sceneId}.Region.${newId}.RegionBehavior.${behId}`);
              }
              // Map native changeLevel behavior target to active level when referencing L0
              if (nextBeh.type === "changeLevel" && nextBeh.system?.level === "L0") {
                nextBeh.system.level = targetLevelId;
              }
              return nextBeh;
            });
          }
          break;
        }
      }

      data._id = newId;
      data.flags = data.flags && typeof data.flags === "object" ? data.flags : {};
      if (tagAsInstance) {
        const hasNativeLocked = documentName !== "Wall";
        const origLocked = hasNativeLocked ? Boolean(data.locked) : false;
        if (hasNativeLocked) {
          // Lock linked component on its native layer until the Prefab instance is unlinked
          data.locked = true;
        }
        data.flags[MODULE_ID] = {
          instanceId: resolvedInstanceId,
          prefabId: blueprint.id,
          localId: entry.localId,
          ...(hasNativeLocked ? { origLocked } : {})
        };
      }

      preparedByType[key].push(data);
    }
  }

  // Step 2: Resolve all {{pp-ref:...}}, {{pp-id:...}}, {{pp-tag:...}}, and { __ppRelCoord: true } placeholders
  const instanceTagSuffix = tagAsInstance ? makeInstanceTagSuffix(resolvedInstanceId) : "";
  const resolvedByType = applyInternalReferences(preparedByType, {
    targetSceneId: sceneId,
    localToNewIdMap,
    localToNewUuidMap,
    instanceTagSuffix,
    transformOpts
  });

  const instanceMeta = tagAsInstance
    ? {
      instanceId: resolvedInstanceId,
      prefabId: blueprint.id,
      prefabUuid: prefabUuid || null,
      prefabName: blueprint.name,
      anchor: { x: Math.round(transformOpts.targetAnchor.x), y: Math.round(transformOpts.targetAnchor.y) },
      rotation: transformOpts.rotationDeg,
      flipX: transformOpts.flipX,
      flipY: transformOpts.flipY,
      scale,
      defaultSnap: blueprint.defaultSnap || "half",
      locked: false,
      levelId: targetLevelId,
      createdAt: Date.now()
    }
    : null;

  return {
    preparedByType: resolvedByType,
    instanceId: resolvedInstanceId,
    instanceMeta,
    localToNewIdMap,
    localToNewUuidMap,
    warnings
  };
}

/**
 * Resolve any blueprint Tokens referencing a Compendium Actor UUID (`actorMeta.compendiumUuid`)
 * to an existing World Actor or import that Actor once from its Compendium pack.
 */
async function resolveCompendiumActorsForBlueprint(blueprint) {
  const map = new Map();
  const tokens = blueprint?.documents?.tokens || [];
  if (!tokens.length || !globalThis.game?.actors || !globalThis.game?.packs) return map;

  const neededUuids = new Set();
  for (const entry of tokens) {
    const requestedActorId = entry?.data?.actorId || entry?.actorMeta?.actorId || null;
    if (requestedActorId && game.actors.get(requestedActorId)) continue;
    const compUuid = entry?.actorMeta?.compendiumUuid;
    if (typeof compUuid === "string" && compUuid.startsWith("Compendium.")) {
      neededUuids.add(compUuid);
    }
  }

  for (const compUuid of neededUuids) {
    // 1. Reuse already-imported World Actor with matching compendium source
    const existing = game.actors.find((a) => (
      a._stats?.compendiumSource === compUuid
      || a.flags?.core?.sourceId === compUuid
    ));
    if (existing) {
      map.set(compUuid, existing.id);
      continue;
    }

    // 2. Import once from Compendium pack (`Compendium.<scope>.<pack>.Actor.<id>`)
    try {
      const match = /^Compendium\.([^.]+\.[^.]+)\.Actor\.([A-Za-z0-9]+)$/.exec(compUuid);
      if (!match) continue;
      const [, packId, docId] = match;
      const pack = game.packs.get(packId);
      if (!pack) continue;
      const imported = await game.actors.importFromCompendium(pack, docId);
      if (imported?.id) {
        map.set(compUuid, imported.id);
      }
    } catch (err) {
      console.warn(`${MODULE_ID} | Could not auto-import compendium actor ${compUuid}:`, err);
    }
  }

  return map;
}

/**
 * Place a Blueprint onto a target Scene in a single pass using `{ keepId: true }`.
 */
export async function placeBlueprint(blueprint, options = {}) {
  const targetScene = options.targetScene || canvas?.scene;
  if (!targetScene) throw new Error("No target scene available for placement.");

  const compendiumActorMap = options.compendiumActorMap
    || await resolveCompendiumActorsForBlueprint(blueprint);

  const payload = buildPlacementPayload({
    ...options,
    blueprint,
    targetScene,
    compendiumActorMap
  });

  const created = {
    tiles: [],
    walls: [],
    lights: [],
    sounds: [],
    tokens: [],
    regions: []
  };

  // Create in dependency order: Tiles -> Walls -> Lights -> Sounds -> Tokens -> Regions
  for (const { key, documentName } of PLACEABLE_COLLECTIONS) {
    const batch = payload.preparedByType[key];
    if (!batch?.length) continue;
    const createOpts = { keepId: true };
    if (documentName === "Wall") {
      Object.assign(createOpts, FA_NEXUS_SAFE_UPDATE_OPTIONS);
    }
    created[key] = await targetScene.createEmbeddedDocuments(documentName, batch, createOpts);
  }

  // Merge scoped FA Nexus composition relationships if present
  if (blueprint.moduleData?.["fa-nexus"]) {
    await mergeFaNexusCompositionRegistry(targetScene, blueprint.moduleData, payload.localToNewUuidMap);
  }

  // Persist canonical instance record on the Scene
  if (payload.instanceMeta) {
    await targetScene.update({
      [`flags.${MODULE_ID}.instances.${payload.instanceId}`]: payload.instanceMeta
    });
  }

  // Notify user gently if any actors were missing during placement
  if (payload.warnings.length > 0 && globalThis.ui?.notifications) {
    const names = payload.warnings.map((w) => w.actorName).join(", ");
    ui.notifications.warn(
      game.i18n.format("PP_PREFABS.Warnings.MissingActorsPlaced", { names })
    );
  }

  return {
    instanceId: payload.instanceId,
    instanceMeta: payload.instanceMeta,
    created,
    warnings: payload.warnings
  };
}

/**
 * Return all canonical instance metadata records stored on a Scene.
 */
export function getSceneInstances(scene) {
  const raw = scene?.getFlag?.(MODULE_ID, "instances") || scene?.flags?.[MODULE_ID]?.instances || {};
  return raw && typeof raw === "object" ? raw : {};
}

/**
 * Group all linked embedded documents on a Scene by `instanceId` in a single O(N) pass.
 *
 * @param {object} scene
 * @returns {Map<string, { tiles: object[], walls: object[], lights: object[], sounds: object[], tokens: object[], regions: object[] }>}
 */
export function groupSceneMembersByInstance(scene) {
  const byInstance = new Map();
  if (!scene) return byInstance;

  for (const { key } of PLACEABLE_COLLECTIONS) {
    const col = scene[key];
    const list = col?.contents || (Array.isArray(col) ? col : []);
    for (const doc of list) {
      const instId = doc?.getFlag?.(MODULE_ID, "instanceId") ?? doc?.flags?.[MODULE_ID]?.instanceId;
      if (!instId) continue;
      let bucket = byInstance.get(instId);
      if (!bucket) {
        bucket = { tiles: [], walls: [], lights: [], sounds: [], tokens: [], regions: [] };
        byInstance.set(instId, bucket);
      }
      bucket[key].push(doc);
    }
  }
  return byInstance;
}

/**
 * Collect all live embedded documents belonging to an instanceId on a Scene.
 */
export function getInstanceMembers(scene, instanceId) {
  const empty = { tiles: [], walls: [], lights: [], sounds: [], tokens: [], regions: [] };
  if (!scene || !instanceId) return empty;
  return groupSceneMembersByInstance(scene).get(instanceId) || empty;
}

export function countMembers(members) {
  return PLACEABLE_COLLECTIONS.reduce((sum, { key }) => sum + (members[key]?.length || 0), 0);
}

/**
 * Filter out explicitly unlocked gameplay Tokens from an instance's member set
 * (unless the instance consists solely of unlocked Tokens).
 */
export function filterActiveInstanceMembers(members) {
  const out = {};
  let nonUnlockedCount = 0;
  for (const { key } of PLACEABLE_COLLECTIONS) {
    const list = members?.[key] || [];
    const filtered = key === "tokens" ? list.filter((d) => d?.locked !== false) : list;
    nonUnlockedCount += filtered.length;
    out[key] = filtered;
  }
  if (nonUnlockedCount === 0 && (members?.tokens?.length || 0) > 0) {
    out.tokens = [...members.tokens];
  }
  return out;
}

/**
 * Compute the live world bounding box from an already-collected member map without cloning documents.
 */
export function getInstanceBoundsFromMembers(members, gridSize = 100) {
  const active = filterActiveInstanceMembers(members);
  return computeDocumentBounds(active, gridSize);
}

/**
 * Compute the live world bounding box of a placed Prefab instance.
 * Unlocked Tokens that the GM released into active play are excluded from bounds
 * as long as other members (or still-locked Tokens) remain, so wandering guards
 * do not stretch the Prefab's selection frame across the map.
 */
export function getInstanceBounds(scene, instanceId) {
  const members = getInstanceMembers(scene, instanceId);
  const gridSize = scene?.grid?.size || 100;
  return getInstanceBoundsFromMembers(members, gridSize);
}

/**
 * Apply the exact inverse of a placed instance's world transform (`rotation`, `flipX`, `flipY`)
 * around `meta.anchor` so saving a rotated/flipped instance back into its World Prefab preserves
 * the original canonical orientation of the blueprint.
 */
export function untransformMembersForSave(members, meta, { sceneId = "", gridSize = 100, rotateFaNexusShadows = false } = {}) {
  const rot = normalizeAngle(meta?.rotation || 0);
  const fx = Boolean(meta?.flipX);
  const fy = Boolean(meta?.flipY);
  if (rot === 0 && !fx && !fy) return members;

  const anchor = { x: Number(meta?.anchor?.x) || 0, y: Number(meta?.anchor?.y) || 0 };
  const oddFlip = fx !== fy;
  const invOpts = {
    originAnchor: anchor,
    targetAnchor: anchor,
    rotationDeg: normalizeAngle(oddFlip ? rot : -rot),
    flipX: fx,
    flipY: fy,
    scale: 1,
    srcGridSize: gridSize,
    dstGridSize: gridSize,
    rotateFaNexusShadows: Boolean(rotateFaNexusShadows)
  };

  const out = {};
  for (const { key, documentName } of PLACEABLE_COLLECTIONS) {
    out[key] = (members?.[key] || []).map((doc) => {
      const src = typeof doc.toObject === "function" ? doc.toObject() : deepClone(doc);
      const origId = doc?.id || src._id;
      let next = src;
      switch (documentName) {
        case "Tile": {
          next = transformTileData(src, invOpts);
          const mattActions = next.flags?.["monks-active-tiles"]?.actions;
          if (Array.isArray(mattActions) && mattActions.length) {
            const { actions: nextActions, changed } = transformMattActionsCoordinates(mattActions, {
              sceneId,
              transformOpts: invOpts
            });
            if (changed) next.flags["monks-active-tiles"].actions = nextActions;
          }
          break;
        }
        case "Wall":
          next = transformWallData(src, invOpts);
          break;
        case "AmbientLight":
          next = transformLightData(src, invOpts);
          break;
        case "AmbientSound":
          next = transformSoundData(src, invOpts);
          break;
        case "Token":
          next = transformTokenData(src, invOpts);
          break;
        case "Region":
          next = transformRegionData(src, invOpts);
          break;
      }
      if (origId) next._id = origId;
      return {
        id: origId,
        actor: doc?.actor || null,
        toObject: () => next
      };
    });
  }
  return out;
}

/**
 * Transform an existing placed Prefab instance (move, rotate, mirror) around its anchor,
 * preserving any manual GM tweaks made to individual member documents.
 */
export async function transformPlacedInstance(scene, instanceId, {
  targetAnchor = null,
  deltaRotationDeg = 0,
  flipX = false,
  flipY = false,
  rotateFaNexusShadows = false
} = {}) {
  if (!scene || !instanceId) return false;
  const instances = getSceneInstances(scene);
  const meta = instances[instanceId];
  const members = getInstanceMembers(scene, instanceId);
  if (!meta || countMembers(members) === 0) return false;

  const originAnchor = { x: Number(meta.anchor?.x) || 0, y: Number(meta.anchor?.y) || 0 };
  const resolvedTargetAnchor = targetAnchor
    ? { x: Math.round(Number(targetAnchor.x) || 0), y: Math.round(Number(targetAnchor.y) || 0) }
    : originAnchor;

  const gridSize = scene.grid?.size || 100;
  const opts = {
    originAnchor,
    targetAnchor: resolvedTargetAnchor,
    rotationDeg: deltaRotationDeg,
    flipX: Boolean(flipX),
    flipY: Boolean(flipY),
    scale: 1,
    srcGridSize: gridSize,
    dstGridSize: gridSize,
    rotateFaNexusShadows
  };

  const updatePromises = [];

  for (const { key, documentName } of PLACEABLE_COLLECTIONS) {
    // Skip Tokens that the GM explicitly unlocked for independent gameplay
    const docs = documentName === "Token"
      ? members[key].filter((doc) => doc?.locked !== false)
      : members[key];
    if (!docs.length) continue;

    const updates = docs.map((doc) => {
      const src = typeof doc.toObject === "function" ? doc.toObject() : deepClone(doc);
      let next;
      switch (documentName) {
        case "Tile": {
          next = transformTileData(src, opts);
          const patch = {
            _id: doc.id,
            x: next.x,
            y: next.y,
            width: next.width,
            height: next.height,
            rotation: next.rotation
          };
          if (flipX || flipY) {
            patch["texture.scaleX"] = next.texture?.scaleX ?? 1;
            patch["texture.scaleY"] = next.texture?.scaleY ?? 1;
            if (next.texture?.anchorX !== undefined) patch["texture.anchorX"] = next.texture.anchorX;
            if (next.texture?.anchorY !== undefined) patch["texture.anchorY"] = next.texture.anchorY;
          }
          if (rotateFaNexusShadows && next.flags?.["fa-nexus"]) {
            const fa = next.flags["fa-nexus"];
            if (fa.shadowOffsetAngle !== undefined) patch["flags.fa-nexus.shadowOffsetAngle"] = fa.shadowOffsetAngle;
            if (fa.shadowOffsetX !== undefined) patch["flags.fa-nexus.shadowOffsetX"] = fa.shadowOffsetX;
            if (fa.shadowOffsetY !== undefined) patch["flags.fa-nexus.shadowOffsetY"] = fa.shadowOffsetY;
          }
          // Keep raw MATT world-coordinate locations (e.g. teleport coordinates) in sync on move/rotate/flip
          const mattActions = src.flags?.["monks-active-tiles"]?.actions;
          if (Array.isArray(mattActions) && mattActions.length) {
            const { actions: nextActions, changed } = transformMattActionsCoordinates(mattActions, {
              sceneId: scene.id,
              transformOpts: opts
            });
            if (changed) {
              patch["flags.monks-active-tiles.actions"] = nextActions;
            }
          }
          return patch;
        }
        case "Wall": {
          next = transformWallData(src, opts);
          const patch = { _id: doc.id, c: next.c, dir: next.dir };
          if (next.animation) patch.animation = next.animation;
          return patch;
        }
        case "AmbientLight": {
          next = transformLightData(src, opts);
          return { _id: doc.id, x: next.x, y: next.y, rotation: next.rotation };
        }
        case "AmbientSound": {
          next = transformSoundData(src, opts);
          return { _id: doc.id, x: next.x, y: next.y };
        }
        case "Token": {
          next = transformTokenData(src, opts);
          const patch = {
            _id: doc.id,
            x: next.x,
            y: next.y,
            width: next.width,
            height: next.height,
            rotation: next.rotation
          };
          if (flipX || flipY) {
            patch["texture.scaleX"] = next.texture?.scaleX ?? 1;
            patch["texture.scaleY"] = next.texture?.scaleY ?? 1;
          }
          return patch;
        }
        case "Region": {
          next = transformRegionData(src, opts);
          return { _id: doc.id, shapes: next.shapes };
        }
      }
      return null;
    }).filter(Boolean);

    if (updates.length) {
      const updateOpts = { ppPrefabsInternal: true };
      if (documentName === "Wall") Object.assign(updateOpts, FA_NEXUS_SAFE_UPDATE_OPTIONS);
      if (documentName === "Token") updateOpts.animate = false;
      updatePromises.push(scene.updateEmbeddedDocuments(documentName, updates, updateOpts));
    }
  }

  await Promise.all(updatePromises);

  const nextMeta = {
    ...meta,
    anchor: resolvedTargetAnchor,
    rotation: transformAngle(Number(meta.rotation) || 0, {
      rotationDeg: Number(deltaRotationDeg) || 0,
      flipX: Boolean(flipX),
      flipY: Boolean(flipY),
      directionMode: "sprite"
    }),
    flipX: flipX ? !meta.flipX : Boolean(meta.flipX),
    flipY: flipY ? !meta.flipY : Boolean(meta.flipY)
  };
  await scene.update({ [`flags.${MODULE_ID}.instances.${instanceId}`]: nextMeta });
  return true;
}

/**
 * Duplicate a placed Prefab instance with fresh IDs and fully remapped internal MATT/v14 UUIDs.
 */
export async function duplicatePlacedInstance(scene, instanceId, { offset = { x: 100, y: 100 } } = {}) {
  const instances = getSceneInstances(scene);
  const meta = instances[instanceId];
  const members = getInstanceMembers(scene, instanceId);
  if (!meta || countMembers(members) === 0) return null;

  const level = resolveTargetLevel(scene, scene.levels?.get?.(meta.levelId));
  const baseElevation = Number(level?.elevation?.bottom) || 0;

  const activeMembers = filterActiveInstanceMembers(members);
  const { blueprint } = serializeSelection({
    scene,
    selection: activeMembers,
    anchor: meta.anchor,
    baseElevation,
    meta: {
      id: meta.prefabId,
      name: meta.prefabName
    }
  });

  return placeBlueprint(blueprint, {
    targetScene: scene,
    targetAnchor: {
      x: (Number(meta.anchor?.x) || 0) + (Number(offset.x) || 0),
      y: (Number(meta.anchor?.y) || 0) + (Number(offset.y) || 0)
    },
    targetLevel: level,
    rotationDeg: 0,
    flipX: false,
    flipY: false,
    scaleToTargetGrid: false,
    prefabUuid: meta.prefabUuid
  });
}

/**
 * Batch-set lock state for one or more placed Prefab instances in a single Scene update.
 */
export async function setPlacedInstancesLocked(scene, instanceIds, locked) {
  if (!scene || !Array.isArray(instanceIds) || !instanceIds.length) return false;
  const instances = getSceneInstances(scene);
  const patch = {};
  let count = 0;
  for (const id of instanceIds) {
    if (!instances[id]) continue;
    patch[`flags.${MODULE_ID}.instances.${id}.locked`] = Boolean(locked);
    count += 1;
  }
  if (!count) return false;
  await scene.update(patch);
  return true;
}

/**
 * Toggle lock state of a placed Prefab instance (prevents accidental move/rotate/flip/unlink/delete).
 */
export async function setPlacedInstanceLocked(scene, instanceId, locked) {
  if (!scene || !instanceId) return false;
  return setPlacedInstancesLocked(scene, [instanceId], locked);
}

/**
 * Batch-unlink one or more placed Prefab instances in a single update per document type.
 */
export async function unlinkPlacedInstances(scene, instanceIds) {
  if (!scene || !Array.isArray(instanceIds) || !instanceIds.length) return false;
  const idSet = new Set(instanceIds.filter(Boolean));
  if (!idSet.size) return false;

  const grouped = groupSceneMembersByInstance(scene);
  const promises = [];

  for (const { key, documentName } of PLACEABLE_COLLECTIONS) {
    const docs = [];
    for (const instId of idSet) {
      const m = grouped.get(instId);
      if (m?.[key]?.length) docs.push(...m[key]);
    }
    if (!docs.length) continue;

    const hasNativeLocked = documentName !== "Wall";
    const updates = docs.map((d) => {
      const patch = { _id: d.id, ...makeDeletePatch(`flags.${MODULE_ID}`) };
      if (hasNativeLocked) {
        const origLocked = Boolean(d.getFlag?.(MODULE_ID, "origLocked") ?? d.flags?.[MODULE_ID]?.origLocked);
        patch.locked = (documentName === "Token" && d.locked === false) ? false : origLocked;
      }
      return patch;
    });
    const opts = { ppPrefabsInternal: true };
    if (documentName === "Wall") Object.assign(opts, FA_NEXUS_SAFE_UPDATE_OPTIONS);
    promises.push(scene.updateEmbeddedDocuments(documentName, updates, opts));
  }

  await Promise.all(promises);
  const scenePatch = {};
  for (const instId of idSet) {
    Object.assign(scenePatch, makeDeletePatch(`flags.${MODULE_ID}.instances.${instId}`));
  }
  await scene.update(scenePatch);
  return true;
}

/**
 * Unlink a placed instance so all documents remain as regular standalone Foundry placeables
 * and restore each component's original pre-link `locked` state.
 */
export async function unlinkPlacedInstance(scene, instanceId) {
  if (!scene || !instanceId) return false;
  return unlinkPlacedInstances(scene, [instanceId]);
}

/**
 * Batch-delete one or more placed Prefab instances cleanly in reverse dependency order.
 */
export async function deletePlacedInstances(scene, instanceIds) {
  if (!scene || !Array.isArray(instanceIds) || !instanceIds.length) return false;
  const idSet = new Set(instanceIds.filter(Boolean));
  if (!idSet.size) return false;

  const grouped = groupSceneMembersByInstance(scene);
  const deletedUuids = new Set();

  for (const instId of idSet) {
    const members = grouped.get(instId);
    if (!members) continue;
    for (const { key } of PLACEABLE_COLLECTIONS) {
      for (const d of members[key]) {
        if (d?.uuid) deletedUuids.add(d.uuid);
      }
    }
  }

  // Delete in reverse dependency order: Regions -> Tokens -> Sounds -> Lights -> Walls -> Tiles
  const reversed = [...PLACEABLE_COLLECTIONS].reverse();
  for (const { key, documentName } of reversed) {
    const ids = [];
    for (const instId of idSet) {
      const members = grouped.get(instId);
      if (members?.[key]?.length) {
        for (const d of members[key]) {
          if (d?.id) ids.push(d.id);
        }
      }
    }
    if (!ids.length) continue;
    await scene.deleteEmbeddedDocuments(documentName, ids, {
      ppPrefabsInternal: true,
      ...FA_NEXUS_SAFE_DELETE_OPTIONS
    });
  }

  await pruneFaNexusCompositionRegistry(scene, deletedUuids);
  const scenePatch = {};
  for (const instId of idSet) {
    Object.assign(scenePatch, makeDeletePatch(`flags.${MODULE_ID}.instances.${instId}`));
  }
  await scene.update(scenePatch);
  return true;
}

/**
 * Delete an entire placed Prefab instance cleanly, including FA Nexus cleanup guards so
 * shared mask files are never destroyed on disk.
 */
export async function deletePlacedInstance(scene, instanceId) {
  if (!scene || !instanceId) return false;
  return deletePlacedInstances(scene, [instanceId]);
}

/**
 * Clean up canonical scene instance metadata if the last member of an instance was manually deleted.
 */
export async function pruneOrphanedInstance(scene, instanceId) {
  if (!scene || !instanceId) return;
  const instances = getSceneInstances(scene);
  if (!instances[instanceId]) return;
  const members = getInstanceMembers(scene, instanceId);
  if (countMembers(members) === 0) {
    await scene.update(makeDeletePatch(`flags.${MODULE_ID}.instances.${instanceId}`));
  }
}
