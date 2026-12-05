import {
  BUILTIN_UUID_PREFIX,
  DEFAULT_CATEGORIES,
  MODULE_ID,
  WORLD_FOLDER_NAME
} from "../constants.js";
import {
  deepClone,
  extractMeta,
  generatePrefabId,
  normalizeBlueprint
} from "../core/schema.js";

/**
 * Build a human-readable HTML summary page for a Prefab JournalEntry so that even if viewed
 * directly in a Compendium or Journal Directory, it looks clean and informative.
 */
function buildSummaryPageHtml(bp) {
  const s = bp.stats;
  const gridCols = Math.max(1, Math.round((bp.bounds.width / (bp.grid.size || 100)) * 10) / 10);
  const gridRows = Math.max(1, Math.round((bp.bounds.height / (bp.grid.size || 100)) * 10) / 10);
  const esc = (v) => String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

  const thumbHtml = bp.thumbnail
    ? `<p><img src="${esc(bp.thumbnail)}" alt="${esc(bp.name)}" style="max-width:320px;border-radius:6px;border:1px solid #444;" /></p>`
    : "";

  const tagsHtml = bp.tags.length
    ? `<p><strong>Tags:</strong> ${bp.tags.map((t) => `<code>${esc(t)}</code>`).join(" ")}</p>`
    : "";

  return [
    thumbHtml,
    bp.description ? `<p>${esc(bp.description)}</p>` : "",
    `<p><strong>Category:</strong> ${esc(bp.category)} &middot; <strong>Size:</strong> ${gridCols} &times; ${gridRows} grid (${bp.grid.size}px)</p>`,
    tagsHtml,
    `<ul>`,
    `<li>Tiles: ${s.tiles}${s.hasOverhead ? " (incl. Overhead/Roof)" : ""}${s.hasFaNexus ? " (FA Nexus)" : ""}</li>`,
    `<li>Walls: ${s.walls}</li>`,
    `<li>Lights: ${s.lights}</li>`,
    `<li>Sounds: ${s.sounds}</li>`,
    `<li>Tokens: ${s.tokens}</li>`,
    `<li>Regions: ${s.regions}${s.hasMatt ? " (MATT)" : ""}</li>`,
    `</ul>`,
    `<p><em>Managed by PurplePhoenix Prefabs (pp-prefabs). Open the Prefabs tab in the left Scene Controls to place or edit this blueprint.</em></p>`
  ].filter(Boolean).join("\n");
}

/**
 * Unified CRUD & Compendium repository for Prefab blueprints.
 * World prefabs are stored as GM-only JournalEntry documents inside a dedicated Folder.
 * Compendium prefabs are auto-discovered across all JournalEntry compendium packs.
 */
export class PrefabRepository {
  static _builtinCache = null;
  static _compendiumCache = null;
  static _hooksInstalled = false;

  static invalidateCompendiumCache() {
    this._compendiumCache = null;
  }

  static _ensureInvalidationHooks() {
    if (this._hooksInstalled || typeof globalThis.Hooks?.on !== "function") return;
    this._hooksInstalled = true;
    for (const hook of ["createJournalEntry", "updateJournalEntry", "deleteJournalEntry"]) {
      Hooks.on(hook, (doc) => {
        if (doc?.pack) this._compendiumCache = null;
      });
    }
  }

  /**
   * Load permanent built-in showcase prefabs shipped with the module (`examples/builtin-prefabs.pp-prefab.json`).
   * Cached in memory for instant Browser rendering in every world without any setup command.
   */
  static async loadBuiltinPrefabs() {
    if (Array.isArray(this._builtinCache)) return this._builtinCache;
    try {
      const url = typeof foundry?.utils?.getRoute === "function"
        ? foundry.utils.getRoute(`modules/${MODULE_ID}/examples/builtin-prefabs.pp-prefab.json`)
        : `modules/${MODULE_ID}/examples/builtin-prefabs.pp-prefab.json`;
      const resp = await fetch(url);
      if (!resp.ok) {
        this._builtinCache = [];
        return this._builtinCache;
      }
      const parsed = await resp.json();
      const rawList = Array.isArray(parsed?.prefabs) ? parsed.prefabs : [];
      this._builtinCache = rawList.map((raw) => {
        const bp = normalizeBlueprint(raw);
        const uuid = `${BUILTIN_UUID_PREFIX}${bp.id}`;
        return {
          key: uuid,
          uuid,
          documentId: bp.id,
          prefabId: bp.id,
          sourceType: "builtin",
          packId: "pp-builtin",
          readonly: true,
          meta: extractMeta(bp),
          blueprint: bp
        };
      });
    } catch (err) {
      console.warn(`${MODULE_ID} | Could not load built-in prefabs:`, err);
      this._builtinCache = [];
    }
    return this._builtinCache;
  }

