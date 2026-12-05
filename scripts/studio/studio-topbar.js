import { MODULE_ID } from "../constants.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Floating top-center Studio banner shown while the GM is inside the hidden Workbench scene.
 */
export class StudioTopbar extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "pp-prefabs-studio-topbar",
    classes: ["pp-prefabs-studio-topbar"],
    tag: "section",
    window: {
      frame: false,
      positioned: false
    },
    actions: {
      pickAnchor: StudioTopbar.#onPickAnchor,
      centerAnchor: StudioTopbar.#onCenterAnchor,
      toggleDarkness: StudioTopbar.#onToggleDarkness,
      captureThumb: StudioTopbar.#onCaptureThumb,
      toggleInspector: StudioTopbar.#onToggleInspector,
      cancelStudio: StudioTopbar.#onCancelStudio,
      saveStudio: StudioTopbar.#onSaveStudio
    }
  };

  static PARTS = {
    main: {
      template: `modules/${MODULE_ID}/templates/studio-topbar.hbs`
    }
  };

  constructor(studioManager, options = {}) {
    super(options);
    this.studio = studioManager;
  }

  async _prepareContext() {
    const draft = this.studio.draft;
    const activeScene = game.scenes.active;
    const darkPreview = Boolean(this.studio.darkPreview);
    return {
      name: draft?.name || "",
      activeSceneName: activeScene?.name || game.i18n.localize("PP_PREFABS.Studio.NoActiveScene"),
      darkPreview,
      inspectorOpen: Boolean(this.studio.inspector?.rendered),
      pickingAnchor: Boolean(this.studio.overlay?._pickingAnchor),
      dirty: Boolean(this.studio.dirty)
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const nameInput = this.element?.querySelector('input[name="prefabName"]');
    if (nameInput) {
      nameInput.addEventListener("input", (ev) => {
        this.studio.updateDraftField("name", ev.currentTarget.value);
      });
    }
  }

  static #onPickAnchor() {
    this.studio.startAnchorPick();
  }

  static #onCenterAnchor() {
    this.studio.centerAnchorOnContent();
  }

  static async #onToggleDarkness() {
    await this.studio.toggleDarkPreview();
  }

  static async #onCaptureThumb() {
    await this.studio.captureManualThumbnail();
  }

  static #onToggleInspector() {
    this.studio.toggleInspector();
  }

  static async #onCancelStudio() {
    await this.studio.cancelStudio();
  }

  static async #onSaveStudio() {
    await this.studio.saveStudio();
  }
}
