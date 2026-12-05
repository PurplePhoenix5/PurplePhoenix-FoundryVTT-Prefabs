import {
  PLACEABLE_COLLECTIONS,
  REF_ID_PREFIX,
  REF_SUFFIX,
  REF_TAG_PREFIX,
  REF_UUID_PREFIX
} from "../constants.js";
import { deepClone } from "./schema.js";
import { transformPoint, transformWorldPoint } from "./transform.js";

const DOC_TYPES_PATTERN = "Tile|Wall|AmbientLight|AmbientSound|Token|Region|Drawing|Note";
const SCENE_UUID_REGEX = new RegExp(
  `Scene\\.([A-Za-z0-9]{16})\\.(${DOC_TYPES_PATTERN})\\.([A-Za-z0-9]{16})(?:\\.RegionBehavior\\.([A-Za-z0-9]{16}))?`,
  "g"
);

const PLACEHOLDER_UUID_REGEX = /\{\{pp-ref:([A-Za-z0-9_.-]+)\}\}/g;
const PLACEHOLDER_ID_REGEX = /\{\{pp-id:([A-Za-z0-9_.-]+)\}\}/g;
const PLACEHOLDER_TAG_REGEX = /\{\{pp-tag:([^}]+)\}\}/g;
const INSTANCE_TAG_SUFFIX_REGEX = /-pp[a-z0-9]{6}$/i;

const MATT_RESERVED_ENTITY_IDS = new Set([
  "tile", "token", "scene", "players", "players:active", "users", "users:active",
  "within", "controlled", "previous", "current", "origin", "unknown"
]);

function makeUuidPlaceholder(localRef) {
  return `${REF_UUID_PREFIX}${localRef}${REF_SUFFIX}`;
}

function makeIdPlaceholder(localRef) {
  return `${REF_ID_PREFIX}${localRef}${REF_SUFFIX}`;
}

function makeTagPlaceholder(baseTag) {
  return `${REF_TAG_PREFIX}${baseTag}${REF_SUFFIX}`;
}

/**
 * Strip any previous per-instance `-pp<6-alnum>` suffix from a Tagger tag
 * (and unwrap an existing `{{pp-tag:...}}` wrapper) to recover its clean base tag.
 */
export function stripInstanceTagSuffix(tag) {
  let clean = String(tag || "").trim();
  if (clean.startsWith(REF_TAG_PREFIX) && clean.endsWith(REF_SUFFIX)) {
    clean = clean.slice(REF_TAG_PREFIX.length, -REF_SUFFIX.length).trim();
  }
  return clean.replace(INSTANCE_TAG_SUFFIX_REGEX, "");
}

function parseTaggerRefExpression(rawId) {
  if (typeof rawId !== "string") return null;
  const trimmed = rawId.trim();
  if (!trimmed.startsWith("tagger:")) return null;
  const body = trimmed.slice(7);
  return body.split(",").map((part) => part.trim()).filter(Boolean);
}

function rewriteTaggerRefExpression(rawId, internalTags, { report, context }) {
  const tags = parseTaggerRefExpression(rawId);
  if (!tags) return rawId;
  let changed = false;
  const mapped = tags.map((rawTag) => {
    const base = stripInstanceTagSuffix(rawTag);
    if (base && internalTags.has(base)) {
      changed = true;
      report.internalLinks.push({ from: context, target: `tag:${base}`, docType: "Tagger" });
      return makeTagPlaceholder(base);
    }
    return rawTag;
  });
  return changed ? `tagger:${mapped.join(",")}` : rawId;
}

/**
 * Collect all Tagger tags defined on documents inside the selection AND referenced
 * by MATT `tagger:...` expressions inside the same selection -> intersection is scoped per instance.
 */
