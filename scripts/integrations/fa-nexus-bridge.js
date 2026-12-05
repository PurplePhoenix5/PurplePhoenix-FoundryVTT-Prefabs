import { MODULE_ID } from "../constants.js";

const FA_NEXUS_ID = "fa-nexus";
const VIDEO_EXT_RE = /\.(webm|mp4|m4v|mov)(\?.*)?$/i;

/**
 * Pure helper: return true if a filename or URL points to a supported video/animation format.
 */
export function isVideoPath(value) {
  return VIDEO_EXT_RE.test(String(value || "").trim());
}

/**
 * Pure helper: sanitize a thumbnail URL so video URLs (.webm/.mp4) are never passed into an <img>.
 * Returns "" when no static image thumbnail is available (signaling the UI to use <video>).
 */
export function resolveStaticThumbnailUrl({ source = "local", isVideo = false, rawThumbUrl = "", path = "" } = {}) {
  const thumb = String(rawThumbUrl || "").trim();
  if (thumb && !isVideoPath(thumb)) return thumb;
  if (source !== "cloud" && !isVideo) {
    const fallback = String(path || "").trim();
    if (fallback && !isVideoPath(fallback)) return fallback;
  }
  return "";
}

/**
 * Pure helper: normalize a folder path into clean forward-slash segments without leading/trailing slashes.
 */
