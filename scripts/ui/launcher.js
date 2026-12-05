import { FaNexusBridge } from "../integrations/fa-nexus-bridge.js";
import { getSetting } from "../settings.js";

const LAUNCHER_ID = "pp-prefabs-launcher";

let launcherCallbacks = { onOpenBrowser: null, onOpenStudio: null };
let hooksInstalled = false;

/**
 * Apply body classes that hide the original FA Nexus launcher button and/or
 * FA Nexus's right-sidebar Layer Manager tab according to client settings.
 */
export function syncFaNexusUiOverrides() {
  if (!globalThis.document?.body || !game?.user?.isGM) return;
  const faActive = FaNexusBridge.isActive();
  const replaceLauncher = Boolean(getSetting("replaceFaNexusLauncher"));
  const hideLayers = Boolean(getSetting("hideFaNexusLayersTab"));

  document.body.classList.toggle("pp-replace-fa-launcher", faActive && replaceLauncher);
  document.body.classList.toggle("pp-hide-fa-layers", faActive && hideLayers);
}

/**
 * Ensure our native Foundry/D&D-5e-styled bottom-left launcher button is mounted
 * right above `#players` (replacing `#fa-nexus-launcher` when enabled).
 */
export function ensureLauncherButton() {
  if (!globalThis.document?.body || !game?.user?.isGM) return null;

  syncFaNexusUiOverrides();

  const shouldShow = Boolean(getSetting("replaceFaNexusLauncher"));
  const existing = document.getElementById(LAUNCHER_ID);

  if (!shouldShow) {
    existing?.remove();
    return null;
  }

  const players = document.getElementById("players");
  if (!players || !players.parentElement) return null;

  if (existing) {
    // Keep it positioned cleanly directly before #players
    if (existing.nextElementSibling !== players) {
      players.parentElement.insertBefore(existing, players);
    }
    return existing;
  }

  const faActive = FaNexusBridge.isActive();
  const label = game.i18n.localize(faActive ? "PP_PREFABS.Launcher.Label" : "PP_PREFABS.Launcher.LabelNoFa");
  const tooltip = game.i18n.localize("PP_PREFABS.Launcher.Tooltip");

  const wrapper = document.createElement("div");
  wrapper.id = LAUNCHER_ID;
  wrapper.className = "pp-launcher";
  wrapper.innerHTML = `
    <button
      type="button"
      class="pp-launcher__btn ui-control"
      data-tooltip
      aria-label="${foundry.utils.escapeHTML(tooltip)}"
    >
      <span class="pp-launcher__icon pp-icon-blueprint-pen" aria-hidden="true"></span>
      <span class="pp-launcher__label">${foundry.utils.escapeHTML(label)}</span>
    </button>
  `;

  const btn = wrapper.querySelector(".pp-launcher__btn");
  btn?.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    launcherCallbacks.onOpenBrowser?.();
  });
  btn?.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    launcherCallbacks.onOpenStudio?.();
  });

  players.parentElement.insertBefore(wrapper, players);
  return wrapper;
}

/**
 * Initialize the bottom-left launcher lifecycle hooks (call once on Foundry `ready`).
 */
export function initializeLauncher({ onOpenBrowser, onOpenStudio } = {}) {
  launcherCallbacks = { onOpenBrowser, onOpenStudio };
  ensureLauncherButton();

  if (hooksInstalled) return;
  hooksInstalled = true;

  Hooks.on("renderPlayerList", () => {
    ensureLauncherButton();
  });

  Hooks.on("ppPrefabsLauncherSettingChanged", () => {
    ensureLauncherButton();
  });

  // Also ensure launcher stays cleanly synced if FA Nexus toggles its floating mode
  Hooks.on("updateSetting", (setting) => {
    if (setting?.namespace === "fa-nexus" && setting?.key === "floatingLauncher") {
      setTimeout(() => ensureLauncherButton(), 60);
    }
  });
}