function collectInternalTaggerTags(outDocs) {
  const definedTags = new Set();
  const referencedTags = new Set();
  const explicitPlaceholderTags = new Set();

  const inspectTagExpr = (rawId) => {
    const tags = parseTaggerRefExpression(rawId);
    if (!tags) return;
    for (const raw of tags) {
      if (raw.startsWith(REF_TAG_PREFIX) && raw.endsWith(REF_SUFFIX)) {
        explicitPlaceholderTags.add(stripInstanceTagSuffix(raw));
      }
      const base = stripInstanceTagSuffix(raw);
      if (base) referencedTags.add(base);
    }
  };

  for (const { key } of PLACEABLE_COLLECTIONS) {
    for (const entry of outDocs[key] || []) {
      const rawTags = entry.data?.flags?.tagger?.tags;
      const tagList = Array.isArray(rawTags)
        ? rawTags
        : (typeof rawTags === "string" ? rawTags.split(",") : []);
      for (const t of tagList) {
        const trimmed = String(t || "").trim();
        if (!trimmed) continue;
        if (trimmed.startsWith(REF_TAG_PREFIX) && trimmed.endsWith(REF_SUFFIX)) {
          explicitPlaceholderTags.add(stripInstanceTagSuffix(trimmed));
        }
        const base = stripInstanceTagSuffix(trimmed);
        if (base) definedTags.add(base);
      }

      // Inspect MATT Tile actions & Wall door triggers for `tagger:` references
      const inspectEntityOrLoc = (val) => {
        if (!val) return;
        if (typeof val === "string") {
          const parsed = parseJsonObjectString(val);
          if (parsed && typeof parsed.id === "string") inspectTagExpr(parsed.id);
          else inspectTagExpr(val);
        } else if (isPlainObject(val) && typeof val.id === "string") {
          inspectTagExpr(val.id);
        }
      };

      if (key === "tiles" && isPlainObject(entry.data?.flags?.["monks-active-tiles"])) {
        const actions = entry.data.flags["monks-active-tiles"].actions;
        if (Array.isArray(actions)) {
          for (const act of actions) {
            const d = act?.data;
            if (!isPlainObject(d)) continue;
            inspectEntityOrLoc(d.entity);
            const locs = Array.isArray(d.location) ? d.location : (d.location ? [d.location] : []);
            for (const loc of locs) inspectEntityOrLoc(loc);
          }
        }
      }
      if (key === "walls" && isPlainObject(entry.data?.flags?.["monks-active-tiles"])) {
        inspectEntityOrLoc(entry.data.flags["monks-active-tiles"].entity);
      }
    }
  }

  const internalTags = new Set(explicitPlaceholderTags);
  for (const tag of definedTags) {
    if (referencedTags.has(tag)) internalTags.add(tag);
  }
  return internalTags;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseJsonObjectString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Rewrite any Scene.<sourceSceneId>.<Type>.<id>(.RegionBehavior.<rbId>)? tokens inside a string.
 * Records internal vs external scene references into report.
 */
function rewriteUuidStringOnSave(str, { sourceSceneId, uuidToLocalMap, report, context }) {
  if (typeof str !== "string" || !str.includes("Scene.")) return str;

  SCENE_UUID_REGEX.lastIndex = 0;
  return str.replace(SCENE_UUID_REGEX, (fullMatch, sceneId, docType, docId, behaviorId) => {
    const key = behaviorId
      ? `Scene.${sceneId}.${docType}.${docId}.RegionBehavior.${behaviorId}`
      : `Scene.${sceneId}.${docType}.${docId}`;

    if (uuidToLocalMap.has(key)) {
      const localRef = uuidToLocalMap.get(key);
      report.internalLinks.push({ from: context, target: localRef, docType });
      return makeUuidPlaceholder(localRef);
    }

    if (sourceSceneId && sceneId === sourceSceneId) {
      const dedupeKey = `${context}::${fullMatch}`;
      if (!report._seenExternal.has(dedupeKey)) {
        report._seenExternal.add(dedupeKey);
        report.externalSceneLinks.push({ from: context, uuid: fullMatch, docType });
      }
    }
    return fullMatch;
  });
}

/**
 * Rewrite MATT shorthand tile references ("Tile.<id>" or bare 16-char tile ID) when inside
 * known MATT entity / location fields.
 */
function rewriteMattShorthandOnSave(rawId, {
  sourceSceneId,
  tileIdToLocalMap,
  uuidToLocalMap,
  internalTags = new Set(),
  report,
  context
}) {
  if (typeof rawId !== "string" || !rawId.trim()) return rawId;

  // Handle Tagger expressions before splitting on commas (`tagger:tagA,tagB`)
  if (rawId.trim().startsWith("tagger:")) {
    return rewriteTaggerRefExpression(rawId, internalTags, { report, context });
  }

  // MATT supports comma-separated UUID lists and optional #suffix (e.g. UUID#property)
  const parts = rawId.split(",");
  let changed = false;
  const mapped = parts.map((segment) => {
    const trimmed = segment.trim();
    if (!trimmed || MATT_RESERVED_ENTITY_IDS.has(trimmed) || trimmed.startsWith("tagger")) {
      return segment;
    }

    const hashIdx = trimmed.indexOf("#");
    const core = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const suffix = hashIdx >= 0 ? trimmed.slice(hashIdx) : "";

    // Full Scene UUID
    if (core.startsWith("Scene.")) {
      const replaced = rewriteUuidStringOnSave(core, { sourceSceneId, uuidToLocalMap, report, context });
      if (replaced !== core) {
        changed = true;
        return replaced + suffix;
      }
      return segment;
    }

    // MATT shorthand "Tile.<16-char-id>"
    if (core.startsWith("Tile.") && core.length === 21) {
      const tileId = core.slice(5);
      if (tileIdToLocalMap.has(tileId)) {
        const localRef = tileIdToLocalMap.get(tileId);
        report.internalLinks.push({ from: context, target: localRef, docType: "Tile" });
        changed = true;
        return makeUuidPlaceholder(localRef) + suffix;
      }
    }

    // MATT raw 16-char Tile ID shorthand
    if (/^[A-Za-z0-9]{16}$/.test(core) && tileIdToLocalMap.has(core)) {
      const localRef = tileIdToLocalMap.get(core);
      report.internalLinks.push({ from: context, target: localRef, docType: "Tile" });
      changed = true;
      return makeUuidPlaceholder(localRef) + suffix;
    }

    return segment;
  });

  return changed ? mapped.join(",") : rawId;
}

/**
 * Convert a MATT location object (or array of locations) on save:
 * - UUID location -> placeholder
 * - Coordinate location `{ x, y, sceneId }` on sourceSceneId -> relative `{ __ppRelCoord: true, dx, dy }`
 */
function rewriteMattLocationOnSave(loc, ctx) {
  if (Array.isArray(loc)) {
    return loc.map((item) => rewriteMattLocationOnSave(item, ctx));
  }
  if (!isPlainObject(loc)) return loc;

  const out = { ...loc };
  if (typeof out.id === "string" && out.id.trim()) {
    out.id = rewriteMattShorthandOnSave(out.id, ctx);
    if (typeof out.uuid === "string" && out.uuid.trim()) {
      out.uuid = rewriteMattShorthandOnSave(out.uuid, ctx);
    }
    return out;
  }

  // Coordinate-only location inside the source scene
  const hasNumericCoords = Number.isFinite(Number(out.x)) && Number.isFinite(Number(out.y));
  const sameScene = !out.sceneId || (ctx.sourceSceneId && out.sceneId === ctx.sourceSceneId);
  if (hasNumericCoords && sameScene && ctx.anchor) {
    out.__ppRelCoord = true;
    out.dx = Number(out.x) - ctx.anchor.x;
    out.dy = Number(out.y) - ctx.anchor.y;
    delete out.x;
    delete out.y;
    delete out.sceneId;
    ctx.report.mattRelativeLocations += 1;
  }
  return out;
}

/**
 * Recursively scan any plain object/array and rewrite full Scene UUIDs into placeholders.
 */
function deepRewriteUuidsOnSave(value, ctx) {
  if (typeof value === "string") {
    return rewriteUuidStringOnSave(value, ctx);
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepRewriteUuidsOnSave(item, ctx));
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = deepRewriteUuidsOnSave(v, ctx);
    }
    return out;
  }
  return value;
}

