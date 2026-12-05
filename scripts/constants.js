export const MODULE_ID = "pp-prefabs";
export const SCHEMA_VERSION = 1;
export const EXPORT_FORMAT = "pp-prefabs";

export const STUDIO_SCENE_NAME = "[PP Prefab Studio]";
export const STUDIO_SCENE_SIZE = 3000;
export const STUDIO_DEFAULT_GRID_SIZE = 100;
export const STUDIO_DEFAULT_ANCHOR = Object.freeze({ x: 1500, y: 1500 });
export const STUDIO_BACKGROUND_COLOR = "#1b2230";

export const WORLD_FOLDER_NAME = "PurplePhoenix Prefabs";
export const DEFAULT_LEVEL_LOCAL_ID = "L0";

/**
 * Supported embedded placeable types in Phase 1, in creation dependency order.
 * Regions are created last so attached tokens and MATT triggerTile target tiles already exist.
 */
export const PLACEABLE_COLLECTIONS = Object.freeze([
  { key: "tiles", documentName: "Tile", layerName: "tiles", prefix: "tile" },
  { key: "walls", documentName: "Wall", layerName: "walls", prefix: "wall" },
  { key: "lights", documentName: "AmbientLight", layerName: "lighting", prefix: "light" },
  { key: "sounds", documentName: "AmbientSound", layerName: "sounds", prefix: "sound" },
  { key: "tokens", documentName: "Token", layerName: "tokens", prefix: "token" },
  { key: "regions", documentName: "Region", layerName: "regions", prefix: "region" }
]);

export const COLLECTION_BY_DOC_NAME = Object.freeze(
  Object.fromEntries(PLACEABLE_COLLECTIONS.map((entry) => [entry.documentName, entry]))
);

export const COLLECTION_BY_KEY = Object.freeze(
  Object.fromEntries(PLACEABLE_COLLECTIONS.map((entry) => [entry.key, entry]))
);

export const DEFAULT_CATEGORIES = Object.freeze([
  "Lichter & Props",
  "Lager & Zelte",
  "Gebäude",
  "Fallen & MATT",
  "Sonstiges"
]);

export const CATEGORY_I18N_KEYS = Object.freeze({
  "Lichter & Props": "PP_PREFABS.Categories.LightsProps",
  "Lager & Zelte": "PP_PREFABS.Categories.CampsTents",
  "Gebäude": "PP_PREFABS.Categories.Buildings",
  "Fallen & MATT": "PP_PREFABS.Categories.TrapsMatt",
  "Sonstiges": "PP_PREFABS.Categories.Misc"
});

export function localizeCategory(category) {
  const raw = String(category || "").trim();
  const key = CATEGORY_I18N_KEYS[raw];
  if (key && typeof globalThis.game?.i18n?.localize === "function") {
    return globalThis.game.i18n.localize(key);
  }
  return raw;
}

/**
 * Flags passed to Foundry document delete/update calls to ensure FA Nexus does not
 * delete shared generated mask PNGs or refuse programmatic transforms/deletes on generated walls.
 */
export const FA_NEXUS_SAFE_DELETE_OPTIONS = Object.freeze({
  faNexusSkipGeneratedCleanup: true,
  faNexusPreserveLinkedTileCleanup: true,
  faNexusSceneGroupDelete: true
});

export const FA_NEXUS_SAFE_UPDATE_OPTIONS = Object.freeze({
  faNexusSceneGroupCommand: true
});

export const REF_UUID_PREFIX = "{{pp-ref:";
export const REF_ID_PREFIX = "{{pp-id:";
export const REF_TAG_PREFIX = "{{pp-tag:";
export const REF_SUFFIX = "}}";
export const BUILTIN_UUID_PREFIX = "pp-builtin.";
