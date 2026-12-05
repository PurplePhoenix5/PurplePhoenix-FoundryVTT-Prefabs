import { MODULE_ID, localizeCategory } from "../constants.js";
import { PrefabRepository } from "../storage/repository.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Live right-side Studio Inspector showing real-time object counts, bounding box,
 * automatic MATT / FA Nexus / Actor integrity checks, and metadata inputs.
 */
export class StudioInspector extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "pp-prefabs-studio-inspector",
    classes: ["pp-prefabs-app", "pp-prefabs-studio-inspector", "dnd5e2"],
    tag: "aside",
    position: {
      width: 300,
      height: "auto"
    },
    window: {
      title: "PP_PREFABS.Studio.InspectorTitle",
      icon: "fa-solid fa-clipboard-list",
      resizable: false,
      minimizable: true
    }
  };

  static PARTS = {
    main: {
      template: `modules/${MODULE_ID}/templates/studio-inspector.hbs`
    }
  };

  constructor(studioManager, options = {}) {
    super(options);
    this.studio = studioManager;
    this._cachedCategories = null;
    this._pendingAnalysis = null;
  }

  /** @override */
  async _onClose(options) {
    this._cachedCategories = null;
    this._pendingAnalysis = null;
    return super._onClose(options);
  }

  _formatIntegrityItems(integrityReport) {
    return (integrityReport?.items || []).map((item) => ({
      level: item.level,
      icon: item.level === "ok"
        ? "fa-solid fa-circle-check"
        : (item.level === "warn" ? "fa-solid fa-triangle-exclamation" : "fa-solid fa-circle-info"),
      text: game.i18n.format(item.key, item.data)
    }));
  }

  /**
   * Update live inventory counts, bounds, and integrity checks directly in the DOM without
   * replacing form elements, so typing inside inputs/textareas never loses focus or cursor state.
   */
  refreshFromAnalysis(analysis) {
    if (!this.rendered || !this.element) return;
    const root = this.element;
    const stats = analysis.blueprint.stats;
    const gridSize = canvas?.scene?.grid?.size || 100;
    const bounds = analysis.blueprint.bounds;
    const gridCols = Math.max(0, Math.round((bounds.width / gridSize) * 10) / 10);
    const gridRows = Math.max(0, Math.round((bounds.height / gridSize) * 10) / 10);

    const setStat = (key, val) => {
      const el = root.querySelector(`[data-stat="${key}"]`);
      if (el) el.textContent = String(val);
    };
    const totalEl = root.querySelector('[data-stat="total"]');
    if (totalEl) {
      totalEl.textContent = `${stats.total} ${game.i18n.localize("PP_PREFABS.Common.Objects")}`;
    }
    setStat("tiles", stats.tiles);
    setStat("walls", stats.walls);
    setStat("lights", stats.lights);
    setStat("sounds", stats.sounds);
    setStat("tokens", stats.tokens);
    setStat("regions", stats.regions);

    const boundsEl = root.querySelector('[data-meta="bounds"]');
    if (boundsEl) {
      boundsEl.textContent = `${game.i18n.localize("PP_PREFABS.Studio.Bounds")}: ${gridCols} × ${gridRows}`;
    }
    const anchorEl = root.querySelector('[data-meta="anchor"]');
    if (anchorEl) {
      anchorEl.textContent = `(0,0) = ${analysis.anchor.x}, ${analysis.anchor.y}`;
    }

    const listEl = root.querySelector(".pp-integrity-list");
    if (listEl) {
      const esc = foundry.utils.escapeHTML;
      const items = this._formatIntegrityItems(analysis.integrityReport);
      listEl.innerHTML = items.map((it) => `
        <li class="pp-integrity-item is-${esc(it.level)}">
          <i class="${esc(it.icon)}"></i>
          <span>${esc(it.text)}</span>
        </li>
      `).join("");
    }
  }

  async _prepareContext() {
    const analysis = this._pendingAnalysis || this.studio.analyzeCurrentStudio();
    this._pendingAnalysis = null;

    const draft = this.studio.draft || {};
    if (!this._cachedCategories) {
      const existingEntries = await PrefabRepository.listAll();
      this._cachedCategories = PrefabRepository.collectCategories(existingEntries);
    }
    const categories = [...this._cachedCategories];
    if (draft.category && !categories.includes(draft.category)) {
      categories.push(draft.category);
    }
    const categoryOptions = categories.map((c) => ({ value: c, label: localizeCategory(c) }));

    const gridSize = canvas?.scene?.grid?.size || 100;
    const bounds = analysis.blueprint.bounds;
    const gridCols = Math.max(0, Math.round((bounds.width / gridSize) * 10) / 10);
    const gridRows = Math.max(0, Math.round((bounds.height / gridSize) * 10) / 10);
    const integrityItems = this._formatIntegrityItems(analysis.integrityReport);

    return {
      stats: analysis.blueprint.stats,
      gridCols,
      gridRows,
      anchor: analysis.anchor,
      integrityItems,
      category: draft.category || categories[categories.length - 1],
      categories,
      categoryOptions,
      customCategory: draft._pendingCustomCategory || "",
      tagsText: Array.isArray(draft.tags) ? draft.tags.join(", ") : String(draft.tags || ""),
      description: draft.description || "",
      defaultSnap: draft.defaultSnap || "half",
      thumbnail: draft.thumbnail || "",
      snapModes: [
        { value: "half", label: game.i18n.localize("PP_PREFABS.SnapMode.Half") },
        { value: "grid", label: game.i18n.localize("PP_PREFABS.SnapMode.Grid") },
        { value: "center", label: game.i18n.localize("PP_PREFABS.SnapMode.Center") },
        { value: "free", label: game.i18n.localize("PP_PREFABS.SnapMode.Free") }
      ]
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;
    if (!root) return;

    root.querySelector('select[name="category"]')?.addEventListener("change", (ev) => {
      if (this.studio.draft) delete this.studio.draft._pendingCustomCategory;
      this.studio.updateDraftField("category", ev.currentTarget.value);
    });
    const customCatInput = root.querySelector('input[name="customCategory"]');
    customCatInput?.addEventListener("input", (ev) => {
      if (!this.studio.draft) return;
      this.studio.draft._pendingCustomCategory = ev.currentTarget.value;
      this.studio.dirty = true;
    });
    customCatInput?.addEventListener("change", (ev) => {
      const val = ev.currentTarget.value.trim();
      if (val) {
        if (this.studio.draft) delete this.studio.draft._pendingCustomCategory;
        if (this._cachedCategories && !this._cachedCategories.includes(val)) {
          this._cachedCategories.push(val);
        }
        this.studio.updateDraftField("category", val);
        this.render({ force: false });
      }
    });
    root.querySelector('input[name="tags"]')?.addEventListener("input", (ev) => {
      this.studio.updateDraftField("tags", ev.currentTarget.value);
    });
    root.querySelector('textarea[name="description"]')?.addEventListener("input", (ev) => {
      this.studio.updateDraftField("description", ev.currentTarget.value);
    });
    root.querySelector('select[name="defaultSnap"]')?.addEventListener("change", (ev) => {
      this.studio.updateDraftField("defaultSnap", ev.currentTarget.value);
    });
  }
}
