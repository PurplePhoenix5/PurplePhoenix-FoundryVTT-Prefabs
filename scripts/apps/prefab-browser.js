import { MODULE_ID, localizeCategory } from "../constants.js";
import {
  buildFolderTree,
  faNexusBridge,
  filterCatalogItems,
  isVideoPath
} from "../integrations/fa-nexus-bridge.js";
import { getSetting } from "../settings.js";
import { FavoritesStore } from "../storage/favorites.js";
import { exportPrefabsByUuid } from "../storage/import-export.js";
import { PrefabRepository } from "../storage/repository.js";
import { ImportExportDialog } from "./import-export-dialog.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const FA_BATCH_SIZE = 120;

/**
 * Unified ApplicationV2 Browser for PurplePhoenix Prefabs + Forgotten Adventures Tiles & Tokens.
 * Features native Foundry/D&D 5e aesthetics, Favorites across all tabs, collapsible FA folder tree,
 * instant progressive grid, hover preview, FA Nexus edit-tool reuse, and auto-minimize/auto-reopen
 * during placement.
 */
export class PrefabBrowser extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "pp-prefabs-browser",
    classes: ["pp-prefabs-app", "pp-prefabs-browser", "dnd5e2"],
    tag: "section",
    position: {
      width: 900,
      height: 660
    },
    window: {
      title: "PP_PREFABS.Browser.Title",
      icon: "pp-icon-blueprint-pen",
      resizable: true,
      minimizable: true
    },
    actions: {
      switchTab: PrefabBrowser.#onSwitchTab,
      openOriginalFaNexus: PrefabBrowser.#onOpenOriginalFaNexus,
      newInStudio: PrefabBrowser.#onNewInStudio,
      captureSelection: PrefabBrowser.#onCaptureSelection,
      openImportExport: PrefabBrowser.#onOpenImportExport,
      selectCategory: PrefabBrowser.#onSelectCategory,
      togglePrefabFavorites: PrefabBrowser.#onTogglePrefabFavorites,
      toggleFavoritePrefab: PrefabBrowser.#onToggleFavoritePrefab,
      stampPrefab: PrefabBrowser.#onStampPrefab,
      editPrefab: PrefabBrowser.#onEditPrefab,
      duplicatePrefab: PrefabBrowser.#onDuplicatePrefab,
      exportPrefab: PrefabBrowser.#onExportPrefab,
      compendiumTransfer: PrefabBrowser.#onCompendiumTransfer,
      deletePrefab: PrefabBrowser.#onDeletePrefab,
      stopStamping: PrefabBrowser.#onStopStamping,
      // FA Catalog Tab actions
      toggleFaFolders: PrefabBrowser.#onToggleFaFolders,
      toggleFaFavorites: PrefabBrowser.#onToggleFaFavorites,
      toggleFaSticky: PrefabBrowser.#onToggleFaSticky,
      toggleFaMainColor: PrefabBrowser.#onToggleFaMainColor,
      toggleFaShowPremium: PrefabBrowser.#onToggleFaShowPremium,
      setTokenPlaceMode: PrefabBrowser.#onSetTokenPlaceMode,
      openFaSources: PrefabBrowser.#onOpenFaSources,
      refreshFaCatalog: PrefabBrowser.#onRefreshFaCatalog
    }
  };

  static PARTS = {
    main: {
      template: `modules/${MODULE_ID}/templates/browser.hbs`
    }
  };

  constructor(options = {}) {
    super(options);
    // Active tab: "prefabs" | "assets" | "tokens"
    this.activeTab = "prefabs";

    // Prefabs tab state
    this.searchQuery = "";
    this.selectedCategory = "all";
    this.selectedSource = "all";
    this.sortBy = "updated";
    this.prefabFavoritesOnly = false;

    // FA Catalog tabs state (independent search/folder/favorites per tab)
    this.faState = {
      assets: {
        query: "",
        folderLower: "",
        favoritesOnly: false,
        expandedFolders: new Set()
      },
      tokens: {
        query: "",
        folderLower: "",
        favoritesOnly: false,
        expandedFolders: new Set()
      }
    };
    this.faFoldersOpen = true;
    this.faStickyMode = false;
    this.faThumbSize = Number(getSetting("faBrowserThumbSize") || 84);
    this.faTokenPlaceMode = String(getSetting("faTokenPlaceMode") || "tile");
    this.faShowLockedPremium = Boolean(getSetting("faShowLockedPremium"));
    this.faMainColorOnly = Boolean(getSetting("faMainColorOnly"));

    // Placement & auto-minimize tracking
    this.activeStampUuid = null;
    this.activeStampName = "";
    this.activeFaPlacement = null; // { kind, name }
    this._autoMinimizedForPlacement = false;

    // Progressive FA grid state
    this._faFiltered = [];
    this._faRenderedCount = 0;
    this._faSearchTimer = null;
    this._faObserver = null;
    this._faVideoObserver = null;
    this._faItemMap = new Map();

    // Floating hover preview state
    this._hoverEl = null;
    this._hoverTimer = null;

    this._hookIds = [];
  }

  /* -------------------------------------------- */
  /*  Lifecycle & Placement Auto-Minimize Hooks   */
  /* -------------------------------------------- */

  /** @override */
  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);

    const id1 = Hooks.on("ppPrefabsChanged", () => {
      if (this.rendered && this.activeTab === "prefabs") this.render({ force: false });
    });
    const id2 = Hooks.on("ppPrefabsStampStateChanged", ({ active, blueprint, prefabUuid }) => {
      this.activeStampUuid = active ? prefabUuid : null;
      this.activeStampName = active ? (blueprint?.name || "") : "";
      this._handleAutoMinimize(active);
      if (this.rendered && !this.minimized) this._syncFooterState();
    });
    const id3 = Hooks.on("ppPrefabsPlacementStateChanged", ({ active, kind, name }) => {
      this.activeFaPlacement = active ? { kind, name } : null;
      this._handleAutoMinimize(active);
      if (this.rendered && !this.minimized) this._syncFooterState();
    });
    const id4 = Hooks.on("ppPrefabsFavoritesChanged", ({ bucket }) => {
      if (!this.rendered) return;
      if (bucket === "prefabs" && this.activeTab === "prefabs") {
        this.render({ force: false });
      } else if ((bucket === "assets" || bucket === "tokens") && this.activeTab === bucket) {
        this._refreshFaHeaderCounts();
        this._renderFaFolderTree();
        this._rebuildFaGrid();
      }
    });
    const id5 = Hooks.on("ppPrefabsFaCatalogChanged", ({ kind }) => {
      if (this.rendered && this.activeTab === kind) {
        void this._ensureFaCatalogLoaded(kind);
      }
    });

    this._hookIds.push(
      ["ppPrefabsChanged", id1],
      ["ppPrefabsStampStateChanged", id2],
      ["ppPrefabsPlacementStateChanged", id3],
      ["ppPrefabsFavoritesChanged", id4],
      ["ppPrefabsFaCatalogChanged", id5]
    );
  }

  /** @override */
  async _onClose(options) {
    this._hideHoverPreview();
    this._disconnectFaObserver();
    clearTimeout(this._faSearchTimer);
    this._autoMinimizedForPlacement = false;
    faNexusBridge.setHostElement(null);
    for (const [hookName, id] of this._hookIds) Hooks.off(hookName, id);
    this._hookIds = [];
    return super._onClose(options);
  }

  /**
   * Automatically minimize the browser when placement begins (Prefabs, FA Tiles, or FA Tokens),
   * and restore it cleanly once placement completes or is cancelled.
   */
  _handleAutoMinimize(isActive) {
    if (isActive) {
      this._hideHoverPreview();
      if (getSetting("minimizeBrowserOnStamp") && this.rendered && !this.minimized) {
        this._autoMinimizedForPlacement = true;
        void this.minimize();
      }
      return;
    }

    if (this._autoMinimizedForPlacement) {
      this._autoMinimizedForPlacement = false;
      if (this.rendered && this.minimized) {
        void Promise.resolve(this.maximize()).then(() => {
          if (this.rendered && this.element) this.bringToFront?.();
          this._syncFooterState();
        });
      }
    }
  }

  /* -------------------------------------------- */
  /*  Context Preparation                         */
  /* -------------------------------------------- */

  /** @override */
  async _prepareContext() {
    const faActive = faNexusBridge.isActive();
    if (!faActive && this.activeTab !== "prefabs") {
      this.activeTab = "prefabs";
    }

    const isPrefabsTab = this.activeTab === "prefabs";
    const isAssetsTab = this.activeTab === "assets";
    const isTokensTab = this.activeTab === "tokens";
    const isFaTab = isAssetsTab || isTokensTab;

    const allEntries = await PrefabRepository.listAll();
    const prefabFavs = FavoritesStore.getSet("prefabs");
    const assetFavCount = FavoritesStore.count("assets");
    const tokenFavCount = FavoritesStore.count("tokens");
    const assetsState = faNexusBridge.getCatalogState("assets");
    const tokensState = faNexusBridge.getCatalogState("tokens");

    const tabs = [
      {
        id: "prefabs",
        label: game.i18n.localize("PP_PREFABS.Browser.TabPrefabs"),
        icon: "pp-icon-blueprint-pen",
        count: allEntries.length,
        active: isPrefabsTab
      }
    ];
    if (faActive) {
      tabs.push(
        {
          id: "assets",
          label: game.i18n.localize("PP_PREFABS.Browser.TabTiles"),
          icon: "fa-solid fa-cubes",
          count: assetsState.loaded ? assetsState.items.length : null,
          active: isAssetsTab
        },
        {
          id: "tokens",
          label: game.i18n.localize("PP_PREFABS.Browser.TabTokens"),
          icon: "fa-solid fa-dragon",
          count: tokensState.loaded ? tokensState.items.length : null,
          active: isTokensTab
        }
      );
    }

    // Prepare Prefabs tab data
    let prefabsCtx = {};
    if (isPrefabsTab) {
      const categoriesList = PrefabRepository.collectCategories(allEntries);
      const packMap = new Map();
      for (const e of allEntries) {
        if (e.sourceType === "compendium" && e.packId && !packMap.has(e.packId)) {
          packMap.set(e.packId, e.packLabel);
        }
      }
      const hasBuiltins = allEntries.some((e) => e.sourceType === "builtin");
      const sources = [
        { value: "all", label: game.i18n.localize("PP_PREFABS.Browser.SourceAll") },
        { value: "world", label: game.i18n.localize("PP_PREFABS.Source.World") },
        ...(hasBuiltins ? [{ value: "builtin", label: game.i18n.localize("PP_PREFABS.Source.Builtin") }] : []),
        ...Array.from(packMap.entries()).map(([id, label]) => ({ value: id, label }))
      ];

      const q = this.searchQuery.trim().toLowerCase();
      const baseFiltered = allEntries.filter((entry) => {
        if (this.selectedSource === "world" && entry.sourceType !== "world") return false;
        if (this.selectedSource === "builtin" && entry.sourceType !== "builtin") return false;
        if (
          this.selectedSource !== "all"
          && this.selectedSource !== "world"
          && this.selectedSource !== "builtin"
          && entry.packId !== this.selectedSource
        ) return false;
        const favKey = entry.meta.id || entry.uuid;
        if (this.prefabFavoritesOnly && !prefabFavs.has(favKey)) return false;
        if (q) {
          const haystack = [
            entry.meta.name,
            entry.meta.description,
            entry.meta.category,
            localizeCategory(entry.meta.category),
            ...(entry.meta.tags || [])
          ].join(" ").toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      });

      const catCounts = new Map();
      for (const entry of baseFiltered) {
        const cat = entry.meta.category || "Sonstiges";
        catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
      }

      const categoryPills = [
        {
          id: "all",
          label: game.i18n.localize("PP_PREFABS.Browser.CategoryAll"),
          count: baseFiltered.length,
          active: this.selectedCategory === "all"
        },
        ...categoriesList.map((cat) => ({
          id: cat,
          label: localizeCategory(cat),
          count: catCounts.get(cat) || 0,
          active: this.selectedCategory === cat
        }))
      ];

      const filtered = this.selectedCategory === "all"
        ? baseFiltered
        : baseFiltered.filter((e) => (e.meta.category || "Sonstiges") === this.selectedCategory);

      filtered.sort((a, b) => {
        // Float favorites softly to top only when sorting by updated & not searching
        if (this.sortBy === "updated" && !q) {
          const fa = prefabFavs.has(a.meta.id || a.uuid);
          const fb = prefabFavs.has(b.meta.id || b.uuid);
          if (fa !== fb) return fa ? -1 : 1;
        }
        if (this.sortBy === "name") return a.meta.name.localeCompare(b.meta.name);
        if (this.sortBy === "size") return (b.meta.stats?.total || 0) - (a.meta.stats?.total || 0);
        return (b.meta.updatedAt || 0) - (a.meta.updatedAt || 0);
      });

      const cards = filtered.map((entry) => {
        const m = entry.meta;
        const s = m.stats || {};
        const badges = [];
        if (s.tiles) badges.push(`${s.tiles} ${game.i18n.localize("PP_PREFABS.Types.Tiles")}`);
        if (s.walls) badges.push(`${s.walls} ${game.i18n.localize("PP_PREFABS.Types.Walls")}`);
        if (s.lights) badges.push(`${s.lights} ${game.i18n.localize("PP_PREFABS.Types.Lights")}`);
        if (s.sounds) badges.push(`${s.sounds} ${game.i18n.localize("PP_PREFABS.Types.Sounds")}`);
        if (s.tokens) badges.push(`${s.tokens} ${game.i18n.localize("PP_PREFABS.Types.Tokens")}`);
        if (s.regions) badges.push(`${s.regions} ${game.i18n.localize("PP_PREFABS.Types.Regions")}`);

        const thumbUrl = m.thumbnail
          ? (m.thumbnail.startsWith("data:")
            ? m.thumbnail
            : `${m.thumbnail}${m.thumbnail.includes("?") ? "&" : "?"}t=${m.updatedAt || 1}`)
          : "";
        const favKey = m.id || entry.uuid;
        const isFavorite = prefabFavs.has(favKey);
        const categoryLabel = localizeCategory(m.category);

        return {
          uuid: entry.uuid,
          favKey,
          isFavorite,
          favTooltip: game.i18n.localize(isFavorite ? "PP_PREFABS.Browser.FavoriteRemove" : "PP_PREFABS.Browser.FavoriteAdd"),
          sourceType: entry.sourceType,
          isCompendium: entry.sourceType === "compendium",
          isBuiltin: entry.sourceType === "builtin",
          isExternalSource: entry.sourceType === "compendium" || entry.sourceType === "builtin",
          packLabel: entry.packLabel,
          readonly: entry.readonly,
          name: m.name,
          description: m.description,
          category: m.category,
          categoryLabel,
          tags: m.tags || [],
          thumbnail: thumbUrl,
          sizeLabel: `${m.gridCols || 1}×${m.gridRows || 1}`,
          badges,
          hasFaNexus: Boolean(s.hasFaNexus),
          hasMatt: Boolean(s.hasMatt),
          hasOverhead: Boolean(s.hasOverhead),
          isStamping: this.activeStampUuid === entry.uuid
        };
      });

      prefabsCtx = {
        searchQuery: this.searchQuery,
        selectedSource: this.selectedSource,
        sources,
        sortBy: this.sortBy,
        sortOptions: [
          { value: "updated", label: game.i18n.localize("PP_PREFABS.Browser.SortUpdated") },
          { value: "name", label: game.i18n.localize("PP_PREFABS.Browser.SortName") },
          { value: "size", label: game.i18n.localize("PP_PREFABS.Browser.SortSize") }
        ],
        categoryPills,
        cards,
        hasCards: cards.length > 0,
        prefabFavoritesOnly: this.prefabFavoritesOnly,
        prefabFavCount: prefabFavs.size,
        hasWritablePacks: PrefabRepository.getWritableCompendiumPacks().length > 0
      };
    }

    const activeFa = isFaTab ? this.faState[this.activeTab] : null;
    const isAnyPlacementActive = Boolean(this.activeStampUuid || this.activeFaPlacement);
    const activePlacementName = this.activeStampName || this.activeFaPlacement?.name || "";

    return {
      faActive,
      tabs,
      activeTab: this.activeTab,
      isPrefabsTab,
      isFaTab,
      isAssetsTab,
      isTokensTab,
      ...prefabsCtx,
      faQuery: activeFa?.query || "",
      faFavoritesOnly: Boolean(activeFa?.favoritesOnly),
      faFavCount: isAssetsTab ? assetFavCount : tokenFavCount,
      faFoldersOpen: this.faFoldersOpen,
      faStickyMode: this.faStickyMode,
      faThumbSize: this.faThumbSize,
      faTokenPlaceMode: this.faTokenPlaceMode,
      faTokenModeIsTile: this.faTokenPlaceMode === "tile",
      faShowLockedPremium: this.faShowLockedPremium,
      faMainColorOnly: this.faMainColorOnly,
      faAuthenticated: faActive ? faNexusBridge.isAuthenticated() : false,
      isStamping: isAnyPlacementActive,
      activeStampName: activePlacementName
    };
  }

  /* -------------------------------------------- */
  /*  DOM Binding & Progressive FA Grid           */
  /* -------------------------------------------- */

  /** @override */
  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;
    if (!root) return;

    faNexusBridge.setHostElement(root);

    if (this.activeTab === "prefabs") {
      this._disconnectFaObserver();
      this._hideHoverPreview();
      const searchInput = root.querySelector('input[name="search"]');
      searchInput?.addEventListener("input", (ev) => {
        this.searchQuery = ev.currentTarget.value;
        this._applyLiveSearchFilter();
      });
      root.querySelector('select[name="source"]')?.addEventListener("change", (ev) => {
        this.selectedSource = ev.currentTarget.value;
        this.render({ force: false });
      });
      root.querySelector('select[name="sort"]')?.addEventListener("change", (ev) => {
        this.sortBy = ev.currentTarget.value;
        this.render({ force: false });
      });

      const contentEl = root.querySelector(".pp-browser__content");
      if (contentEl) {
        contentEl.addEventListener("pointerover", (ev) => {
          if (ev.target.closest(".pp-card-actions") || ev.target.closest(".pp-fav-btn")) {
            this._hideHoverPreview();
            return;
          }
          const thumbEl = ev.target.closest(".pp-prefab-card__thumb");
          if (!thumbEl) return;
          if (thumbEl.contains(ev.relatedTarget)) return;
          const card = thumbEl.closest(".pp-prefab-card");
          const thumbSrc = card?.dataset.thumb;
          if (!card || !thumbSrc) return;
          this._scheduleHoverPreview(card, {
            name: card.dataset.name || "Prefab",
            thumbnailUrl: thumbSrc,
            sizeLabel: card.dataset.sizeLabel || "",
            folder: card.dataset.categoryLabel || "",
            isVideo: false
          });
        });
        contentEl.addEventListener("pointerout", (ev) => {
          const thumbEl = ev.target.closest(".pp-prefab-card__thumb");
          if (!thumbEl || thumbEl.contains(ev.relatedTarget)) return;
          this._hideHoverPreview();
        });
        contentEl.addEventListener("scroll", () => this._hideHoverPreview(), { passive: true });
      }
      return;
    }

    // FA Tiles / Tokens tab bindings
    const kind = this.activeTab;
    const gridWrap = root.querySelector(".pp-fa-grid-wrap");
    if (gridWrap) {
      gridWrap.style.setProperty("--pp-fa-card-size", `${this.faThumbSize}px`);
    }

    const faSearch = root.querySelector('input[name="faSearch"]');
    faSearch?.addEventListener("input", (ev) => {
      this.faState[kind].query = ev.currentTarget.value;
      clearTimeout(this._faSearchTimer);
      this._faSearchTimer = setTimeout(() => {
        this._rebuildFaGrid();
      }, 110);
    });

    const thumbSlider = root.querySelector('input[name="faThumbSize"]');
    thumbSlider?.addEventListener("input", (ev) => {
      const val = Math.max(64, Math.min(144, Number(ev.currentTarget.value) || 84));
      this.faThumbSize = val;
      if (gridWrap) gridWrap.style.setProperty("--pp-fa-card-size", `${val}px`);
      try { void game.settings.set(MODULE_ID, "faBrowserThumbSize", val); } catch { /* ignore */ }
    });

    // Delegate clicks inside FA folder tree
    root.querySelector(".pp-fa-folders__list")?.addEventListener("click", (ev) => {
      const toggleBtn = ev.target.closest("[data-folder-toggle]");
      if (toggleBtn) {
        ev.preventDefault();
        ev.stopPropagation();
        const pathLower = toggleBtn.dataset.folderToggle;
        const expanded = this.faState[kind].expandedFolders;
        if (expanded.has(pathLower)) expanded.delete(pathLower);
        else expanded.add(pathLower);
        this._renderFaFolderTree();
        return;
      }

      const row = ev.target.closest("[data-folder-select]");
      if (!row) return;
      ev.preventDefault();
      const mode = row.dataset.folderSelect;
      if (mode === "__favorites__") {
        this.faState[kind].favoritesOnly = true;
        this.faState[kind].folderLower = "";
      } else if (mode === "__all__") {
        this.faState[kind].favoritesOnly = false;
        this.faState[kind].folderLower = "";
      } else {
        const hasChildren = row.dataset.hasChildren === "1";
        const wasActive = !this.faState[kind].favoritesOnly && this.faState[kind].folderLower === mode;
        this.faState[kind].favoritesOnly = false;
        this.faState[kind].folderLower = mode;
        if (hasChildren) {
          const expanded = this.faState[kind].expandedFolders;
          if (wasActive) {
            if (expanded.has(mode)) expanded.delete(mode);
            else expanded.add(mode);
          } else {
            expanded.add(mode);
          }
        }
      }
      this._refreshFaHeaderCounts();
      this._renderFaFolderTree();
      this._rebuildFaGrid();
    });

    // Delegate click, favorite star & hover preview inside FA card grid
    const faGrid = root.querySelector(".pp-fa-grid");
    if (faGrid) {
      faGrid.addEventListener("click", (ev) => {
        const favBtn = ev.target.closest("[data-fa-fav-key]");
        if (favBtn) {
          ev.preventDefault();
          ev.stopPropagation();
          void FavoritesStore.toggle(kind, favBtn.dataset.faFavKey);
          return;
        }
        const card = ev.target.closest(".pp-fa-card");
        if (!card) return;
        const entry = this._faItemMap.get(card.dataset.faKey);
        if (!entry) return;
        const sticky = this.faStickyMode || Boolean(ev.shiftKey);
        void this._startFaPlacement(kind, entry, { sticky, pointerEvent: ev });
      });

      faGrid.addEventListener("pointerover", (ev) => {
        const card = ev.target.closest(".pp-fa-card");
        if (!card) return;
        if (card.contains(ev.relatedTarget)) return;
        const entry = this._faItemMap.get(card.dataset.faKey);
        if (!entry) return;
        const cardVideo = card.querySelector("video");
        if (cardVideo) {
          cardVideo.dataset.hoverPlaying = "1";
          void this._activateCardVideo(cardVideo, entry).then(() => {
            if (cardVideo.dataset.hoverPlaying === "1" && cardVideo.isConnected) {
              void cardVideo.play?.().catch(() => {});
            }
          });
        }
        this._scheduleHoverPreview(card, entry);
      });

      faGrid.addEventListener("pointerout", (ev) => {
        const card = ev.target.closest(".pp-fa-card");
        if (!card) return;
        if (card.contains(ev.relatedTarget)) return;
        const cardVideo = card.querySelector("video");
        if (cardVideo) {
          delete cardVideo.dataset.hoverPlaying;
          try { cardVideo.pause(); } catch { /* ignore */ }
        }
        this._hideHoverPreview();
      });

      faGrid.addEventListener("scroll", () => this._hideHoverPreview(), { passive: true });
    }

    root.querySelector(".pp-fa-load-more-btn")?.addEventListener("click", () => {
      this._appendFaBatch();
    });

    void this._ensureFaCatalogLoaded(kind);
  }

  async _ensureFaCatalogLoaded(kind, { forceSync = false } = {}) {
    if (!this.rendered || this.activeTab !== kind) return;
    const root = this.element;
    const loaderEl = root?.querySelector(".pp-fa-loading");
    const statusTextEl = loaderEl?.querySelector(".pp-fa-loading__text");

    const state = faNexusBridge.getCatalogState(kind);
    if (!state.loaded || forceSync) {
      if (loaderEl) loaderEl.style.display = "flex";
      if (statusTextEl) statusTextEl.textContent = game.i18n.localize("PP_PREFABS.Browser.FaLoading");
    }

    await faNexusBridge.loadCatalog(kind, {
      forceSync,
      onProgress: ({ count, total }) => {
        if (!statusTextEl) return;
        const base = game.i18n.localize("PP_PREFABS.Browser.FaLoading");
        if (total > 0) statusTextEl.textContent = `${base} (${count || 0} / ${total})`;
        else if (count > 0) statusTextEl.textContent = `${base} (${count})`;
      }
    });

    if (!this.rendered || this.activeTab !== kind) return;
    if (loaderEl) loaderEl.style.display = "none";

    // Update tab count badge without full re-render
    const tabCountEl = root.querySelector(`.pp-browser-tab[data-tab="${kind}"] .pp-browser-tab__count`);
    const latestState = faNexusBridge.getCatalogState(kind);
    if (tabCountEl && latestState.loaded) {
      tabCountEl.textContent = String(latestState.items.length);
      tabCountEl.style.display = "";
    }

    this._renderFaFolderTree();
    this._rebuildFaGrid();
  }

  _refreshFaHeaderCounts() {
    const root = this.element;
    const kind = this.activeTab;
    if (!root || (kind !== "assets" && kind !== "tokens")) return;
    const favBtn = root.querySelector('[data-action="toggleFaFavorites"]');
    if (favBtn) {
      favBtn.classList.toggle("is-active", Boolean(this.faState[kind].favoritesOnly));
      const countEl = favBtn.querySelector(".pp-fav-count");
      if (countEl) countEl.textContent = String(FavoritesStore.count(kind));
    }
  }

  _renderFaFolderTree() {
    const root = this.element;
    const kind = this.activeTab;
    const listEl = root?.querySelector(".pp-fa-folders__list");
    if (!listEl || (kind !== "assets" && kind !== "tokens")) return;

    const prevScrollTop = listEl.scrollTop;
    const st = this.faState[kind];
    const allItems = faNexusBridge.getCatalogState(kind).items || [];
    const tierVisible = this.faShowLockedPremium ? allItems : allItems.filter((i) => !i.locked);
    const favCount = FavoritesStore.count(kind);
    const rows = buildFolderTree(tierVisible, { expandedPaths: st.expandedFolders });

    const escape = foundry.utils.escapeHTML;
    const parts = [
      `<div class="pp-folder-row ${!st.folderLower && !st.favoritesOnly ? "is-active" : ""}" role="treeitem">
        <span class="pp-folder-row__spacer" aria-hidden="true"></span>
        <button type="button" class="pp-folder-row__select" data-folder-select="__all__">
          <i class="fa-solid fa-layer-group"></i>
          <span class="pp-folder-row__name">${escape(game.i18n.localize("PP_PREFABS.Browser.FaFoldersAll"))}</span>
          <span class="pp-folder-row__count">${tierVisible.length}</span>
        </button>
      </div>`,
      `<div class="pp-folder-row pp-folder-row--fav ${st.favoritesOnly ? "is-active" : ""}" role="treeitem">
        <span class="pp-folder-row__spacer" aria-hidden="true"></span>
        <button type="button" class="pp-folder-row__select" data-folder-select="__favorites__">
          <i class="fa-solid fa-star"></i>
          <span class="pp-folder-row__name">${escape(game.i18n.localize("PP_PREFABS.Browser.Favorites"))}</span>
          <span class="pp-folder-row__count">${favCount}</span>
        </button>
      </div>`
    ];

    for (const row of rows) {
      const isActive = !st.favoritesOnly && st.folderLower === row.pathLower;
      const indent = row.depth * 12;
      const chevron = row.hasChildren
        ? `<button type="button" class="pp-folder-row__toggle" data-folder-toggle="${escape(row.pathLower)}" aria-label="${escape(row.name)}" aria-expanded="${row.expanded ? "true" : "false"}"><i class="fa-solid ${row.expanded ? "fa-chevron-down" : "fa-chevron-right"}"></i></button>`
        : `<span class="pp-folder-row__spacer" aria-hidden="true"></span>`;
      parts.push(`
        <div class="pp-folder-row ${isActive ? "is-active" : ""}" role="treeitem"${row.hasChildren ? ` aria-expanded="${row.expanded ? "true" : "false"}"` : ""} style="padding-left:${4 + indent}px;">
          ${chevron}
          <button type="button" class="pp-folder-row__select" data-folder-select="${escape(row.pathLower)}" data-has-children="${row.hasChildren ? "1" : "0"}" title="${escape(row.path)}">
            <i class="fa-solid ${row.expanded ? "fa-folder-open" : "fa-folder"}"></i>
            <span class="pp-folder-row__name">${escape(row.name)}</span>
            <span class="pp-folder-row__count">${row.count}</span>
          </button>
        </div>
      `);
    }

    listEl.innerHTML = parts.join("");
    listEl.scrollTop = prevScrollTop;
  }

  _rebuildFaGrid() {
    const root = this.element;
    const kind = this.activeTab;
    const gridEl = root?.querySelector(".pp-fa-grid");
    const emptyEl = root?.querySelector(".pp-fa-empty");
    const countEl = root?.querySelector(".pp-fa-count-label");
    if (!gridEl || (kind !== "assets" && kind !== "tokens")) return;

    this._disconnectFaObserver();
    this._hideHoverPreview();

    const st = this.faState[kind];
    const allItems = faNexusBridge.getCatalogState(kind).items || [];
    const favoriteKeys = FavoritesStore.getSet(kind);
    const filtered = filterCatalogItems(allItems, {
      query: st.query,
      folderLower: st.folderLower,
      favoritesOnly: st.favoritesOnly,
      favoriteKeys,
      showLockedPremium: this.faShowLockedPremium,
      mainColorOnly: this.faMainColorOnly
    });

    this._faFiltered = filtered;
    this._faRenderedCount = 0;
    this._faItemMap.clear();
    gridEl.innerHTML = "";

    const wrap = root.querySelector(".pp-fa-grid-wrap");
    if (wrap) wrap.scrollTop = 0;

    if (filtered.length === 0) {
      if (emptyEl) emptyEl.style.display = "flex";
      this._updateFaLoadMore(countEl);
      return;
    }

    if (emptyEl) emptyEl.style.display = "none";
    this._appendFaBatch();
    this._installFaObserver();
  }

  _appendFaBatch() {
    const root = this.element;
    const kind = this.activeTab;
    const gridEl = root?.querySelector(".pp-fa-grid");
    const countEl = root?.querySelector(".pp-fa-count-label");
    if (!gridEl) return;

    const start = this._faRenderedCount;
    const end = Math.min(this._faFiltered.length, start + FA_BATCH_SIZE);
    if (start >= end) {
      this._updateFaLoadMore(countEl);
      return;
    }

    const favSet = FavoritesStore.getSet(kind);
    const favAddTitle = game.i18n.localize("PP_PREFABS.Browser.FavoriteAdd");
    const favRemoveTitle = game.i18n.localize("PP_PREFABS.Browser.FavoriteRemove");
    const frag = document.createDocumentFragment();
    const videosToObserve = [];

    for (let i = start; i < end; i += 1) {
      const item = this._faFiltered[i];
      this._faItemMap.set(item.key, item);
      const isFav = favSet.has(item.key);

      const card = document.createElement("article");
      card.className = `pp-fa-card${item.locked ? " is-locked" : ""}${isFav ? " is-favorite" : ""}${item.isVideo ? " is-video" : ""}`;
      card.dataset.faKey = item.key;
      card.title = item.folder ? `${item.name}\n${item.folder}` : item.name;

      const thumb = document.createElement("div");
      thumb.className = "pp-fa-card__thumb";

      const hasStaticThumb = Boolean(item.thumbnailUrl && !isVideoPath(item.thumbnailUrl));
      if (item.isVideo && !hasStaticThumb) {
        if (item.locked && !item.cachedLocalPath) {
          const placeholder = document.createElement("div");
          placeholder.className = "pp-fa-card__video-placeholder";
          placeholder.innerHTML = '<i class="fa-solid fa-film"></i>';
          thumb.appendChild(placeholder);
        } else {
          const video = this._createFaThumbVideo(item);
          thumb.appendChild(video);
          videosToObserve.push(video);
        }
      } else {
        const img = document.createElement("img");
        img.src = hasStaticThumb ? item.thumbnailUrl : (item.cachedLocalPath || item.path);
        img.alt = item.name;
        img.loading = "lazy";
        img.decoding = "async";
        thumb.appendChild(img);
      }

      // Status badge (top-left)
      const status = document.createElement("span");
      status.className = `pp-fa-card__status ${item.locked ? "is-locked" : (item.isCached ? "is-local" : "is-cloud")}`;
      status.innerHTML = item.locked
        ? '<i class="fa-solid fa-lock"></i>'
        : (item.isCached ? '<i class="fa-solid fa-hard-drive"></i>' : '<i class="fa-solid fa-cloud"></i>');
      thumb.appendChild(status);

      // Video / animation indicator badge (bottom-left)
      if (item.isVideo) {
        const videoBadge = document.createElement("span");
        videoBadge.className = "pp-fa-card__video-badge";
        videoBadge.title = "Animation";
        videoBadge.innerHTML = '<i class="fa-solid fa-film"></i>';
        thumb.appendChild(videoBadge);
      }

      // Favorite star button (top-right)
      const favBtn = document.createElement("button");
      favBtn.type = "button";
      favBtn.className = `pp-fav-btn${isFav ? " is-active" : ""}`;
      favBtn.dataset.faFavKey = item.key;
      favBtn.setAttribute("aria-label", isFav ? favRemoveTitle : favAddTitle);
      favBtn.title = isFav ? favRemoveTitle : favAddTitle;
      favBtn.innerHTML = `<i class="${isFav ? "fa-solid" : "fa-regular"} fa-star"></i>`;
      thumb.appendChild(favBtn);

      // Grid size badge (bottom-right)
      const size = document.createElement("span");
      size.className = "pp-size-badge";
      size.textContent = item.sizeLabel;
      thumb.appendChild(size);

      const label = document.createElement("div");
      label.className = "pp-fa-card__name";
      label.textContent = item.name;

      card.append(thumb, label);
      frag.appendChild(card);
    }

    gridEl.appendChild(frag);
    if (videosToObserve.length > 0) {
      this._observeFaVideos(videosToObserve);
    }
    this._faRenderedCount = end;
    this._updateFaLoadMore(countEl);
  }

  _createFaThumbVideo(item) {
    const video = document.createElement("video");
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.loop = true;
    video.autoplay = false;
    video.controls = false;
    video.preload = "metadata";
    video.setAttribute("muted", "");
    video.setAttribute("playsinline", "");
    video.setAttribute("preload", "metadata");
    video.dataset.faKey = item.key;
    video.addEventListener("loadeddata", () => {
      try {
        if (video.dataset.hoverPlaying !== "1") {
          video.currentTime = 0;
          video.pause();
        }
      } catch { /* ignore */ }
    });
    return video;
  }

  _ensureFaVideoObserver() {
    if (this._faVideoObserver) return this._faVideoObserver;
    const scrollParent = this.element?.querySelector(".pp-fa-grid-wrap");
    if (!scrollParent || typeof IntersectionObserver === "undefined") return null;

    this._faVideoObserver = new IntersectionObserver(
      (entries) => {
        for (const ioEntry of entries) {
          const video = ioEntry.target;
          const item = this._faItemMap.get(video.dataset.faKey);
          if (!item) continue;
          if (ioEntry.isIntersecting) {
            void this._activateCardVideo(video, item);
          } else if (video.dataset.videoActive === "1" && video.dataset.hoverPlaying !== "1") {
            // Release off-screen WebMediaPlayer slots so Chromium never hits its decoder cap
            delete video.dataset.videoActive;
            try {
              video.pause();
              video.removeAttribute("src");
              video.load();
            } catch { /* ignore */ }
          }
        }
      },
      { root: scrollParent, rootMargin: "260px 0px" }
    );
    return this._faVideoObserver;
  }

  _observeFaVideos(videos) {
    const observer = this._ensureFaVideoObserver();
    if (!observer) {
      for (const video of videos) {
        const item = this._faItemMap.get(video.dataset.faKey);
        if (item) void this._activateCardVideo(video, item);
      }
      return;
    }
    for (const video of videos) observer.observe(video);
  }

  async _activateCardVideo(video, entry) {
    if (!video || !entry || !video.isConnected) return "";
    if (video.dataset.videoActive === "1" && video.getAttribute("src")) {
      return video.getAttribute("src");
    }
    video.dataset.videoActive = "1";
    const url = await faNexusBridge.resolveMediaUrl(entry);
    if (!url || !video.isConnected || video.dataset.videoActive !== "1") {
      if (!url) delete video.dataset.videoActive;
      return "";
    }
    if (video.getAttribute("src") !== url) {
      video.src = url;
      try { video.load(); } catch { /* ignore */ }
    }
    return url;
  }

  _updateFaLoadMore(countEl) {
    const root = this.element;
    const total = this._faFiltered.length;
    const shown = this._faRenderedCount;
    const remaining = Math.max(0, total - shown);

    if (countEl) {
      countEl.textContent = game.i18n.format("PP_PREFABS.Browser.FaShowingCount", { shown, total });
    }
    const moreWrap = root?.querySelector(".pp-fa-load-more");
    const moreBtn = root?.querySelector(".pp-fa-load-more-btn");
    if (moreWrap && moreBtn) {
      moreWrap.style.display = remaining > 0 ? "flex" : "none";
      moreBtn.textContent = game.i18n.format("PP_PREFABS.Browser.FaLoadMore", { remaining });
    }
  }

  _installFaObserver() {
    this._disconnectFaObserver();
    const root = this.element;
    const sentinel = root?.querySelector(".pp-fa-load-more");
    const scrollParent = root?.querySelector(".pp-fa-grid-wrap");
    if (!sentinel || !scrollParent || typeof IntersectionObserver === "undefined") return;

    this._faObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && this._faRenderedCount < this._faFiltered.length) {
          this._appendFaBatch();
        }
      },
      { root: scrollParent, rootMargin: "240px 0px" }
    );
    this._faObserver.observe(sentinel);
  }

  _disconnectFaObserver() {
    if (this._faObserver) {
      this._faObserver.disconnect();
      this._faObserver = null;
    }
    if (this._faVideoObserver) {
      this._faVideoObserver.disconnect();
      this._faVideoObserver = null;
    }
  }

  /* -------------------------------------------- */
  /*  Hover Preview Tooltip (FA Tiles & Tokens)   */
  /* -------------------------------------------- */

  _scheduleHoverPreview(card, entry) {
    this._hideHoverPreview();
    this._hoverTimer = setTimeout(() => {
      if (!card.isConnected || this.minimized) return;
      this._showHoverPreview(card, entry);
    }, 220);
  }

  _showHoverPreview(card, entry) {
    this._hideHoverPreview();
    const preview = document.createElement("div");
    preview.className = "pp-hover-preview";
    const esc = foundry.utils.escapeHTML;
    const hasStaticThumb = Boolean(entry.thumbnailUrl && !isVideoPath(entry.thumbnailUrl));
    const canPlayVideo = Boolean(entry.isVideo && (!entry.locked || entry.cachedLocalPath));
    const directVideoSrc = canPlayVideo
      ? (entry.cachedLocalPath || (entry.source === "local" ? entry.path : "") || entry._resolvedMediaUrl || "")
      : "";

    let mediaHtml;
    if (canPlayVideo) {
      mediaHtml = `<video ${directVideoSrc ? `src="${esc(directVideoSrc)}"` : ""} muted autoplay loop playsinline></video>`;
    } else if (hasStaticThumb) {
      mediaHtml = `<img src="${esc(entry.thumbnailUrl)}" alt="${esc(entry.name)}" />`;
    } else if (entry.isVideo) {
      mediaHtml = '<div class="pp-fa-card__video-placeholder"><i class="fa-solid fa-film"></i></div>';
    } else {
      const imgSrc = entry.cachedLocalPath || entry.path;
      mediaHtml = `<img src="${esc(imgSrc)}" alt="${esc(entry.name)}" />`;
    }

    preview.innerHTML = `
      <div class="pp-hover-preview__img-wrap">
        ${mediaHtml}
      </div>
      <div class="pp-hover-preview__meta">
        <strong>${esc(entry.name)}</strong>
        <span class="pp-hover-preview__sub">${esc(entry.sizeLabel)}${entry.folder ? ` · ${esc(entry.folder)}` : ""}</span>
      </div>
    `;
    document.body.appendChild(preview);
    this._hoverEl = preview;

    if (canPlayVideo) {
      const videoEl = preview.querySelector("video");
      if (videoEl) {
        videoEl.muted = true;
        videoEl.defaultMuted = true;
        if (directVideoSrc) {
          void videoEl.play?.().catch(() => {});
        } else {
          void faNexusBridge.resolveMediaUrl(entry).then((url) => {
            if (!url || this._hoverEl !== preview || !videoEl.isConnected) return;
            videoEl.src = url;
            try { videoEl.load(); } catch { /* ignore */ }
            void videoEl.play?.().catch(() => {});
          });
        }
      }
    }

    const cardRect = card.getBoundingClientRect();
    const pw = 230;
    const ph = 265;
    let left = cardRect.right + 12;
    if (left + pw > window.innerWidth - 12) {
      left = Math.max(12, cardRect.left - pw - 12);
    }
    let top = cardRect.top - 20;
    if (top + ph > window.innerHeight - 12) {
      top = Math.max(12, window.innerHeight - ph - 12);
    }
    preview.style.left = `${Math.round(left)}px`;
    preview.style.top = `${Math.round(top)}px`;
  }

  _hideHoverPreview() {
    clearTimeout(this._hoverTimer);
    this._hoverTimer = null;
    if (this._hoverEl) {
      const videoEl = this._hoverEl.querySelector("video");
      if (videoEl) {
        try {
          videoEl.pause();
          videoEl.removeAttribute("src");
          videoEl.load();
        } catch { /* ignore */ }
      }
      this._hoverEl.remove();
      this._hoverEl = null;
    }
  }

  /* -------------------------------------------- */
  /*  FA Placement & Live Footer Sync             */
  /* -------------------------------------------- */

  async _startFaPlacement(kind, entry, { sticky = false, pointerEvent = null } = {}) {
    this._hideHoverPreview();
    if (kind === "assets") {
      await faNexusBridge.placeAsset(entry, { sticky, pointerEvent });
      return;
    }
    if (this.faTokenPlaceMode === "token") {
      await faNexusBridge.placeTokenAsToken(entry, { sticky, pointerEvent });
    } else {
      await faNexusBridge.placeTokenAsTile(entry, { sticky, pointerEvent });
    }
  }

  _syncFooterState() {
    const root = this.element;
    if (!root) return;
    const isActive = Boolean(this.activeStampUuid || this.activeFaPlacement);
    const activeName = this.activeStampName || this.activeFaPlacement?.name || "";
    const stampState = root.querySelector(".pp-browser__stamp-state");
    if (!stampState) return;
    const esc = foundry.utils.escapeHTML;
    if (isActive) {
      stampState.innerHTML = `
        <strong>${esc(game.i18n.localize("PP_PREFABS.Browser.PlacementMode"))}:</strong>
        <span class="pp-stamp-active-name">${esc(activeName)}</span>
        <button type="button" class="pp-btn pp-btn--ghost pp-btn--xs" data-action="stopStamping">
          ${esc(game.i18n.localize("PP_PREFABS.Common.Stop"))}
        </button>
      `;
    } else {
      const hintKey = this.activeTab === "prefabs"
        ? "PP_PREFABS.Browser.ClickCardHint"
        : "PP_PREFABS.Browser.FaClickCardHint";
      stampState.innerHTML = `
        <strong>${esc(game.i18n.localize("PP_PREFABS.Browser.PlacementMode"))}:</strong>
        <span class="pp-muted">${esc(game.i18n.localize(hintKey))}</span>
      `;
    }

    // Also update active stamping highlight on prefab cards
    if (this.activeTab === "prefabs") {
      root.querySelectorAll(".pp-prefab-card").forEach((card) => {
        card.classList.toggle("is-stamping", Boolean(this.activeStampUuid && card.dataset.uuid === this.activeStampUuid));
      });
    }
  }

  /**
   * Filter rendered Prefab cards in-DOM while typing so search never steals input focus.
   */
  _applyLiveSearchFilter() {
    const q = this.searchQuery.trim().toLowerCase();
    const cards = this.element?.querySelectorAll(".pp-prefab-card") || [];
    let visibleCount = 0;
    for (const card of cards) {
      const hay = (card.dataset.search || "").toLowerCase();
      const show = !q || hay.includes(q);
      card.style.display = show ? "" : "none";
      if (show) visibleCount += 1;
    }
    const emptyEl = this.element?.querySelector(".pp-browser-empty-search");
    if (emptyEl) emptyEl.style.display = visibleCount === 0 && cards.length > 0 ? "" : "none";
  }

  /* -------------------------------------------- */
  /*  Action Handlers                             */
  /* -------------------------------------------- */

  static #onSwitchTab(_event, target) {
    const next = target.dataset.tab || "prefabs";
    if (next === this.activeTab) return;
    this._hideHoverPreview();
    this.activeTab = next;
    this.render({ force: false });
  }

  static #onOpenOriginalFaNexus() {
    window.faNexus?.open?.();
  }

  static #onNewInStudio() {
    game.modules.get(MODULE_ID)?.api?.openStudio();
  }

  static #onCaptureSelection() {
    game.modules.get(MODULE_ID)?.api?.captureCurrentSelection();
  }

  static #onOpenImportExport() {
    new ImportExportDialog().render({ force: true });
  }

  static #onSelectCategory(_event, target) {
    this.selectedCategory = target.dataset.category || "all";
    this.render({ force: false });
  }

  static #onTogglePrefabFavorites() {
    this.prefabFavoritesOnly = !this.prefabFavoritesOnly;
    this.render({ force: false });
  }

  static async #onToggleFavoritePrefab(event, target) {
    event.stopPropagation();
    const favKey = target.dataset.favKey || target.closest("[data-fav-key]")?.dataset.favKey;
    if (!favKey) return;
    await FavoritesStore.toggle("prefabs", favKey);
  }

  static async #onStampPrefab(event, target) {
    if (event.target.closest(".pp-card-actions") || event.target.closest(".pp-fav-btn")) return;
    const uuid = target.closest("[data-uuid]")?.dataset.uuid;
    if (!uuid) return;

    const loaded = await PrefabRepository.getBlueprint(uuid);
    if (!loaded) {
      ui.notifications.error(game.i18n.localize("PP_PREFABS.Errors.PrefabNotFound"));
      return;
    }

    await canvas.ppPrefabs?.startStamping(loaded.blueprint, { prefabUuid: uuid });
  }

  static async #onEditPrefab(_event, target) {
    const uuid = target.closest("[data-uuid]")?.dataset.uuid;
    if (!uuid) return;
    await game.modules.get(MODULE_ID)?.api?.openStudio({ prefabUuid: uuid });
  }

  static async #onDuplicatePrefab(_event, target) {
    const uuid = target.closest("[data-uuid]")?.dataset.uuid;
    if (!uuid) return;
    const saved = await PrefabRepository.duplicatePrefab(uuid);
    if (saved) {
      ui.notifications.info(
        game.i18n.format("PP_PREFABS.Browser.Duplicated", { name: saved.blueprint.name })
      );
    }
  }

  static async #onExportPrefab(_event, target) {
    const uuid = target.closest("[data-uuid]")?.dataset.uuid;
    if (!uuid) return;
    await exportPrefabsByUuid([uuid], { embedThumbnails: true });
  }

  static async #onCompendiumTransfer(_event, target) {
    const card = target.closest("[data-uuid]");
    const uuid = card?.dataset.uuid;
    if (!uuid) return;

    if (card.dataset.sourceType === "compendium" || card.dataset.sourceType === "builtin") {
      const saved = await PrefabRepository.importFromCompendium(uuid);
      if (saved) {
        ui.notifications.info(
          game.i18n.format("PP_PREFABS.Browser.ImportedFromCompendium", { name: saved.blueprint.name })
        );
      }
      return;
    }

    const packs = PrefabRepository.getWritableCompendiumPacks();
    if (!packs.length) {
      ui.notifications.warn(game.i18n.localize("PP_PREFABS.Errors.NoWritableCompendium"));
      return;
    }

    const optionsHtml = packs
      .map((p) => `<option value="${p.collection}">${foundry.utils.escapeHTML(p.metadata?.label || p.collection)}</option>`)
      .join("");

    const selectedPackId = await foundry.applications.api.DialogV2.prompt({
      window: { title: game.i18n.localize("PP_PREFABS.Browser.CopyToCompendiumTitle") },
      content: `
        <div class="pp-dialog-field">
          <label>${game.i18n.localize("PP_PREFABS.Browser.SelectCompendiumLabel")}</label>
          <select name="packId">${optionsHtml}</select>
        </div>
      `,
      ok: {
        label: game.i18n.localize("PP_PREFABS.Common.Copy"),
        callback: (_ev, button) => button.form?.elements?.packId?.value || null
      }
    });

    if (!selectedPackId) return;
    await PrefabRepository.copyToCompendium(uuid, selectedPackId);
    ui.notifications.info(game.i18n.localize("PP_PREFABS.Browser.CopiedToCompendium"));
  }

  static async #onDeletePrefab(_event, target) {
    const card = target.closest("[data-uuid]");
    const uuid = card?.dataset.uuid;
    const name = card?.dataset.name || "Prefab";
    if (!uuid) return;

    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize("PP_PREFABS.Browser.DeleteTitle") },
      content: `<p>${game.i18n.format("PP_PREFABS.Browser.DeleteBody", { name: foundry.utils.escapeHTML(name) })}</p>`
    });
    if (!confirmed) return;

    if (this.activeStampUuid === uuid) canvas.ppPrefabs?.ghostPreview?.stop();
    await PrefabRepository.deletePrefab(uuid);
  }

  static #onStopStamping() {
    canvas.ppPrefabs?.ghostPreview?.stop();
    faNexusBridge.cancelActivePlacement("user");
  }

  static #onToggleFaFolders() {
    this.faFoldersOpen = !this.faFoldersOpen;
    this.element?.querySelector(".pp-fa-layout")?.classList.toggle("is-folders-collapsed", !this.faFoldersOpen);
    this.element?.querySelector('[data-action="toggleFaFolders"]')?.classList.toggle("is-active", this.faFoldersOpen);
  }

  static #onToggleFaFavorites() {
    const kind = this.activeTab;
    if (kind !== "assets" && kind !== "tokens") return;
    this.faState[kind].favoritesOnly = !this.faState[kind].favoritesOnly;
    this._refreshFaHeaderCounts();
    this._renderFaFolderTree();
    this._rebuildFaGrid();
  }

  static #onToggleFaSticky(_event, target) {
    this.faStickyMode = !this.faStickyMode;
    target.classList.toggle("is-active", this.faStickyMode);
  }

  static #onToggleFaMainColor(_event, target) {
    this.faMainColorOnly = !this.faMainColorOnly;
    target.classList.toggle("is-active", this.faMainColorOnly);
    try { void game.settings.set(MODULE_ID, "faMainColorOnly", this.faMainColorOnly); } catch { /* ignore */ }
    this._rebuildFaGrid();
  }

  static #onToggleFaShowPremium(_event, target) {
    this.faShowLockedPremium = !this.faShowLockedPremium;
    target.classList.toggle("is-active", !this.faShowLockedPremium);
    try { void game.settings.set(MODULE_ID, "faShowLockedPremium", this.faShowLockedPremium); } catch { /* ignore */ }
    this._renderFaFolderTree();
    this._rebuildFaGrid();
  }

  static #onSetTokenPlaceMode(_event, target) {
    const mode = target.dataset.mode === "token" ? "token" : "tile";
    this.faTokenPlaceMode = mode;
    try { void game.settings.set(MODULE_ID, "faTokenPlaceMode", mode); } catch { /* ignore */ }
    this.element?.querySelectorAll('[data-action="setTokenPlaceMode"]').forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.mode === mode);
    });
  }

  static async #onOpenFaSources() {
    const kind = this.activeTab === "tokens" ? "tokens" : "assets";
    await faNexusBridge.openSourcesDialog(kind);
  }

  static async #onRefreshFaCatalog() {
    const kind = this.activeTab;
    if (kind !== "assets" && kind !== "tokens") return;
    await this._ensureFaCatalogLoaded(kind, { forceSync: true });
  }
}
