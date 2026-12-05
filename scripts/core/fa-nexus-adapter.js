import { FA_NEXUS_SAFE_DELETE_OPTIONS, FA_NEXUS_SAFE_UPDATE_OPTIONS, REF_SUFFIX, REF_UUID_PREFIX } from "../constants.js";
import { deepClone } from "./schema.js";
import { resolvePlaceholdersDeep } from "./uuid-remapper.js";

const FA_NEXUS_ID = "fa-nexus";

/**
 * Strip scene-specific FA Nexus fields from a Tile data object during save,
 * while preserving all visual/shadow/HSBC/mask/scatter/path/building flags.
 */
export function sanitizeFaNexusTileOnSave(tileData) {
  const fa = tileData?.flags?.[FA_NEXUS_ID];
  if (!fa || typeof fa !== "object") return tileData;
  delete fa.placementLevelId;
  return tileData;
}

/**
 * Prepare a Tile's FA Nexus flags for placement on a target scene/level.
 */
export function prepareFaNexusTileOnPlace(tileData, { targetLevelId = null } = {}) {
  const fa = tileData?.flags?.[FA_NEXUS_ID];
  if (!fa || typeof fa !== "object") return tileData;
  if (targetLevelId) {
    fa.placementLevelId = targetLevelId;
  }
  return tileData;
}

/**
 * Extract only the subset of `sourceScene.flags["fa-nexus"].compositionRegistry` whose
 * referenced UUIDs are ALL contained inside the captured prefab (`uuidToLocalMap`).
 */
export function extractFaNexusSceneData(sourceScene, uuidToLocalMap = new Map()) {
  const registry = sourceScene?.flags?.[FA_NEXUS_ID]?.compositionRegistry
    ?? sourceScene?.getFlag?.(FA_NEXUS_ID, "compositionRegistry");
  if (!registry || typeof registry !== "object") return null;

  const relationships = [];
  for (const rel of Array.isArray(registry.relationships) ? registry.relationships : []) {
    if (!rel || typeof rel !== "object") continue;
    const ownerLocal = uuidToLocalMap.get(String(rel.ownerUuid || "").trim());
    const depLocal = uuidToLocalMap.get(String(rel.dependentUuid || "").trim());
    if (!ownerLocal || !depLocal) continue;

    const cloned = deepClone(rel);
    cloned.ownerUuid = `${REF_UUID_PREFIX}${ownerLocal}${REF_SUFFIX}`;
    cloned.dependentUuid = `${REF_UUID_PREFIX}${depLocal}${REF_SUFFIX}`;
    if (typeof cloned.id === "string") {
      cloned.id = cloned.id
        .replaceAll(rel.ownerUuid, cloned.ownerUuid)
        .replaceAll(rel.dependentUuid, cloned.dependentUuid);
    }
    relationships.push(cloned);
  }

  if (!relationships.length) return null;
  return {
    compositionRelationships: relationships
  };
}

/**
 * Merge remapped FA Nexus composition relationships into the target scene's compositionRegistry.
 */
export async function mergeFaNexusCompositionRegistry(targetScene, blueprintModuleData, localToNewUuidMap) {
  const savedRels = blueprintModuleData?.[FA_NEXUS_ID]?.compositionRelationships;
  if (!Array.isArray(savedRels) || !savedRels.length) return;
  if (!targetScene?.update) return;

  const remapped = resolvePlaceholdersDeep(savedRels, {
    targetSceneId: targetScene.id,
    localToNewUuidMap
  });

  const existing = deepClone(targetScene.getFlag?.(FA_NEXUS_ID, "compositionRegistry") || {
    version: 1,
    groups: {},
    relationships: []
  });
  existing.relationships = Array.isArray(existing.relationships) ? existing.relationships : [];
  const existingIds = new Set(existing.relationships.map((r) => r?.id).filter(Boolean));
  for (const rel of remapped) {
    if (rel?.id && existingIds.has(rel.id)) continue;
    existing.relationships.push(rel);
  }

  await targetScene.update(
    { [`flags.${FA_NEXUS_ID}.compositionRegistry`]: existing },
    { ...FA_NEXUS_SAFE_UPDATE_OPTIONS }
  );
}

/**
 * Remove any compositionRegistry relationships referencing deleted instance UUIDs.
 */
export async function pruneFaNexusCompositionRegistry(targetScene, deletedUuids) {
  if (!targetScene?.update || !deletedUuids?.size) return;
  const current = targetScene.getFlag?.(FA_NEXUS_ID, "compositionRegistry");
  if (!current || typeof current !== "object") return;

  const next = deepClone(current);
  let changed = false;

  if (Array.isArray(next.relationships)) {
    const before = next.relationships.length;
    next.relationships = next.relationships.filter((rel) => (
      !deletedUuids.has(String(rel?.ownerUuid || "").trim())
      && !deletedUuids.has(String(rel?.dependentUuid || "").trim())
    ));
    if (next.relationships.length !== before) changed = true;
  }

  if (next.groups && typeof next.groups === "object") {
    for (const [groupId, group] of Object.entries(next.groups)) {
      if (!Array.isArray(group?.directMemberUuids)) continue;
      const filtered = group.directMemberUuids.filter((u) => !deletedUuids.has(String(u || "").trim()));
      if (filtered.length !== group.directMemberUuids.length) {
        changed = true;
        if (filtered.length === 0) delete next.groups[groupId];
        else group.directMemberUuids = filtered;
      }
    }
  }

  if (changed) {
    await targetScene.update(
      { [`flags.${FA_NEXUS_ID}.compositionRegistry`]: next },
      { ...FA_NEXUS_SAFE_DELETE_OPTIONS }
    );
  }
}

export { FA_NEXUS_SAFE_DELETE_OPTIONS, FA_NEXUS_SAFE_UPDATE_OPTIONS };