  /**
   * Find or lazily create the dedicated World Folder for Prefabs.
   */
  static async ensureWorldFolder() {
    let folder = game.folders.find(
      (f) => f.type === "JournalEntry" && f.getFlag(MODULE_ID, "isPrefabFolder") === true
    );
    if (!folder) {
      folder = game.folders.find(
        (f) => f.type === "JournalEntry" && f.name === WORLD_FOLDER_NAME && !f.folder
      );
      if (folder) {
        await folder.setFlag(MODULE_ID, "isPrefabFolder", true);
      }
    }
    if (!folder) {
      folder = await Folder.create({
        name: WORLD_FOLDER_NAME,
        type: "JournalEntry",
        color: "#6b46c1",
        flags: { [MODULE_ID]: { isPrefabFolder: true } }
      });
    }
    return folder;
  }

  /**
   * Get the World Prefab Folder ID if it exists (sync, used by directory hide hook).
   */
  static getWorldFolderId() {
    const folder = game.folders?.find(
      (f) => f.type === "JournalEntry"
        && (f.getFlag(MODULE_ID, "isPrefabFolder") === true || (f.name === WORLD_FOLDER_NAME && !f.folder))
    );
    return folder?.id || null;
  }

  /**
   * Check whether a JournalEntry document is a PurplePhoenix Prefab.
   */
  static isPrefabJournal(doc) {
    return doc?.getFlag?.(MODULE_ID, "isPrefab") === true
      || doc?.flags?.[MODULE_ID]?.isPrefab === true;
  }

  /**
   * Return lightweight list entries from both World and all JournalEntry Compendium packs.
   * Each entry has `{ key, uuid, sourceType: "world"|"compendium", packId, packLabel, readonly, meta }`.
   */
  static async listAll() {
    const entries = [];

    // 1. World Prefabs
    for (const journal of game.journal.contents) {
      if (!this.isPrefabJournal(journal)) continue;
      const meta = journal.getFlag(MODULE_ID, "meta");
      const blueprint = journal.getFlag(MODULE_ID, "blueprint");
      const resolvedMeta = meta || (blueprint ? extractMeta(blueprint) : null);
      if (!resolvedMeta) continue;
      entries.push({
        key: journal.uuid,
        uuid: journal.uuid,
        documentId: journal.id,
        prefabId: resolvedMeta.id || journal.id,
        sourceType: "world",
        packId: null,
        packLabel: game.i18n.localize("PP_PREFABS.Source.World"),
        readonly: false,
        meta: { ...resolvedMeta, name: journal.name || resolvedMeta.name }
      });
    }

    // 1.5. Permanent Built-in Module Prefabs (always visible in Browser, read-only)
    const builtins = await this.loadBuiltinPrefabs();
    const builtinLabel = game.i18n.localize("PP_PREFABS.Source.Builtin");
    for (const item of builtins) {
      entries.push({
        key: item.key,
        uuid: item.uuid,
        documentId: item.documentId,
        prefabId: item.prefabId,
        sourceType: "builtin",
        packId: "pp-builtin",
        packLabel: builtinLabel,
        readonly: true,
        meta: item.meta
      });
    }

    // 2. Compendium Prefabs (cached index scan, invalidated automatically on compendium journal mutations)
    this._ensureInvalidationHooks();
    if (!Array.isArray(this._compendiumCache)) {
      const scanned = [];
      for (const pack of game.packs.contents) {
        if (pack.documentName !== "JournalEntry") continue;
        let index;
        try {
          index = await pack.getIndex({ fields: [`flags.${MODULE_ID}.isPrefab`, `flags.${MODULE_ID}.meta`] });
        } catch (err) {
          console.warn(`${MODULE_ID} | Failed to index compendium ${pack.collection}:`, err);
          continue;
        }

        for (const item of index) {
          const flagData = item.flags?.[MODULE_ID];
          if (!flagData?.isPrefab || !flagData?.meta) continue;
          const uuid = item.uuid || `Compendium.${pack.collection}.JournalEntry.${item._id}`;
          scanned.push({
            key: uuid,
            uuid,
            documentId: item._id,
            prefabId: flagData.meta.id || item._id,
            sourceType: "compendium",
            packId: pack.collection,
            packLabel: pack.metadata?.label || pack.title || pack.collection,
            readonly: Boolean(pack.locked),
            meta: { ...flagData.meta, name: item.name || flagData.meta.name }
          });
        }
      }
      this._compendiumCache = scanned;
    }

    for (const cached of this._compendiumCache) {
      const livePack = cached.packId ? game.packs?.get?.(cached.packId) : null;
      entries.push({
        ...cached,
        readonly: livePack ? Boolean(livePack.locked) : cached.readonly
      });
    }

    return entries;
  }