/**
 * Extract all internal cross-document references from captured documents and convert them to
 * portable relative placeholders (`{{pp-ref:...}}`, `{{pp-id:...}}`, `{ __ppRelCoord: true }`).
 *
 * @param {object} documents           Typed document entry lists `{ tiles, walls, lights, sounds, tokens, regions }`
 * @param {object} options
 * @param {string} options.sourceSceneId
 * @param {{x:number,y:number}} options.anchor
 * @param {Map<string,string>} options.uuidToLocalMap   Maps full source UUID -> localId (or regionLocalId.rbLocalId)
 * @param {Map<string,string>} options.idToLocalByType  Maps `${docType}:${origId}` -> localId
 */
export function extractInternalReferences(documents, {
  sourceSceneId = "",
  anchor = { x: 0, y: 0 },
  uuidToLocalMap = new Map(),
  idToLocalByType = new Map()
} = {}) {
  const report = {
    internalLinks: [],
    externalSceneLinks: [],
    mattRelativeLocations: 0,
    _seenExternal: new Set()
  };

  const tileIdToLocalMap = new Map();
  const wallIdToLocalMap = new Map();
  const tokenIdToLocalMap = new Map();
  for (const [typedKey, localId] of idToLocalByType.entries()) {
    if (typedKey.startsWith("Tile:")) tileIdToLocalMap.set(typedKey.slice(5), localId);
    else if (typedKey.startsWith("Wall:")) wallIdToLocalMap.set(typedKey.slice(5), localId);
    else if (typedKey.startsWith("Token:")) tokenIdToLocalMap.set(typedKey.slice(6), localId);
  }

  const outDocs = deepClone(documents);
  const internalTags = collectInternalTaggerTags(outDocs);

  for (const { key, documentName } of PLACEABLE_COLLECTIONS) {
    for (const entry of outDocs[key] || []) {
      const ctx = {
        sourceSceneId,
        anchor,
        uuidToLocalMap,
        tileIdToLocalMap,
        internalTags,
        report,
        context: `${documentName}:${entry.localId}`
      };

      // 0. Tagger tags on any embedded document (`flags.tagger.tags`)
      if (entry.data?.flags?.tagger && entry.data.flags.tagger.tags !== undefined) {
        const rawTags = entry.data.flags.tagger.tags;
        const tagList = Array.isArray(rawTags)
          ? rawTags
          : (typeof rawTags === "string" ? rawTags.split(",").map((s) => s.trim()).filter(Boolean) : []);
        entry.data.flags.tagger.tags = tagList.map((rawTag) => {
          const base = stripInstanceTagSuffix(rawTag);
          if (base && internalTags.has(base)) {
            return makeTagPlaceholder(base);
          }
          return base || String(rawTag);
        });
      }

      // 1. MATT Tile actions (handle shorthands + coordinate locations + JSON-encoded strings before generic pass)
      if (key === "tiles" && isPlainObject(entry.data?.flags?.["monks-active-tiles"])) {
        const matt = entry.data.flags["monks-active-tiles"];
        if (Array.isArray(matt.actions)) {
          matt.actions = matt.actions.map((action) => {
            if (!isPlainObject(action) || !isPlainObject(action.data)) return action;
            const nextData = { ...action.data };

            // entity field (plain string, JSON-encoded object string, or plain object)
            if (typeof nextData.entity === "string") {
              const parsedEnt = parseJsonObjectString(nextData.entity);
              if (parsedEnt && typeof parsedEnt.id === "string") {
                const nextId = rewriteMattShorthandOnSave(parsedEnt.id, ctx);
                if (nextId !== parsedEnt.id) {
                  nextData.entity = JSON.stringify({ ...parsedEnt, id: nextId });
                }
              } else {
                nextData.entity = rewriteMattShorthandOnSave(nextData.entity, ctx);
              }
            } else if (isPlainObject(nextData.entity) && typeof nextData.entity.id === "string") {
              nextData.entity = {
                ...nextData.entity,
                id: rewriteMattShorthandOnSave(nextData.entity.id, ctx)
              };
            }

            // location field
            if (nextData.location !== undefined) {
              const parsedLoc = typeof nextData.location === "string"
                ? parseJsonObjectString(nextData.location)
                : null;
              if (parsedLoc) {
                const rewrittenLoc = rewriteMattLocationOnSave(parsedLoc, ctx);
                nextData.location = rewrittenLoc?.__ppRelCoord ? rewrittenLoc : JSON.stringify(rewrittenLoc);
              } else {
                nextData.location = rewriteMattLocationOnSave(nextData.location, ctx);
              }
            }

            return { ...action, data: nextData };
          });
        }
      }

      // 2. MATT Wall door triggers (`Wall.flags["monks-active-tiles"].entity`, object or JSON-string)
      if (key === "walls" && isPlainObject(entry.data?.flags?.["monks-active-tiles"])) {
        const wallMatt = entry.data.flags["monks-active-tiles"];
        if (typeof wallMatt.entity === "string") {
          const parsedWallEnt = parseJsonObjectString(wallMatt.entity);
          if (parsedWallEnt && typeof parsedWallEnt.id === "string") {
            const nextId = rewriteMattShorthandOnSave(parsedWallEnt.id, ctx);
            if (nextId !== parsedWallEnt.id) {
              wallMatt.entity = JSON.stringify({ ...parsedWallEnt, id: nextId });
            }
          } else {
            wallMatt.entity = rewriteMattShorthandOnSave(wallMatt.entity, ctx);
          }
        } else if (isPlainObject(wallMatt.entity) && typeof wallMatt.entity.id === "string") {
          wallMatt.entity = {
            ...wallMatt.entity,
            id: rewriteMattShorthandOnSave(wallMatt.entity.id, ctx)
          };
        }
      }

      // 3. FA Nexus Path v2 generated Wall IDs on Tiles
      if (key === "tiles" && isPlainObject(entry.data?.flags?.["fa-nexus"])) {
        const fa = entry.data.flags["fa-nexus"];
        const rewriteWallIds = (record) => {
          if (Array.isArray(record?.foundryWalls?.wallIds)) {
            record.foundryWalls.wallIds = record.foundryWalls.wallIds.map((wid) => {
              if (wallIdToLocalMap.has(wid)) {
                const localRef = wallIdToLocalMap.get(wid);
                report.internalLinks.push({ from: ctx.context, target: localRef, docType: "Wall" });
                return makeIdPlaceholder(localRef);
              }
              return wid;
            });
          }
        };
        if (isPlainObject(fa.pathV2)) rewriteWallIds(fa.pathV2);
        if (Array.isArray(fa.pathsV2?.paths)) {
          for (const p of fa.pathsV2.paths) rewriteWallIds(p);
        }
      }

      // 4. Native v14 Region attachment.token (bare Token ID)
      if (key === "regions" && typeof entry.data?.attachment?.token === "string") {
        const tokId = entry.data.attachment.token;
        if (tokenIdToLocalMap.has(tokId)) {
          const localRef = tokenIdToLocalMap.get(tokId);
          entry.data.attachment.token = makeIdPlaceholder(localRef);
          report.internalLinks.push({ from: ctx.context, target: localRef, docType: "Token" });
        } else {
          // Detach external token reference rather than leaving a dangling ID in another scene
          report.externalSceneLinks.push({
            from: ctx.context,
            uuid: sourceSceneId ? `Scene.${sourceSceneId}.Token.${tokId}` : `Token.${tokId}`,
            docType: "Token"
          });
          entry.data.attachment.token = null;
        }
      }

      // 5. Generic deep scan for all remaining full Scene UUIDs (MATT triggerTile, teleportToken, toggleBehavior, etc.)
      if (entry.data.flags) {
        entry.data.flags = deepRewriteUuidsOnSave(entry.data.flags, ctx);
      }
      if (key === "regions" && Array.isArray(entry.data.behaviors)) {
        entry.data.behaviors = deepRewriteUuidsOnSave(entry.data.behaviors, ctx);
      }
    }
  }

  delete report._seenExternal;
  return { documents: outDocs, report };
}

