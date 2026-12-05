# Changelog

## 1.0.0

Complete Foundry VTT v14 release (verified on v14.370 with D&D 5e v6.1.1+, FA Nexus v0.6.2, Monk's Active Tile Triggers v14.01, and Tagger v1.6.0):

- **Unified 3-Tab Prefabs & FA Nexus Browser (`ApplicationV2`):**
  - Native Foundry v14 & D&D 5e Dark/Light styling combining **Prefabs**, **Tiles (FA)**, and **Tokens (FA)** in one window.
  - Borderless **Token-as-Tile** placement mode reusing FA Nexus's full Tool Options (Drop Shadows, HSBC, Scale, Rotation, Flip, Sticky, Scatter), plus folder tree, persistent Favorites, main-color variant filter, progressive batch rendering, image/video hover previews, and auto-minimize/restore during placement.
  - Optional bottom-left `#pp-prefabs-launcher` button replacing `#fa-nexus-launcher` and optional right-sidebar FA Layers tab hiding.
- **Hidden Workbench Studio:**
  - Dedicated player-invisible `[PP Prefab Studio]` scene with floating Topbar, Day/Night light toggle, `(0,0)` Anchor crosshair, focus-safe live Inventory & Integrity Inspector, cropped WebP thumbnail compositor (with hidden-trigger filtering & parallel asset loading), F5 session recovery, and multi-GM lock.
- **Single-Pass Placement, Transform & Remapping Engine:**
  - Supports Tiles (incl. v14 overhead roofs & occlusion), Walls/Doors, AmbientLights, AmbientSounds, Tokens (with automatic Compendium Actor lookup/import), and Regions (all 10 Foundry v14 shape types).
  - Exact 2D matrix transforms (Scale → Flip H/V → Rotate → Translate) across center- and non-center-anchored v14 Tiles, non-square Tokens, directional Lights/Cones/Lines, one-way Walls/Door swings, and MATT world-coordinate locations.
  - Automatic internal UUID, MATT shorthand (incl. JSON-stringified entities/locations), relative coordinate, and per-instance **Tagger** tag scoping (`{{pp-tag:...}}`).
- **Canvas Manipulation, Placeable HUD & Smart Member Guard:**
  - `PrefabsLayer` with live Ghost-Preview multi-stamping, marquee multi-selection, cross-scene `Ctrl+C`/`Ctrl+V` clipboard at cursor, and native Right-Click `InstanceHUD` (Rotate, Flip H/V, Lock, Duplicate, orientation-preserving Save-Back, Unlink, Delete).
  - Linked member protection that seamlessly permits door toggling, MATT runtime spatial automation, Foundry Undo (`Ctrl+Z`), and independent per-Token unlocking for live gameplay.
- **Built-in Showcase Prefab & Localization:**
  - Ships with permanent showcase prefab **"Kleines Östliches Haus (2 Etagen)"** (`examples/builtin-prefabs.pp-prefab.json`).
  - Full German (`de`) and English (`en`) localization including localized default categories.
