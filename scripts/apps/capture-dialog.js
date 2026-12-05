import { DEFAULT_CATEGORIES, MODULE_ID, PLACEABLE_COLLECTIONS, localizeCategory } from "../constants.js";
import { resolveTargetLevel } from "../core/placement-engine.js";
import { normalizeTags } from "../core/schema.js";
import { computeAutoAnchor, serializeSelection } from "../core/serializer.js";
import { captureCanvasThumbnail } from "../core/thumbnail-capture.js";
import { computeDocumentBounds } from "../core/transform.js";
import { PrefabRepository } from "../storage/repository.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Preview & configuration dialog opened after marquee capture or "Create from Selection".
 * Lets the GM filter placeable types, set metadata & anchor mode, inspect MATT/FA Nexus links,
 * and either save directly or jump straight into the Studio to refine.
 */
export class CaptureDialog extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "pp-prefabs-capture-dialog",
    classes: ["pp-prefabs-app", "pp-prefabs-capture-dialog", "dnd5e2"],
    tag: "form",
    position: {
      width: 480,
      height: "auto"
    },
    window: {
      title: "PP_PREFABS.Capture.DialogTitle",
      icon: "fa-solid fa-vector-square",
      resizable: false
    },
    actions: {
      openInStudio: CaptureDialog.#onOpenInStudio,
      saveDirect: CaptureDialog.#onSaveDirect,
      cancelDialog: CaptureDialog.#onCancel
    }
  };

  static PARTS = {
    main: {
      template: `modules/${MODULE_ID}/templates/capture-dialog.hbs`
    }
  };

  constructor({ scene, selection }, options = {}) {
    super(options);
    this.scene = scene || canvas.scene;
    this.rawSelection = selection;
    this.enabledTypes = new Set(
      PLACEABLE_COLLECTIONS
        .filter(({ key }) => (selection[key]?.length || 0) > 0)
        .map(({ key }) => key)
    );
    this.formState = {
      name: game.i18n.localize("PP_PREFABS.Capture.DefaultName"),
      category: DEFAULT_CATEGORIES[0],
      tags: "",
      description: "",
      anchorMode: "center"
    };
  }

  _getFilteredSelection() {
    const out = {};
    for (const { key } of PLACEABLE_COLLECTIONS) {
      out[key] = this.enabledTypes.has(key) ? (this.rawSelection[key] || []) : [];
    }
    return out;
  }

  _computeSelectedAnchor(selection) {
    const gridSize = this.scene?.grid?.size || 100;
    if (this.formState.anchorMode === "topLeft") {
      const pseudo = {};
      for (const { key } of PLACEABLE_COLLECTIONS) {
        pseudo[key] = (selection[key] || []).map((d) => ({ data: d.toObject() }));
      }
      const b = computeDocumentBounds(pseudo, gridSize);
      return {
        x: Math.round(b.minX / gridSize) * gridSize,
        y: Math.round(b.minY / gridSize) * gridSize
      };
    }
    return computeAutoAnchor(selection, gridSize, true);
  }

  _buildCurrentSerialization() {
    const selection = this._getFilteredSelection();
    const level = resolveTargetLevel(this.scene);
    const baseElevation = Number(level?.elevation?.bottom) || 0;
    const anchor = this._computeSelectedAnchor(selection);

    return serializeSelection({
      scene: this.scene,
      selection,
      anchor,
      baseElevation,
      meta: {
        name: this.formState.name,
        category: this.formState.category,
        tags: normalizeTags(this.formState.tags),
        description: this.formState.description
      }
    });
  }

  async _prepareContext() {
    const existingEntries = await PrefabRepository.listAll();
    const categories = PrefabRepository.collectCategories(existingEntries);
    const categoryOptions = categories.map((c) => ({ value: c, label: localizeCategory(c) }));
    const analysis = this._buildCurrentSerialization();

    const typeChips = PLACEABLE_COLLECTIONS.map(({ key }) => {
      const count = this.rawSelection[key]?.length || 0;
      return {
        key,
        label: game.i18n.localize(`PP_PREFABS.Types.${key.charAt(0).toUpperCase() + key.slice(1)}`),
        count,
        checked: this.enabledTypes.has(key),
        disabled: count === 0
      };
    });

    const integrityItems = analysis.integrityReport.items.map((item) => ({
      level: item.level,
      icon: item.level === "ok"
        ? "fa-solid fa-circle-check"
        : (item.level === "warn" ? "fa-solid fa-triangle-exclamation" : "fa-solid fa-circle-info"),
      text: game.i18n.format(item.key, item.data)
    }));

    return {
      ...this.formState,
      categories,
      categoryOptions,
      typeChips,
      totalSelected: analysis.blueprint.stats.total,
      integrityItems
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;
    if (!root) return;

    root.querySelector('input[name="name"]')?.addEventListener("input", (ev) => {
      this.formState.name = ev.currentTarget.value;
    });
    root.querySelector('select[name="category"]')?.addEventListener("change", (ev) => {
      this.formState.category = ev.currentTarget.value;
    });
    root.querySelector('input[name="tags"]')?.addEventListener("input", (ev) => {
      this.formState.tags = ev.currentTarget.value;
    });
    root.querySelector('textarea[name="description"]')?.addEventListener("input", (ev) => {
      this.formState.description = ev.currentTarget.value;
    });
    root.querySelector('select[name="anchorMode"]')?.addEventListener("change", (ev) => {
      this.formState.anchorMode = ev.currentTarget.value;
    });

    root.querySelectorAll('input[name="typeToggle"]').forEach((checkbox) => {
      checkbox.addEventListener("change", (ev) => {
        const key = ev.currentTarget.value;
        if (ev.currentTarget.checked) this.enabledTypes.add(key);
        else this.enabledTypes.delete(key);
        this.render({ force: false });
      });
    });
  }

  static async #onSaveDirect() {
    const analysis = this._buildCurrentSerialization();
    if (analysis.blueprint.stats.total === 0) {
      ui.notifications.warn(game.i18n.localize("PP_PREFABS.Studio.CannotSaveEmpty"));
      return;
    }

    const worldBounds = {
      minX: analysis.blueprint.bounds.minX + analysis.anchor.x,
      minY: analysis.blueprint.bounds.minY + analysis.anchor.y,
      maxX: analysis.blueprint.bounds.maxX + analysis.anchor.x,
      maxY: analysis.blueprint.bounds.maxY + analysis.anchor.y,
      width: analysis.blueprint.bounds.width,
      height: analysis.blueprint.bounds.height
    };

    const thumb = await captureCanvasThumbnail({
      bounds: worldBounds,
      prefabId: analysis.blueprint.id,
      scene: this.scene,
      selection: this._getFilteredSelection()
    });
    if (thumb) analysis.blueprint.thumbnail = thumb;

    const saved = await PrefabRepository.saveWorldPrefab(analysis.blueprint);
    ui.notifications.info(
      game.i18n.format("PP_PREFABS.Studio.SavedSuccess", { name: saved.blueprint.name })
    );
    await this.close();
  }

  static async #onOpenInStudio() {
    const analysis = this._buildCurrentSerialization();
    if (analysis.blueprint.stats.total === 0) {
      ui.notifications.warn(game.i18n.localize("PP_PREFABS.Studio.CannotSaveEmpty"));
      return;
    }
    await this.close();
    await game.modules.get(MODULE_ID)?.api?.openStudio({
      initialBlueprint: analysis.blueprint,
      mode: "create"
    });
  }

  static #onCancel() {
    this.close();
  }
}