/**
 * Recursively resolve `{{pp-ref:...}}`, `{{pp-id:...}}`, `{{pp-tag:...}}`, and
 * `{ __ppRelCoord: true, dx, dy }` inside any value during placement onto a target scene.
 */
export function resolvePlaceholdersDeep(value, {
  targetSceneId = "",
  localToNewIdMap = new Map(),
  localToNewUuidMap = new Map(),
  instanceTagSuffix = "",
  transformOpts = null
} = {}) {
  if (typeof value === "string") {
    let result = value;
    if (result.includes(REF_UUID_PREFIX)) {
      PLACEHOLDER_UUID_REGEX.lastIndex = 0;
      result = result.replace(PLACEHOLDER_UUID_REGEX, (full, localRef) => (
        localToNewUuidMap.get(localRef) ?? full
      ));
    }
    if (result.includes(REF_ID_PREFIX)) {
      PLACEHOLDER_ID_REGEX.lastIndex = 0;
      result = result.replace(PLACEHOLDER_ID_REGEX, (full, localRef) => (
        localToNewIdMap.get(localRef) ?? full
      ));
    }
    if (result.includes(REF_TAG_PREFIX)) {
      PLACEHOLDER_TAG_REGEX.lastIndex = 0;
      result = result.replace(PLACEHOLDER_TAG_REGEX, (_full, baseTag) => (
        `${String(baseTag).trim()}${instanceTagSuffix || ""}`
      ));
    }
    return result;
  }

  if (Array.isArray(value)) {
    return value.map((item) => resolvePlaceholdersDeep(item, {
      targetSceneId,
      localToNewIdMap,
      localToNewUuidMap,
      instanceTagSuffix,
      transformOpts
    }));
  }

  if (isPlainObject(value)) {
    // MATT relative coordinate location object
    if (value.__ppRelCoord === true && Number.isFinite(Number(value.dx)) && Number.isFinite(Number(value.dy))) {
      const rest = { ...value };
      delete rest.__ppRelCoord;
      delete rest.dx;
      delete rest.dy;
      const p = transformPoint(value.dx, value.dy, transformOpts || {});
      return {
        ...resolvePlaceholdersDeep(rest, {
          targetSceneId,
          localToNewIdMap,
          localToNewUuidMap,
          instanceTagSuffix,
          transformOpts
        }),
        x: Math.round(p.x),
        y: Math.round(p.y),
        ...(targetSceneId ? { sceneId: targetSceneId } : {})
      };
    }

    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = resolvePlaceholdersDeep(v, {
        targetSceneId,
        localToNewIdMap,
        localToNewUuidMap,
        instanceTagSuffix,
        transformOpts
      });
    }

    // Keep MATT fallback entity display names tidy when pointing to a remapped single UUID
    if (
      typeof out.id === "string"
      && typeof out.name === "string"
      && /^Scene\.[A-Za-z0-9]{16}\.(Tile|Wall|AmbientLight|AmbientSound|Token|Region)\.[A-Za-z0-9]{16}$/.test(out.id)
      && /^(Tile|Wall|AmbientLight|AmbientSound|Token|Region): [A-Za-z0-9]{16}$/.test(out.name)
    ) {
      const parts = out.id.split(".");
      out.name = `${parts[2]}: ${parts[3]}`;
    }

    return out;
  }

  return value;
}

