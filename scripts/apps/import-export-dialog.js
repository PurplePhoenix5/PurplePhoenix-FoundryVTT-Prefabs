import { MODULE_ID, localizeCategory } from "../constants.js";
import {
  exportPrefabsByUuid,
  importPrefabsFromJson,
  parseImportJson
} from "../storage/import-export.js";
import { PrefabRepository } from "../storage/repository.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * ApplicationV2 dialog for exporting selected/all Prefabs to `.pp-prefab.json`
 * and importing Prefab JSON files into the World library.
 */
export class ImportExportDialog extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "pp-prefabs-import-export",
    classes: ["pp-prefabs-app", "pp-prefabs-import-export", "dnd5e2"],
    tag: "section",
    position: {
      width: 520,
      height: "auto"
    },
    window: {
      title: "PP_PREFABS.ImportExport.Title",
      icon: "fa-solid fa-file-arrow-up",
      resizable: false
    },
    actions: {
      selectAllExport: ImportExportDialog.#onSelectAllExport,
      selectNoneExport: ImportExportDialog.#onSelectNoneExport,
      runExport: ImportExportDialog.#onRunExport,
      runImport: ImportExportDialog.#onRunImport
    }
  };

  static PARTS = {
    main: {
      template: `modules/${MODULE_ID}/templates/import-export-dialog.hbs`
    }
  };

  constructor(options = {}) {
    super(options);
    this.selectedExportUuids = new Set();
    this.embedThumbnails = true;
    this.overwriteExisting = false;
    this.rawImportText = "";
    this.importPreview = null;
    this._initializedSelection = false;
  }

  async _prepareContext() {
    const entries = await PrefabRepository.listAll();
    const worldEntries = entries.filter((e) => e.sourceType === "world");

    if (!this._initializedSelection) {
      for (const e of worldEntries) this.selectedExportUuids.add(e.uuid);
      this._initializedSelection = true;
    }

    return {
      worldEntries: worldEntries.map((e) => ({
        uuid: e.uuid,
        name: e.meta.name,
        category: localizeCategory(e.meta.category),
        total: e.meta.stats?.total || 0,
        checked: this.selectedExportUuids.has(e.uuid)
      })),
      hasWorldEntries: worldEntries.length > 0,
      embedThumbnails: this.embedThumbnails,
      overwriteExisting: this.overwriteExisting,
      importPreview: this.importPreview
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;
    if (!root) return;

    root.querySelectorAll('input[name="exportUuid"]').forEach((cb) => {
      cb.addEventListener("change", (ev) => {
        if (ev.currentTarget.checked) this.selectedExportUuids.add(ev.currentTarget.value);
        else this.selectedExportUuids.delete(ev.currentTarget.value);
      });
    });

    root.querySelector('input[name="embedThumbnails"]')?.addEventListener("change", (ev) => {
      this.embedThumbnails = ev.currentTarget.checked;
    });

    root.querySelector('input[name="overwriteExisting"]')?.addEventListener("change", (ev) => {
      this.overwriteExisting = ev.currentTarget.checked;
    });

    root.querySelector('input[name="importFile"]')?.addEventListener("change", async (ev) => {
      const file = ev.currentTarget.files?.[0];
      if (!file) return;
      this.rawImportText = await file.text();
      this.importPreview = parseImportJson(this.rawImportText);
      this.render({ force: false });
    });
  }

  static #onSelectAllExport() {
    this.element?.querySelectorAll('input[name="exportUuid"]').forEach((cb) => {
      cb.checked = true;
      this.selectedExportUuids.add(cb.value);
    });
  }

  static #onSelectNoneExport() {
    this.element?.querySelectorAll('input[name="exportUuid"]').forEach((cb) => {
      cb.checked = false;
      this.selectedExportUuids.delete(cb.value);
    });
  }

  static async #onRunExport() {
    const uuids = Array.from(this.selectedExportUuids);
    if (!uuids.length) {
      ui.notifications.warn(game.i18n.localize("PP_PREFABS.Errors.NothingToExport"));
      return;
    }
    await exportPrefabsByUuid(uuids, { embedThumbnails: this.embedThumbnails });
    ui.notifications.info(
      game.i18n.format("PP_PREFABS.ImportExport.ExportDone", { count: uuids.length })
    );
  }

  static async #onRunImport() {
    if (!this.rawImportText) {
      ui.notifications.warn(game.i18n.localize("PP_PREFABS.ImportExport.NoFileSelected"));
      return;
    }
    const result = await importPrefabsFromJson(this.rawImportText, {
      overwriteExisting: this.overwriteExisting
    });
    if (result.errors.length) {
      ui.notifications.error(result.errors.join("\n"));
    }
    if (result.warnings.length) {
      ui.notifications.warn(result.warnings.slice(0, 4).join("\n"));
    }
    if (result.imported.length) {
      ui.notifications.info(
        game.i18n.format("PP_PREFABS.ImportExport.ImportDone", { count: result.imported.length })
      );
      await this.close();
    }
  }
}
