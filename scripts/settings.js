import { MODULE_ID } from "./constants.js";

export function registerSettings() {
  game.settings.register(MODULE_ID, "scaleToTargetGrid", {
    name: "PP_PREFABS.Settings.ScaleToTargetGrid.Name",
    hint: "PP_PREFABS.Settings.ScaleToTargetGrid.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, "defaultSnapMode", {
    name: "PP_PREFABS.Settings.DefaultSnapMode.Name",
    hint: "PP_PREFABS.Settings.DefaultSnapMode.Hint",
    scope: "client",
    config: true,
    type: String,
    choices: {
      half: "PP_PREFABS.SnapMode.Half",
      grid: "PP_PREFABS.SnapMode.Grid",
      center: "PP_PREFABS.SnapMode.Center",
      free: "PP_PREFABS.SnapMode.Free"
    },
    default: "half"
  });

  game.settings.register(MODULE_ID, "minimizeBrowserOnStamp", {
    name: "PP_PREFABS.Settings.MinimizeBrowserOnStamp.Name",
    hint: "PP_PREFABS.Settings.MinimizeBrowserOnStamp.Hint",
    scope: "client",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, "replaceFaNexusLauncher", {
    name: "PP_PREFABS.Settings.ReplaceFaNexusLauncher.Name",
    hint: "PP_PREFABS.Settings.ReplaceFaNexusLauncher.Hint",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => {
      Hooks.callAll("ppPrefabsLauncherSettingChanged");
    }
  });

  game.settings.register(MODULE_ID, "hideFaNexusLayersTab", {
    name: "PP_PREFABS.Settings.HideFaNexusLayersTab.Name",
    hint: "PP_PREFABS.Settings.HideFaNexusLayersTab.Hint",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => {
      Hooks.callAll("ppPrefabsLauncherSettingChanged");
    }
  });

  game.settings.register(MODULE_ID, "rotateFaNexusShadows", {
    name: "PP_PREFABS.Settings.RotateFaNexusShadows.Name",
    hint: "PP_PREFABS.Settings.RotateFaNexusShadows.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });

  game.settings.register(MODULE_ID, "hideJournalFolder", {
    name: "PP_PREFABS.Settings.HideJournalFolder.Name",
    hint: "PP_PREFABS.Settings.HideJournalFolder.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => {
      ui.journal?.render?.();
    }
  });

  game.settings.register(MODULE_ID, "showStudioInDirectory", {
    name: "PP_PREFABS.Settings.ShowStudioInDirectory.Name",
    hint: "PP_PREFABS.Settings.ShowStudioInDirectory.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
    onChange: () => {
      ui.scenes?.render?.();
    }
  });

  game.settings.register(MODULE_ID, "customThumbnailDir", {
    name: "PP_PREFABS.Settings.CustomThumbnailDir.Name",
    hint: "PP_PREFABS.Settings.CustomThumbnailDir.Hint",
    scope: "world",
    config: true,
    type: String,
    default: ""
  });

  // Internal client UI state settings (hidden from config menu)
  game.settings.register(MODULE_ID, "favorites", {
    scope: "client",
    config: false,
    type: Object,
    default: { prefabs: [], assets: [], tokens: [] }
  });

  game.settings.register(MODULE_ID, "faBrowserThumbSize", {
    scope: "client",
    config: false,
    type: Number,
    default: 84
  });

  game.settings.register(MODULE_ID, "faTokenPlaceMode", {
    scope: "client",
    config: false,
    type: String,
    default: "tile"
  });

  game.settings.register(MODULE_ID, "faShowLockedPremium", {
    scope: "client",
    config: false,
    type: Boolean,
    default: false
  });

  game.settings.register(MODULE_ID, "faMainColorOnly", {
    scope: "client",
    config: false,
    type: Boolean,
    default: false
  });
}

export function getSetting(key) {
  return game.settings.get(MODULE_ID, key);
}
