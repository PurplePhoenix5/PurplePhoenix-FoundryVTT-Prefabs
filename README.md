# PurplePhoenix Prefabs (`pp-prefabs`)

Beginner-friendly, deep **Prefab & Blueprint Studio** and unified **Prefabs & FA Nexus Browser** for **Foundry VTT v14** (verified on v14.370, D&D 5e v6.1+ / 2024 5.5e).

Bundle **Tiles** (including v14 overhead roofs & occlusion + FA Nexus assets), **Walls, Windows & Doors**, **AmbientLights**, **AmbientSounds**, **Tokens** (with automatic Compendium Actor resolution), and **Regions** (all 10 Foundry v14 shape types + **Monk's Active Tile Triggers**) into reusable visual prefabs.

## Key Features

- **Unified 3-Tab Browser (`Prefabs`, `Tiles (FA)`, `Tokens (FA)`):**
  - Native Foundry v14 / D&D 5e Dark & Light theme design with persistent **Favorites** across all three tabs, collapsible FA folder tree, progressive lazy-loaded grid, main-color variant filter, thumbnail size slider, and enlarged image/video hover previews.
  - **Borderless Token-as-Tile Placement:** Place Forgotten Adventures Tokens directly as borderless Tiles (with full FA Nexus Drop Shadow, HSBC, Flip, Scale, Rotation, Sticky & Scatter Tool Options) or as regular Foundry Tokens.
  - **Auto-Minimize on Placement:** Automatically minimizes the Browser while stamping Prefabs, Tiles, or Tokens and restores it once finished or cancelled.
  - **Clean Bottom-Left Launcher:** Optional native `#pp-prefabs-launcher` button above the player list (Left-click: Browser, Right-click: New in Studio) that replaces `#fa-nexus-launcher` and optionally hides the FA Nexus right-sidebar Layers tab.
- **Dedicated "Prefabs" Scene Controls Tab:** Select/Manipulate Instances, Marquee Area Capture, Open Browser, and New Prefab in Studio.
- **Hidden Workbench Studio:** Builds & edits prefabs on a real, player-invisible Foundry Scene (`[PP Prefab Studio]`) so native tools, **FA Nexus**, **Tagger**, and **Monk's Active Tile Triggers (MATT)** work seamlessly without ever pulling players off the active scene. Includes floating Topbar, Day/Night preview toggle, clickable `(0,0)` Anchor crosshair, focus-safe live Inspector with Integrity Checks, automatic WebP thumbnail capture, and F5 session recovery.
- **Deep MATT v14, Tagger & Native UUID Remapping:**
  - Automatically converts internal `Scene.<id>.<Type>.<id>` UUIDs, `RegionBehavior` UUIDs, MATT shorthands (including JSON-encoded entity/location strings), MATT relative coordinates (`__ppRelCoord`), `Region.attachment.token`, and FA Nexus path wall IDs into portable placeholders.
  - **Automatic Tagger Instance Scoping (`{{pp-tag:...}}`):** Detects internal Tagger tags and assigns unique per-instance suffixes (`-pp<6-alnum>`) on placement/duplication so multiple copies of the same building or trap never cross-trigger.
- **Smart Member Guard & Whole-Instance Manipulation:**
  - Move, rotate around anchor, flip H/V, lock/unlock, duplicate, cross-scene copy/paste (`Ctrl+C`/`Ctrl+V` at cursor), save changes back to blueprint (preserving canonical orientation), unlink, or delete entire placed prefabs via the native **Right-Click Placeable HUD**.
  - Linked components stay protected on their native layers while **Doors** remain openable and **Tokens** can be unlocked individually via TokenHUD at any time for active combat/movement without stretching the prefab bounds.
- **Built-in Showcase Prefab:** Ships with **"Kleines Östliches Haus (2 Etagen)"** ready to stamp out of the box (2 floors, 42 walls/windows/doors, warm lights, 3 auto-resolved D&D 2024 SRD Commoners, MATT+Tagger master door lock switch, and bidirectional interior/exterior stairs accurate under any rotation or flip).
- **Languages:** Deutsch (`de`) & English (`en`).

## Recommended Modules (Optional)

| Module | Integration |
| --- | --- |
| **FA Nexus** (`fa-nexus`) | Adds `Tiles (FA)` and `Tokens (FA)` tabs to the Browser (with borderless Token-as-Tile placement, full FA Tool Options, Favorites, and optional bottom-left launcher replacement). |
| **Monk's Active Tile Triggers** (`monks-active-tiles`) | Automatic internal UUID, shorthand, and relative coordinate remapping on save, placement, duplication, and post-placement move/rotate/flip. |
| **Tagger** (`tagger`) | Automatic per-instance tag scoping (`{{pp-tag:...}}`) so multiple copies of interactive prefabs never cross-trigger. |

## Quick Shortcuts (Prefabs Layer)

- **Stamping:** `Q` / `E` rotate ±90° · `Shift` / `Ctrl` + Mouse Wheel rotate ±15° / ±90° · `F` / `G` flip H / V · hold `Shift` for free placement · `Right-Click` / `Esc` stop.
- **Placed Instances:** `Drag` move · `Right-Click` open Placeable HUD · `Q` / `E` rotate ±90° · `F` / `G` flip H / V · `Ctrl+C` / `Ctrl+V` copy/paste (works across scenes) · `Delete` remove instance.

## Installation

Install directly in Foundry VTT v14 via Manifest URL (GitHub Releases):

```text
https://github.com/PurplePhoenix5/PurplePhoenix-FoundryVTT-Prefabs/releases/latest/download/module.json
```

## Development & Build

```bash
# Run unit tests (Node.js 22+)
npm test

# Build release archive (dist/module.json + dist/pp-prefabs.zip)
npm run build

# Sync runtime files into local portable Foundry Data/modules/pp-prefabs
npm run sync
```