  /**
   * Load the full normalized Blueprint for a given JournalEntry UUID or prefabId.
   */
  static async getBlueprint(uuidOrId) {
    if (!uuidOrId) return null;

    const keyStr = String(uuidOrId);
    if (keyStr.startsWith(BUILTIN_UUID_PREFIX)) {
      const builtins = await this.loadBuiltinPrefabs();
      const hit = builtins.find((b) => b.uuid === keyStr || b.prefabId === keyStr.slice(BUILTIN_UUID_PREFIX.length));
      if (!hit) return null;
      return {
        blueprint: deepClone(hit.blueprint),
        document: null,
        uuid: hit.uuid,
        sourceType: "builtin",
        packId: "pp-builtin"
      };
    }

    let doc = null;
    if (keyStr.includes(".")) {
      doc = await fromUuid(keyStr);
    } else {
      doc = game.journal.get(keyStr)
        || game.journal.find((j) => this.isPrefabJournal(j) && j.getFlag(MODULE_ID, "meta")?.id === keyStr);
    }

    if (!doc) {
      // Fallback lookup by bare prefabId in built-in module prefabs
      const builtins = await this.loadBuiltinPrefabs();
      const hit = builtins.find((b) => b.prefabId === keyStr);
      if (hit) {
        return {
          blueprint: deepClone(hit.blueprint),
          document: null,
          uuid: hit.uuid,
          sourceType: "builtin",
          packId: "pp-builtin"
        };
      }
      return null;
    }
    const raw = doc.getFlag(MODULE_ID, "blueprint");
    if (!raw) return null;

    const blueprint = normalizeBlueprint({ ...raw, name: doc.name || raw.name });
    return {
      blueprint,
      document: doc,
      uuid: doc.uuid,
      sourceType: doc.pack ? "compendium" : "world",
      packId: doc.pack || null
    };
  }

  /**
   * Create or update a Prefab in the World library.
   * If `existingUuid` points to a World JournalEntry, updates it in-place; otherwise creates a new one.
   */
  static async saveWorldPrefab(rawBlueprint, { existingUuid = null } = {}) {
    const blueprint = normalizeBlueprint(rawBlueprint);
    blueprint.updatedAt = Date.now();
    const meta = extractMeta(blueprint);
    const summaryHtml = buildSummaryPageHtml(blueprint);

    let existing = null;
    if (existingUuid && !String(existingUuid).startsWith("Compendium.")) {
      existing = await fromUuid(existingUuid);
    }
    if (!existing) {
      existing = game.journal.find(
        (j) => this.isPrefabJournal(j) && j.getFlag(MODULE_ID, "meta")?.id === blueprint.id
      );
    }

    if (existing) {
      await existing.update({
        name: blueprint.name,
        [`flags.${MODULE_ID}`]: {
          isPrefab: true,
          schemaVersion: blueprint.schemaVersion,
          meta,
          blueprint
        }
      });
      const firstPage = existing.pages.contents[0];
      if (firstPage) {
        await firstPage.update({
          name: blueprint.name,
          "text.content": summaryHtml
        });
      } else {
        await existing.createEmbeddedDocuments("JournalEntryPage", [{
          name: blueprint.name,
          type: "text",
          text: { content: summaryHtml }
        }]);
      }
      Hooks.callAll("ppPrefabsChanged", { action: "update", uuid: existing.uuid, blueprint });
      return { document: existing, uuid: existing.uuid, blueprint };
    }

    const folder = await this.ensureWorldFolder();
    const created = await JournalEntry.create({
      name: blueprint.name,
      folder: folder.id,
      ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
      pages: [{
        name: blueprint.name,
        type: "text",
        text: { content: summaryHtml }
      }],
      flags: {
        [MODULE_ID]: {
          isPrefab: true,
          schemaVersion: blueprint.schemaVersion,
          meta,
          blueprint
        }
      }
    });

    Hooks.callAll("ppPrefabsChanged", { action: "create", uuid: created.uuid, blueprint });
    return { document: created, uuid: created.uuid, blueprint };
  }