export function normalizeFolderPath(raw) {
  return String(raw || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

/**
 * Pure helper: build a sorted flat list of hierarchical folder rows with item counts
 * (collapsible/indentable sidebar tree for the FA catalog tabs).
 *
 * @param {Array<{ folder?: string, folderLower?: string }>} items
 * @param {{ expandedPaths?: Set<string> }} [opts]
 * @returns {Array<{ path: string, pathLower: string, name: string, depth: number, count: number, hasChildren: boolean, expanded: boolean }>}
 */
export function buildFolderTree(items = [], { expandedPaths = new Set() } = {}) {
  const root = { children: new Map(), count: 0 };

  for (const item of items) {
    const clean = normalizeFolderPath(item?.folder || "");
    root.count += 1;
    if (!clean) continue;
    const parts = clean.split("/").filter(Boolean);
    let node = root;
    let accumPath = "";
    for (const seg of parts) {
      accumPath = accumPath ? `${accumPath}/${seg}` : seg;
      const lowerKey = seg.toLowerCase();
      let child = node.children.get(lowerKey);
      if (!child) {
        child = {
          name: seg,
          path: accumPath,
          pathLower: accumPath.toLowerCase(),
          count: 0,
          children: new Map()
        };
        node.children.set(lowerKey, child);
      }
      child.count += 1;
      node = child;
    }
  }

  const rows = [];
  const walk = (node, depth) => {
    const sorted = Array.from(node.children.values()).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
    );
    for (const child of sorted) {
      const hasChildren = child.children.size > 0;
      const expanded = hasChildren && expandedPaths.has(child.pathLower);
      rows.push({
        path: child.path,
        pathLower: child.pathLower,
        name: child.name,
        depth,
        count: child.count,
        hasChildren,
        expanded
      });
      if (expanded) {
        walk(child, depth + 1);
      }
    }
  };

  walk(root, 0);
  return rows;
}

/**
 * Pure helper: filter FA catalog items by search tokens (AND-matched), folder prefix,
 * favorites set, and locked-premium visibility.
 */
export function filterCatalogItems(items = [], {
  query = "",
  folderLower = "",
  favoritesOnly = false,
  favoriteKeys = new Set(),
  showLockedPremium = false,
  mainColorOnly = false
} = {}) {
  const tokens = String(query || "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const folderPrefix = normalizeFolderPath(folderLower).toLowerCase();

  const out = [];
  for (const item of items) {
    if (!item) continue;
    if (!showLockedPremium && item.locked) continue;
    if (favoritesOnly && !favoriteKeys.has(item.key)) continue;
    if (mainColorOnly && item.hasColorVariants && !item.isMainColor) continue;
    if (folderPrefix) {
      const fl = item.folderLower || "";
      if (fl !== folderPrefix && !fl.startsWith(`${folderPrefix}/`)) continue;
    }
    if (tokens.length > 0) {
      const hay = item.searchText || "";
      let matched = true;
      for (const tok of tokens) {
        if (!hay.includes(tok)) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
    }
    out.push(item);
  }
  return out;
}

/**
 * Format grid dimensions cleanly (e.g. "2×2", "1.5×1").
 */
export function formatGridBadge(gridW, gridH) {
  const fmt = (n) => {
    const val = Math.round((Number(n) || 1) * 10) / 10;
    return Number.isInteger(val) ? String(val) : val.toFixed(1);
  };
  return `${fmt(gridW)}×${fmt(gridH)}`;
}

/**
 * Resolve a module-relative URL inside `fa-nexus/scripts/...` preserving any Foundry route prefix.
 */
function resolveFaNexusScriptUrl(relativePath) {
  return new URL(`../../../${FA_NEXUS_ID}/scripts/${relativePath}`, import.meta.url).href;
}

/**
 * Dynamic runtime bridge into Forgotten Adventures Nexus (fa-nexus v0.6.x).
 * Reuses FA Nexus's own content indexing, cloud download cache, folder config dialogs,
 * AssetPlacementManager (including its full Tool Options window: Drop Shadows, HSBC, Elevation,
 * Scale, Rotation, Flip, Sticky, Scatter), and TokenPlacementManager — while gracefully degrading
 * to a no-op if `fa-nexus` is not installed or inactive.
 */
export class FaNexusBridge {
  constructor() {
    this._mods = null;
    this._initPromise = null;
    this._hostApp = null;
    this._contentService = null;
    this._downloadManager = null;
    this._assetsData = null;
    this._tokenData = null;
    this._assetPlacement = null;
    this._tokenPlacement = null;
    this._catalogs = {
      assets: { items: [], loaded: false, loading: false, promise: null, error: null },
      tokens: { items: [], loaded: false, loading: false, promise: null, error: null }
    };
    this._activePlacement = null; // { kind: "asset" | "token-tile" | "token", name: string }
    this._settingsHookInstalled = false;
  }

  static isActive() {
    return Boolean(globalThis.game?.modules?.get?.(FA_NEXUS_ID)?.active);
  }

  isActive() {
    return FaNexusBridge.isActive();
  }

  isAuthenticated() {
    if (!this.isActive()) return false;
    try {
      const auth = game.settings.get(FA_NEXUS_ID, "patreon_auth_data");
      return Boolean(auth && auth.authenticated && auth.state);
    } catch {
      return false;
    }
  }

  _getAuthState() {
    if (!this.isActive()) return undefined;
    try {
      const auth = game.settings.get(FA_NEXUS_ID, "patreon_auth_data");
      return auth && auth.authenticated && auth.state ? auth.state : undefined;
    } catch {
      return undefined;
    }
  }

  getActivePlacement() {
    return this._activePlacement;
  }

  isPlacementActive() {
    return Boolean(
      this._assetPlacement?.isPlacementActive
      || this._tokenPlacement?.isPlacementActive
    );
  }

  setHostElement(element) {
    if (this._hostApp) {
      this._hostApp.element = element || null;
    }
  }

  /**
   * Lazily import FA Nexus ES modules and spin up shared services on first use.
   */
  async ensureReady() {
    if (!this.isActive()) return false;
    if (this._mods && this._contentService && this._downloadManager) return true;
    if (this._initPromise) return this._initPromise;

    this._initPromise = (async () => {
      try {
        const [
          contentMod,
          downloadMod,
          inventoryV2Mod,
          inventoryUtilsMod,
          assetsDataMod,
          assetPlacementMod,
          tokenDataMod,
          tokenPlacementMod
        ] = await Promise.all([
          import(resolveFaNexusScriptUrl("content/nexus-content-service.js")),
          import(resolveFaNexusScriptUrl("content/nexus-download-manager.js")),
          import(resolveFaNexusScriptUrl("content/cloud-inventory-v2.js")),
          import(resolveFaNexusScriptUrl("content/inventory-utils.js")),
          import(resolveFaNexusScriptUrl("assets/assets-data-service.js")),
          import(resolveFaNexusScriptUrl("assets/asset-placement-manager.js")),
          import(resolveFaNexusScriptUrl("tokens/token-data-service.js")),
          import(resolveFaNexusScriptUrl("tokens/token-placement-manager.js"))
        ]);

        this._mods = {
          contentMod,
          downloadMod,
          inventoryV2Mod,
          inventoryUtilsMod,
          assetsDataMod,
          assetPlacementMod,
          tokenDataMod,
          tokenPlacementMod
        };

        // Reuse existing FA Nexus app services if open, otherwise create lightweight instances
        const existingFaApp = foundry?.applications?.instances?.get?.("fa-nexus-app") || null;
        this._contentService = existingFaApp?._contentService || new contentMod.NexusContentService();
        this._downloadManager = existingFaApp?._downloadManager || new downloadMod.NexusDownloadManager();
        await this._downloadManager.initialize?.();

        this._assetsData = new assetsDataMod.AssetsDataService();
        this._tokenData = new tokenDataMod.TokenDataService();

        this._hostApp = {
          _contentService: this._contentService,
          _downloadManager: this._downloadManager,
          element: null
        };

        this._installSettingsInvalidation();
        return true;
      } catch (err) {
        console.error(`${MODULE_ID} | Failed to initialize FA Nexus bridge:`, err);
        this._mods = null;
        return false;
      } finally {
        this._initPromise = null;
      }
    })();

    return this._initPromise;
  }

  _installSettingsInvalidation() {
    if (this._settingsHookInstalled) return;
    this._settingsHookInstalled = true;
    Hooks.on("updateSetting", (setting) => {
      if (setting?.namespace !== FA_NEXUS_ID) return;
      if (setting.key === "assetFolders" || setting.key === "cloudAssetsEnabled" || setting.key === "patreon_auth_data") {
        this.invalidateCatalog("assets");
      }
      if (setting.key === "tokenFolders" || setting.key === "cloudTokensEnabled" || setting.key === "patreon_auth_data") {
        this.invalidateCatalog("tokens");
      }
    });
    Hooks.on("canvasTearDown", () => {
      this.cancelActivePlacement("teardown");
      if (this._activePlacement) {
        const prev = this._activePlacement;
        this._activePlacement = null;
        Hooks.callAll("ppPrefabsPlacementStateChanged", {
          active: false,
          kind: prev.kind,
          name: prev.name,
          reason: "teardown"
        });
      }
    });
  }

  invalidateCatalog(kind) {
    const slot = this._catalogs[kind];
    if (!slot) return;
    slot.loaded = false;
    slot.items = [];
    slot.error = null;
    Hooks.callAll("ppPrefabsFaCatalogChanged", { kind });
  }

  getCatalogState(kind) {
    return this._catalogs[kind] || { items: [], loaded: false, loading: false, error: null };
  }

  /**
   * Load and cache the FA Nexus catalog for `"assets"` (Tiles only — excludes textures/paths)
   * or `"tokens"`, merging configured local folders + FA Cloud inventory.
   */
  async loadCatalog(kind, { forceSync = false, onProgress = null } = {}) {
    const slot = this._catalogs[kind];
    if (!slot) return [];
    if (slot.loaded && !forceSync) return slot.items;
    if (slot.promise && !forceSync) return slot.promise;

    const ok = await this.ensureReady();
    if (!ok) return [];

    slot.loading = true;
    slot.error = null;

    const run = (async () => {
      try {
        const { contentMod, inventoryV2Mod, inventoryUtilsMod } = this._mods;
        const isAssets = kind === "assets";
        const folderSettingKey = isAssets ? "assetFolders" : "tokenFolders";
        const cloudSettingKey = isAssets ? "cloudAssetsEnabled" : "cloudTokensEnabled";

        // 1. Collect local folder records
        let localRecords = [];
        try {
          const folders = contentMod.getEnabledFolders?.(folderSettingKey) || [];
          if (folders.length > 0) {
            const dataSvc = isAssets ? this._assetsData : this._tokenData;
            const localRes = await contentMod.collectLocalInventory({
              loggerTag: `PPPrefabs.${kind}.local`,
              folders,
              loadCached: async (folder) => {
                const cached = isAssets
                  ? await dataSvc.loadCachedAssets(folder)
                  : await dataSvc.loadCachedTokens(folder);
                if (!Array.isArray(cached)) return [];
                return cached.map((r) => (
                  isAssets
                    ? inventoryUtilsMod.normalizeAssetInventoryRecord(r)
                    : inventoryUtilsMod.normalizeTokenInventoryRecord(r)
                ));
              },
              saveIndex: (folder, recs) => (
                isAssets
                  ? dataSvc.saveAssetsIndex(folder, recs)
                  : dataSvc.saveTokensIndex(folder, recs)
              ),
              streamFolder: (folder, onBatch, opts) => (
                isAssets
                  ? dataSvc.streamLocalAssets(folder, onBatch, opts)
                  : dataSvc.streamLocalTokens(folder, onBatch, opts)
              ),
              onStreamProgress: (count) => onProgress?.({ phase: "local", count })
            });
            localRecords = Array.isArray(localRes?.localItems) ? localRes.localItems : [];
          }
        } catch (err) {
          console.warn(`${MODULE_ID} | Local FA ${kind} scan warning:`, err);
        }

        // 2. Collect FA Cloud records (uses cached IndexedDB instantly unless empty or forceSync)
        let cloudRecords = [];
        let cloudEnabled = true;
        try {
          cloudEnabled = Boolean(game.settings.get(FA_NEXUS_ID, cloudSettingKey));
        } catch {
          cloudEnabled = true;
        }

        if (cloudEnabled) {
          try {
            const meta = await this._contentService.getMeta?.(kind);
            if (forceSync || !meta?.latest) {
              onProgress?.({ phase: "sync", count: 0 });
              await this._contentService.sync(kind, {
                onManifestProgress: ({ count, total, phase }) => onProgress?.({ phase, count, total })
              });
            }
            const listOpts = isAssets ? { assetClass: "asset" } : {};
            const res = await this._contentService.list(kind, listOpts);
            cloudRecords = Array.isArray(res?.items) ? res.items : [];
          } catch (err) {
            console.warn(`${MODULE_ID} | Cloud FA ${kind} load warning:`, err);
            if (!localRecords.length) slot.error = String(err?.message || err);
          }
        }

        // 3. Merge & normalize into compact UI-ready records
        const authed = this.isAuthenticated();
        const byKey = new Map();

        const ingest = (raw, isLocal) => {
          if (!raw) return;
          if (isAssets) {
            const cls = String(raw.asset_class || raw.type || "asset").toLowerCase();
            if (cls === "texture" || cls === "path") return;
          }
          const path = inventoryV2Mod.contentPath(raw);
          if (!path) return;
          const filename = inventoryV2Mod.contentFilename(raw);
          const folder = normalizeFolderPath(inventoryV2Mod.contentFolder(raw));
          const [gridW, gridH] = inventoryV2Mod.contentGrid(raw);
          const source = isLocal ? "local" : String(raw.source || "cloud").toLowerCase();
          const tier = source === "local" ? "local" : (raw.tier === "premium" ? "premium" : "free");
          let cachedLocalPath = raw.cachedLocalPath || "";
          if (source === "local") {
            cachedLocalPath = path;
          } else if (!cachedLocalPath) {
            try {
              cachedLocalPath = this._downloadManager?.getLocalPath?.(kind, raw) || "";
            } catch {
              cachedLocalPath = "";
            }
          }

          const locked = source === "cloud" && tier === "premium" && !authed && !cachedLocalPath;
          const isVideo = isVideoPath(filename) || isVideoPath(path) || isVideoPath(cachedLocalPath);

          let rawThumbUrl = "";
          if (source === "cloud") {
            try {
              rawThumbUrl = this._contentService.getThumbnailURL(kind, raw) || "";
            } catch {
              rawThumbUrl = "";
            }
          } else {
            rawThumbUrl = raw.thumbnail_url || "";
          }
          const thumbnailUrl = resolveStaticThumbnailUrl({ source, isVideo, rawThumbUrl, path });

          const displayName = String(
            raw.name
            || raw.display_name
            || filename.replace(/\.[^/.]+$/, "").replace(/[_-]+/g, " ")
          ).trim();

          const idKey = `${kind}:${inventoryV2Mod.inventoryItemKey(raw) || path.toLowerCase()}`;
          const tagsStr = Array.isArray(raw.tags) ? raw.tags.join(" ") : "";
          const hasColorVariants = Boolean(raw.color && raw.color.variant != null);
          const isMainColor = !hasColorVariants || Boolean(raw.color?.main);

          const normalized = {
            key: idKey,
            kind,
            id: raw.id || path,
            name: displayName,
            filename,
            folder,
            folderLower: folder.toLowerCase(),
            path,
            cachedLocalPath,
            thumbnailUrl,
            source,
            tier,
            locked,
            isCached: Boolean(cachedLocalPath),
            isVideo,
            gridW,
            gridH,
            sizeLabel: formatGridBadge(gridW, gridH),
            scale: Number(raw.scale) || 1,
            creatureSize: raw.size || "",
            creatureType: raw.creature_type || "",
            hasColorVariants,
            isMainColor,
            searchText: `${displayName} ${filename} ${folder} ${tagsStr} ${raw.creature_type || ""}`.toLowerCase(),
            raw
          };

          const existing = byKey.get(idKey);
          if (!existing || (source === "local" && existing.source !== "local")) {
            byKey.set(idKey, normalized);
          }
        };

        for (const rec of localRecords) ingest(rec, true);
        for (const rec of cloudRecords) ingest(rec, false);

        const merged = Array.from(byKey.values()).sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
        );
        slot.items = merged;
        slot.loaded = true;
        return merged;
      } finally {
        slot.loading = false;
        slot.promise = null;
      }
    })();

    slot.promise = run;
    return run;
  }

  /**
   * Lazily construct and instrument FA Nexus's AssetPlacementManager so our Browser
   * receives reliable start & finish/cancel lifecycle events while reusing 100% of
   * FA Nexus's placement preview and Tool Options UI (Shadows, HSBC, Elevation, Flip, Scatter, etc.).
   */
  _ensureAssetPlacementManager() {
    if (this._assetPlacement) return this._assetPlacement;
    const { AssetPlacementManager } = this._mods.assetPlacementMod;
    const manager = new AssetPlacementManager(this._hostApp);

    const origCancel = manager.cancelPlacement.bind(manager);
    manager.cancelPlacement = (reason = "user") => {
      const wasActive = Boolean(manager.isPlacementActive);
      const res = origCancel(reason);
      if (wasActive && reason !== "replace" && reason !== "restart") {
        const prev = this._activePlacement;
        this._activePlacement = null;
        Hooks.callAll("ppPrefabsPlacementStateChanged", {
          active: false,
          kind: prev?.kind || "asset",
          name: prev?.name || "",
          reason
        });
      }
      return res;
    };

    this._assetPlacement = manager;
    return manager;
  }

  /**
   * Lazily construct and instrument FA Nexus's TokenPlacementManager.
   */
  _ensureTokenPlacementManager() {
    if (this._tokenPlacement) return this._tokenPlacement;
    const { TokenPlacementManager } = this._mods.tokenPlacementMod;
    const manager = new TokenPlacementManager(this._hostApp);

    const origCancel = manager.cancelPlacement.bind(manager);
    manager.cancelPlacement = (reason = "user") => {
      const wasActive = Boolean(manager.isPlacementActive);
      const res = origCancel(reason);
      if (wasActive && reason !== "replace" && reason !== "restart") {
        const prev = this._activePlacement;
        this._activePlacement = null;
        Hooks.callAll("ppPrefabsPlacementStateChanged", {
          active: false,
          kind: prev?.kind || "token",
          name: prev?.name || "",
          reason
        });
      }
      return res;
    };

    this._tokenPlacement = manager;
    return manager;
  }

  /**
   * Cancel any active FA placement (assets or tokens).
   */
  cancelActivePlacement(reason = "user") {
    try {
      if (this._assetPlacement?.isPlacementActive) this._assetPlacement.cancelPlacement(reason);
    } catch { /* ignore */ }
    try {
      if (this._tokenPlacement?.isPlacementActive) this._tokenPlacement.cancelPlacement(reason);
    } catch { /* ignore */ }
  }

  /**
   * Place an FA Asset (Tile) using FA Nexus's own AssetPlacementManager + Tool Options window.
   */
  async placeAsset(entry, { sticky = false, pointerEvent = null } = {}) {
    if (!entry) return false;
    if (entry.locked) {
      ui.notifications.warn(game.i18n.localize("PP_PREFABS.Browser.FaPremiumLocked"));
      return false;
    }
    const ok = await this.ensureReady();
    if (!ok) return false;

    // Stop our Prefabs GhostPreview & any Token placement first
    canvas.ppPrefabs?.ghostPreview?.stop?.();
    if (this._tokenPlacement?.isPlacementActive) this._tokenPlacement.cancelPlacement("replace");

    const placement = this._ensureAssetPlacementManager();
    const raw = entry.raw || {};
    const isCloud = entry.source === "cloud";

    let cachedLocalPath = entry.cachedLocalPath || "";
    if (isCloud && !cachedLocalPath) {
      try {
        cachedLocalPath = this._downloadManager?.getLocalPath?.("assets", raw) || "";
      } catch {
        cachedLocalPath = "";
      }
    } else if (!isCloud) {
      cachedLocalPath = entry.path;
    }

    const widthPx = Math.round((entry.gridW || 1) * 200);
    const heightPx = Math.round((entry.gridH || 1) * 200);
    const assetData = {
      ...raw,
      source: isCloud ? "cloud" : "local",
      tier: entry.tier === "premium" ? "premium" : "free",
      cachedLocalPath,
      file_path: entry.path,
      filename: entry.filename,
      folder_path: entry.folder,
      path: cachedLocalPath || entry.path,
      url: cachedLocalPath || "",
      grid: [entry.gridW || 1, entry.gridH || 1],
      grid_width: entry.gridW || 1,
      grid_height: entry.gridH || 1,
      width: raw.width || widthPx,
      height: raw.height || heightPx,
      actual_width: raw.actual_width || widthPx,
      actual_height: raw.actual_height || heightPx
    };

    this._activePlacement = { kind: "asset", name: entry.name };
    Hooks.callAll("ppPrefabsPlacementStateChanged", {
      active: true,
      kind: "asset",
      name: entry.name,
      sticky
    });

    try {
      placement.startPlacement(assetData, Boolean(sticky), { pointerEvent });
      return true;
    } catch (err) {
      this._activePlacement = null;
      Hooks.callAll("ppPrefabsPlacementStateChanged", { active: false, kind: "asset", reason: "error" });
      console.error(`${MODULE_ID} | FA asset placement failed:`, err);
      ui.notifications.error(game.i18n.format("PP_PREFABS.Browser.FaPlacementFailed", { error: err.message }));
      return false;
    }
  }

  /**
   * Place an FA Token borderless as a Tile (reusing FA Nexus's AssetPlacementManager + Drop Shadows/HSBC!).
   */
  async placeTokenAsTile(entry, { sticky = false, pointerEvent = null } = {}) {
    if (!entry) return false;
    if (entry.locked) {
      ui.notifications.warn(game.i18n.localize("PP_PREFABS.Browser.FaPremiumLocked"));
      return false;
    }
    const ok = await this.ensureReady();
    if (!ok) return false;

    canvas.ppPrefabs?.ghostPreview?.stop?.();
    if (this._tokenPlacement?.isPlacementActive) this._tokenPlacement.cancelPlacement("replace");

    const raw = entry.raw || {};
    let localPath = entry.cachedLocalPath || "";
    if (entry.source === "local") {
      localPath = entry.path;
    } else if (!localPath) {
      try {
        localPath = this._downloadManager?.getLocalPath?.("tokens", raw) || "";
      } catch {
        localPath = "";
      }
    }

    // Download token locally via FA Nexus's token endpoint before handing to AssetPlacementManager
    if (!localPath && entry.source === "cloud") {
      try {
        const dlItem = {
          ...raw,
          file_path: entry.path,
          filename: entry.filename,
          tier: entry.tier === "premium" ? "premium" : "free"
        };
        const fullUrl = await this._contentService.getFullURL("tokens", dlItem, this._getAuthState());
        localPath = await this._downloadManager.ensureLocal("tokens", dlItem, fullUrl);
        if (localPath) {
          entry.cachedLocalPath = localPath;
          entry.isCached = true;
        }
      } catch (err) {
        console.error(`${MODULE_ID} | Failed to download FA token for tile placement:`, err);
        ui.notifications.error(game.i18n.format("PP_PREFABS.Browser.FaPlacementFailed", { error: err.message }));
        return false;
      }
    }

    if (!localPath) return false;

    const placement = this._ensureAssetPlacementManager();
    const scale = Number(entry.scale) || 1;
    const gridW = Math.max(0.5, (entry.gridW || 1) * scale);
    const gridH = Math.max(0.5, (entry.gridH || 1) * scale);
    const widthPx = Math.round(gridW * 200);
    const heightPx = Math.round(gridH * 200);

    const assetData = {
      source: "local",
      tier: "free",
      cachedLocalPath: localPath,
      file_path: localPath,
      filename: entry.filename,
      folder_path: entry.folder,
      path: localPath,
      url: localPath,
      grid: [gridW, gridH],
      grid_width: gridW,
      grid_height: gridH,
      width: widthPx,
      height: heightPx,
      actual_width: widthPx,
      actual_height: heightPx
    };

    this._activePlacement = { kind: "token-tile", name: entry.name };
    Hooks.callAll("ppPrefabsPlacementStateChanged", {
      active: true,
      kind: "token-tile",
      name: entry.name,
      sticky
    });

    try {
      placement.startPlacement(assetData, Boolean(sticky), { pointerEvent });
      return true;
    } catch (err) {
      this._activePlacement = null;
      Hooks.callAll("ppPrefabsPlacementStateChanged", { active: false, kind: "token-tile", reason: "error" });
      console.error(`${MODULE_ID} | FA token-as-tile placement failed:`, err);
      ui.notifications.error(game.i18n.format("PP_PREFABS.Browser.FaPlacementFailed", { error: err.message }));
      return false;
    }
  }

  /**
   * Place an FA Token as a Foundry Token using FA Nexus's own TokenPlacementManager + Tool Options.
   */
  async placeTokenAsToken(entry, { sticky = false, pointerEvent = null } = {}) {
    if (!entry) return false;
    if (entry.locked) {
      ui.notifications.warn(game.i18n.localize("PP_PREFABS.Browser.FaPremiumLocked"));
      return false;
    }
    const ok = await this.ensureReady();
    if (!ok) return false;

    canvas.ppPrefabs?.ghostPreview?.stop?.();
    if (this._assetPlacement?.isPlacementActive) this._assetPlacement.cancelPlacement("replace");

    const placement = this._ensureTokenPlacementManager();

    // Synthetic card element matching FA Nexus TokenPlacementManager's expected data-* contract
    const card = document.createElement("div");
    card.setAttribute("data-filename", entry.filename || "");
    card.setAttribute("data-display-name", entry.name || "");
    card.setAttribute("data-source", entry.source || "local");
    card.setAttribute("data-tier", entry.tier === "premium" ? "premium" : "free");
    card.setAttribute("data-file-path", entry.path || "");
    card.setAttribute("data-path", entry.folder || "");
    card.setAttribute("data-grid-w", String(entry.gridW || 1));
    card.setAttribute("data-grid-h", String(entry.gridH || 1));
    card.setAttribute("data-scale", String(entry.scale || 1));
    if (entry.cachedLocalPath) {
      card.setAttribute("data-cached", "true");
      card.setAttribute("data-url", entry.cachedLocalPath);
    } else if (entry.source === "local") {
      card.setAttribute("data-url", entry.path || "");
    } else if (entry.thumbnailUrl) {
      card.setAttribute("data-url", entry.thumbnailUrl);
    }

    this._activePlacement = { kind: "token", name: entry.name };
    Hooks.callAll("ppPrefabsPlacementStateChanged", {
      active: true,
      kind: "token",
      name: entry.name,
      sticky
    });

    try {
      await placement.startPlacementFromCard(card, { sticky: Boolean(sticky), pointerEvent });
      if (!placement.isPlacementActive) {
        this._activePlacement = null;
        Hooks.callAll("ppPrefabsPlacementStateChanged", { active: false, kind: "token", reason: "aborted" });
        return false;
      }
      return true;
    } catch (err) {
      this._activePlacement = null;
      Hooks.callAll("ppPrefabsPlacementStateChanged", { active: false, kind: "token", reason: "error" });
      console.error(`${MODULE_ID} | FA token placement failed:`, err);
      ui.notifications.error(game.i18n.format("PP_PREFABS.Browser.FaPlacementFailed", { error: err.message }));
      return false;
    }
  }

  /**
   * Resolve a directly playable media URL (used for animated .webm/.mp4 thumbnails & hover previews).
   * Uses local/cached paths immediately and lazily resolves cloud URLs via FA Nexus's ContentService
   * (deduplicating in-flight requests and skipping locked premium items).
   *
   * @param {object} entry Normalized FA catalog entry
   * @returns {Promise<string>}
   */
  async resolveMediaUrl(entry) {
    if (!entry) return "";
    if (entry.cachedLocalPath) return entry.cachedLocalPath;
    if (entry.source === "local") return entry.path || "";
    if (entry._resolvedMediaUrl) return entry._resolvedMediaUrl;
    if (entry.locked) return "";
    if (entry._mediaResolvePromise) return entry._mediaResolvePromise;

    const svc = this._contentService;
    if (!svc || typeof svc.getFullURL !== "function") return "";

    const isPremium = entry.tier === "premium";
    const authState = isPremium ? this._getAuthState() : undefined;
    if (isPremium && !authState) return "";

    const promise = (async () => {
      try {
        const url = await svc.getFullURL(entry.kind || "assets", entry.raw || {
          id: entry.id,
          tier: entry.tier || "free",
          file_path: entry.path
        }, authState, { notifyTierRefusal: false });
        if (url) entry._resolvedMediaUrl = url;
        return url || "";
      } catch (err) {
        console.warn(`${MODULE_ID} | FA media URL resolution failed for ${entry.name}:`, err);
        return "";
      } finally {
        entry._mediaResolvePromise = null;
      }
    })();

    entry._mediaResolvePromise = promise;
    return promise;
  }

  /**
   * Open FA Nexus's own folder & cloud source configuration dialog for Assets or Tokens.
   */
  async openSourcesDialog(kind = "assets") {
    if (!this.isActive()) return;
    try {
      if (kind === "tokens") {
        const mod = await import(resolveFaNexusScriptUrl("tokens/tokens-content-sources-dialog.js"));
        new mod.FaNexusTokensFolderSelectionDialog().render(true);
      } else {
        const mod = await import(resolveFaNexusScriptUrl("assets/assets-content-sources-dialog.js"));
        new mod.FaNexusAssetsFolderSelectionDialog().render(true);
      }
    } catch (err) {
      console.error(`${MODULE_ID} | Failed to open FA Nexus sources dialog:`, err);
    }
  }
}

export const faNexusBridge = new FaNexusBridge();
