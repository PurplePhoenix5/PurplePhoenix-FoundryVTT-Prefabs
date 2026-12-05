import { EXPORT_FORMAT, MODULE_ID, SCHEMA_VERSION } from "../constants.js";
import { deepClone, generatePrefabId, normalizeBlueprint, validateBlueprint } from "../core/schema.js";
import { uploadThumbnailDataUrl } from "../core/thumbnail-capture.js";
import { PrefabRepository } from "./repository.js";

/**
 * Convert a local/remote thumbnail image URL into a portable base64 Data URL for JSON export.
 */
async function fetchImageAsDataUrl(src) {
  if (!src) return "";
  if (src.startsWith("data:")) return src;
  try {
    const response = await fetch(src);
    if (!response.ok) return "";
    const blob = await response.blob();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : "");
      reader.onerror = () => resolve("");
      reader.readAsDataURL(blob);
    });
  } catch (err) {
    console.warn(`${MODULE_ID} | Could not embed thumbnail "${src}":`, err);
    return "";
  }
}

/**
 * Build a versioned JSON export envelope for one or more blueprints.
 */
export async function buildExportEnvelope(blueprints, { embedThumbnails = true } = {}) {
  const prepared = [];
  for (const raw of blueprints) {
    const bp = normalizeBlueprint(raw);
    const entry = deepClone(bp);
    if (embedThumbnails && entry.thumbnail) {
      const dataUrl = await fetchImageAsDataUrl(entry.thumbnail);
      if (dataUrl) entry.embeddedThumbnail = dataUrl;
    }
    prepared.push(entry);
  }

  return {
    format: EXPORT_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    moduleVersion: game?.modules?.get?.(MODULE_ID)?.version || "1.0.0",
    exportedAt: new Date().toISOString(),
    prefabs: prepared
  };
}

/**
 * Trigger a browser download for a JSON export envelope.
 */
export function downloadExportJson(envelope, filename = "pp-prefabs-export.pp-prefab.json") {
  const json = JSON.stringify(envelope, null, 2);
  if (typeof foundry?.utils?.saveDataToFile === "function") {
    foundry.utils.saveDataToFile(json, "application/json", filename);
    return;
  }
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Export one or more Prefab UUIDs directly to a downloadable `.pp-prefab.json` file.
 */
export async function exportPrefabsByUuid(uuids, { embedThumbnails = true, filename = null } = {}) {
  const blueprints = [];
  for (const uuid of uuids) {
    const loaded = await PrefabRepository.getBlueprint(uuid);
    if (loaded?.blueprint) blueprints.push(loaded.blueprint);
  }
  if (!blueprints.length) {
    ui.notifications.warn(game.i18n.localize("PP_PREFABS.Errors.NothingToExport"));
    return null;
  }

  const envelope = await buildExportEnvelope(blueprints, { embedThumbnails });
  const safeSlug = blueprints.length === 1
    ? blueprints[0].name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "prefab"
    : `prefabs-${blueprints.length}`;
  const outName = filename || `${safeSlug}.pp-prefab.json`;
  downloadExportJson(envelope, outName);
  return envelope;
}

/**
 * Parse and validate an imported JSON string into normalized blueprints without writing yet.
 */
export function parseImportJson(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return { valid: false, errors: [`Invalid JSON: ${err.message}`], prefabs: [], warnings: [] };
  }

  const rawList = [];
  if (parsed?.format === EXPORT_FORMAT && Array.isArray(parsed.prefabs)) {
    rawList.push(...parsed.prefabs);
  } else if (parsed && typeof parsed === "object" && parsed.documents) {
    // Allow importing a single raw blueprint JSON object
    rawList.push(parsed);
  } else if (Array.isArray(parsed)) {
    rawList.push(...parsed);
  } else {
    return { valid: false, errors: ["Unrecognized prefab JSON format."], prefabs: [], warnings: [] };
  }

  const errors = [];
  const warnings = [];
  const prefabs = [];

  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    const check = validateBlueprint(item);
    if (!check.valid) {
      errors.push(`Prefab #${i + 1}: ${check.errors.join("; ")}`);
      continue;
    }
    if (check.warnings.length) {
      warnings.push(...check.warnings.map((w) => `Prefab #${i + 1} (${item.name}): ${w}`));
    }
    const normalized = normalizeBlueprint(item);
    if (typeof item.embeddedThumbnail === "string" && item.embeddedThumbnail.startsWith("data:")) {
      normalized._embeddedThumbnail = item.embeddedThumbnail;
    }
    prefabs.push(normalized);
  }

  return {
    valid: errors.length === 0 && prefabs.length > 0,
    errors,
    warnings,
    prefabs
  };
}

/**
 * Persist parsed blueprints into the World Prefab library, restoring embedded thumbnails to disk.
 */
export async function importPrefabsFromJson(jsonText, { overwriteExisting = false } = {}) {
  const parsed = parseImportJson(jsonText);
  if (!parsed.prefabs.length) {
    return { imported: [], skipped: 0, errors: parsed.errors, warnings: parsed.warnings };
  }

  const imported = [];
  const warnings = [...parsed.warnings];
  const existingWorld = game.journal.contents.filter((j) => PrefabRepository.isPrefabJournal(j));
  const existingById = new Map(
    existingWorld.map((j) => [j.getFlag(MODULE_ID, "meta")?.id, j.uuid]).filter(([id]) => Boolean(id))
  );

  for (const bp of parsed.prefabs) {
    const embeddedThumb = bp._embeddedThumbnail;
    delete bp._embeddedThumbnail;

    let existingUuid = null;
    if (existingById.has(bp.id)) {
      if (overwriteExisting) {
        existingUuid = existingById.get(bp.id);
      } else {
        bp.id = generatePrefabId();
      }
    }

    if (embeddedThumb) {
      try {
        const uploadedPath = await uploadThumbnailDataUrl(embeddedThumb, bp.id);
        bp.thumbnail = uploadedPath || embeddedThumb;
      } catch (err) {
        console.warn(`${MODULE_ID} | Could not upload embedded thumbnail on import, keeping inline Data URL:`, err);
        bp.thumbnail = embeddedThumb;
        warnings.push(`Thumbnail upload failed for "${bp.name}".`);
      }
    }

    // Warn about missing World Actors only when no portable compendiumUuid fallback exists
    for (const tok of bp.documents.tokens || []) {
      const actorId = tok.actorMeta?.actorId || tok.data?.actorId;
      if (actorId && !tok.actorMeta?.compendiumUuid && !game.actors?.get?.(actorId)) {
        warnings.push(`"${bp.name}": Token "${tok.actorMeta?.actorName || tok.data?.name || tok.localId}" references missing world Actor (${actorId}).`);
      }
    }

    const saved = await PrefabRepository.saveWorldPrefab(bp, { existingUuid });
    imported.push(saved);
  }

  return { imported, skipped: 0, errors: parsed.errors, warnings };
}