  /**
   * Delete a Prefab JournalEntry (World or unlocked Compendium).
   */
  static async deletePrefab(uuid) {
    if (!uuid || String(uuid).startsWith(BUILTIN_UUID_PREFIX)) return false;
    const doc = await fromUuid(uuid);
    if (!doc || !this.isPrefabJournal(doc)) return false;
    if (doc.pack) {
      const pack = game.packs.get(doc.pack);
      if (pack?.locked) {
        ui.notifications.warn(game.i18n.localize("PP_PREFABS.Errors.CompendiumLocked"));
        return false;
      }
    }
    const wasPack = Boolean(doc.pack);
    await doc.delete();
    if (wasPack) this.invalidateCompendiumCache();
    Hooks.callAll("ppPrefabsChanged", { action: "delete", uuid });
    return true;
  }

  /**
   * Duplicate an existing Prefab into the World library with a new ID and name suffix.
   */
  static async duplicatePrefab(uuid) {
    const loaded = await this.getBlueprint(uuid);
    if (!loaded) return null;
    const copy = deepClone(loaded.blueprint);
    copy.id = generatePrefabId();
    copy.name = `${copy.name} (${game.i18n.localize("PP_PREFABS.Common.CopySuffix")})`;
    copy.createdAt = Date.now();
    copy.updatedAt = copy.createdAt;
    return this.saveWorldPrefab(copy);
  }

  /**
   * List all unlocked JournalEntry Compendium packs that a GM can write Prefabs into.
   */
  static getWritableCompendiumPacks() {
    return game.packs.contents.filter((p) => p.documentName === "JournalEntry" && !p.locked);
  }

  /**
   * Copy a Prefab blueprint into a target unlocked JournalEntry Compendium pack.
   */
  static async copyToCompendium(uuid, packId) {
    const pack = game.packs.get(packId);
    if (!pack || pack.documentName !== "JournalEntry") {
      throw new Error(`Invalid JournalEntry compendium pack: ${packId}`);
    }
    if (pack.locked) {
      throw new Error(game.i18n.localize("PP_PREFABS.Errors.CompendiumLocked"));
    }

    const loaded = await this.getBlueprint(uuid);
    if (!loaded) throw new Error("Prefab not found.");

    const blueprint = normalizeBlueprint(loaded.blueprint);
    const meta = extractMeta(blueprint);
    const summaryHtml = buildSummaryPageHtml(blueprint);

    const created = await JournalEntry.create({
      name: blueprint.name,
      ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
      pages: [{
        name: blueprint.name,
        type: "text",
        text: { content: summaryHtml }
      }],
      flags: {
        [MODULE_ID]: {
          isPrefab: true,
          schemaVersion: blueprint.schemaVersion,
          meta,
          blueprint
        }
      }
    }, { pack: pack.collection });

    this.invalidateCompendiumCache();
    Hooks.callAll("ppPrefabsChanged", { action: "copyToCompendium", uuid: created.uuid, packId });
    return created;
  }

  /**
   * Import a Compendium Prefab into the World library as an editable copy.
   */
  static async importFromCompendium(uuid) {
    const loaded = await this.getBlueprint(uuid);
    if (!loaded) return null;
    const copy = deepClone(loaded.blueprint);
    copy.id = generatePrefabId();
    copy.createdAt = Date.now();
    copy.updatedAt = copy.createdAt;
    return this.saveWorldPrefab(copy);
  }

  /**
   * Return sorted unique categories across defaults + all saved prefabs.
   */
  static collectCategories(entries = []) {
    const set = new Set(DEFAULT_CATEGORIES);
    for (const entry of entries) {
      const cat = String(entry?.meta?.category || "").trim();
      if (cat) set.add(cat);
    }
    return Array.from(set);
  }
}