/**
 * Transform any raw world-coordinate MATT `location: { x, y }` entries inside a Tile's
 * `flags["monks-active-tiles"].actions` when an already-placed Prefab instance is moved,
 * rotated, or mirrored on a scene.
 */
export function transformMattActionsCoordinates(actions, { sceneId = "", transformOpts = {} } = {}) {
  if (!Array.isArray(actions) || actions.length === 0) {
    return { actions, changed: false };
  }

  let changed = false;

  const transformLoc = (loc) => {
    if (Array.isArray(loc)) return loc.map(transformLoc);
    if (!isPlainObject(loc)) return loc;
    if (typeof loc.id === "string" && loc.id.trim()) return loc;
    const hasCoords = Number.isFinite(Number(loc.x)) && Number.isFinite(Number(loc.y));
    const sameScene = !loc.sceneId || !sceneId || loc.sceneId === sceneId;
    if (!hasCoords || !sameScene) return loc;

    const nextPt = transformWorldPoint(Number(loc.x), Number(loc.y), transformOpts);
    changed = true;
    return {
      ...loc,
      x: Math.round(nextPt.x),
      y: Math.round(nextPt.y)
    };
  };

  const nextActions = actions.map((action) => {
    if (!isPlainObject(action) || !isPlainObject(action.data) || action.data.location === undefined) {
      return action;
    }
    const nextLoc = transformLoc(action.data.location);
    if (nextLoc === action.data.location) return action;
    return {
      ...action,
      data: {
        ...action.data,
        location: nextLoc
      }
    };
  });

  return { actions: changed ? nextActions : actions, changed };
}

/**
 * Resolve all placeholders across a full set of prepared placement documents.
 */
export function applyInternalReferences(preparedDataByType, ctx) {
  const out = {};
  for (const [key, list] of Object.entries(preparedDataByType)) {
    out[key] = list.map((docData) => resolvePlaceholdersDeep(docData, ctx));
  }
  return out;
}
