// tools/build-eastern-house-prefab.mjs
// Generates `examples/builtin-prefabs.pp-prefab.json` containing the permanent built-in
// showcase prefab "Kleines Östliches Haus (2 Etagen)" built from cropped, grid-aligned
// artwork, accurate walls/windows/doors, soft warm lights, D&D 2024 SRD Commoner tokens,
// a Tagger+MATT outside Lock-Tile that locks/unlocks all doors, and bidirectional
// interior + exterior stairs (MATT Regions + Tagger landing markers).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { EXPORT_FORMAT, MODULE_ID, SCHEMA_VERSION } from "../scripts/constants.js";
import { normalizeBlueprint } from "../scripts/core/schema.js";
import { computeDocumentBounds } from "../scripts/core/transform.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const GRID = 100;
const BASE_TIMESTAMP = Date.UTC(2026, 0, 15, 12, 0, 0);

// Coordinate helpers (relative to prefab anchor (0, 0) on an exact grid intersection):
// - Ground Floor (11x15 grid: c in [-4..7], r in [-1..14]) has (c=0, r=0) at (-800, -600)
// - Top Floor    (10x15 grid: c in [-3..7], r in [-1..14]) has (c=0, r=0) at (+400, -600)
const GF_OX = -800;
const GF_OY = -600;
const TF_OX = 400;
const TF_OY = -600;

const gf = (c, r) => ({ x: Math.round(GF_OX + c * GRID), y: Math.round(GF_OY + r * GRID) });
const tf = (c, r) => ({ x: Math.round(TF_OX + c * GRID), y: Math.round(TF_OY + r * GRID) });

let wallSeq = 0;
function makeWall(p0, p1, {
  move = 20,
  sight = 20,
  light = 20,
  sound = 20,
  dir = 0,
  door = 0,
  ds = 0,
  tags = null,
  animation = null
} = {}) {
  wallSeq += 1;
  const data = {
    c: [p0.x, p0.y, p1.x, p1.y],
    move,
    sight,
    light,
    sound,
    dir,
    door,
    ds
  };
  if (animation) data.animation = animation;
  if (tags?.length) {
    data.flags = { tagger: { tags } };
  }
  return { localId: `wall_${wallSeq}`, data };
}

const makeSolid = (p0, p1) => makeWall(p0, p1);
const makeWindow = (p0, p1) => makeWall(p0, p1, { move: 20, sight: 0, light: 0, sound: 10 });
const makeRailing = (p0, p1) => makeWall(p0, p1, { move: 20, sight: 0, light: 0, sound: 0 });
const makeDoor = (p0, p1) => makeWall(p0, p1, {
  door: 1,
  ds: 0,
  tags: ["{{pp-tag:eastern-doors}}"],
  animation: { type: "swing", direction: 1, flip: false, strength: 1, duration: 400 }
});

function makeSoftLight(localId, pt, {
  bright = 10,
  dim = 22,
  color = "#ffe4be",
  alpha = 0.15,
  luminosity = 0.24,
  attenuation = 0.65,
  animation = { type: null, speed: 2, intensity: 2, reverse: false }
} = {}) {
  return {
    localId,
    elevationOffset: 0,
    data: {
      x: pt.x,
      y: pt.y,
      rotation: 0,
      walls: true,
      vision: false,
      config: {
        negative: false,
        bright,
        dim,
        angle: 360,
        color,
        coloration: 1,
        alpha,
        attenuation,
        luminosity,
        saturation: 0,
        contrast: 0,
        shadows: 0,
        animation
      }
    }
  };
}

function makeCommonerToken(localId, name, cellTopLeft, { rotation = 0 } = {}) {
  return {
    localId,
    elevationOffset: 0,
    actorMeta: {
      actorId: null,
      compendiumUuid: "Compendium.dnd5e.actors24.Actor.mmCommoner000000",
      actorName: "Commoner"
    },
    data: {
      name,
      x: cellTopLeft.x,
      y: cellTopLeft.y,
      width: 1,
      height: 1,
      rotation,
      lockRotation: false,
      actorId: null,
      actorLink: false,
      disposition: 0,
      displayName: 20,
      displayBars: 20,
      texture: {
        src: "systems/dnd5e/tokens/humanoid/Commoner.webp",
        anchorX: 0.5,
        anchorY: 0.5,
        fit: "contain",
        scaleX: 1,
        scaleY: 1,
        tint: "#ffffff",
        alphaThreshold: 0.75
      }
    }
  };
}

/**
 * Tiny invisible landing marker Tile tagged via Tagger.
 * Because MATT v14's `teleport` adds `+ width/2, + height/2` to a target Tile's `(x, y)`
 * (which is already center-anchored in Foundry v14), keeping this marker 4x4 centered on
 * the target grid square ensures `remotesnap: true` ALWAYS snaps to the exact intended
 * grid square across every rotation (0/90/180/270) and flip (H/V).
 */
function makeLandingTile(localId, name, centerPt, tagPlaceholder) {
  return {
    localId,
    elevationOffset: 0,
    data: {
      name,
      x: centerPt.x,
      y: centerPt.y,
      width: 4,
      height: 4,
      rotation: 0,
      alpha: 0,
      hidden: true,
      sort: 1,
      texture: {
        src: "icons/svg/circle.svg",
        anchorX: 0.5,
        anchorY: 0.5,
        fit: "fill",
        scaleX: 1,
        scaleY: 1,
        alphaThreshold: 0.5
      },
      flags: {
        tagger: {
          tags: [tagPlaceholder]
        }
      }
    }
  };
}

/**
 * Hidden MATT Trigger Tile invoked exclusively by its paired v14 Region (`tokenEnter`)
 * to teleport tokens cleanly to a Tagger-tagged landing marker Tile.
 */
function makeStairTriggerTile(localId, name, centerPt, targetTagPlaceholder, targetLabel, actionId) {
  return {
    localId,
    elevationOffset: 0,
    data: {
      name,
      x: centerPt.x,
      y: centerPt.y,
      width: 80,
      height: 80,
      rotation: 0,
      alpha: 0.25,
      hidden: true,
      sort: 20,
      texture: {
        src: "icons/svg/stairs.svg",
        anchorX: 0.5,
        anchorY: 0.5,
        fit: "contain",
        scaleX: 1,
        scaleY: 1,
        tint: "#e6b84c",
        alphaThreshold: 0.5
      },
      flags: {
        "monks-active-tiles": {
          active: true,
          record: false,
          restriction: "all",
          controlled: "all",
          trigger: ["manual"],
          allowpaused: true,
          usealpha: false,
          pointer: false,
          vision: false,
          pertoken: false,
          minrequired: 0,
          chance: 100,
          actions: [
            {
              action: "teleport",
              id: actionId,
              data: {
                entity: { id: "token", name: "Triggering Token" },
                location: {
                  id: `tagger:${targetTagPlaceholder}`,
                  match: "any",
                  name: targetLabel
                },
                position: "center",
                remotesnap: true,
                avoidtokens: true,
                animatepan: true,
                triggerremote: false,
                deletesource: false,
                preservesettings: true
              }
            }
          ]
        }
      }
    }
  };
}

function makeStairRegion(localId, name, topLeftPt, width, height, tileLocalId, color = "#d4b97c") {
  return {
    localId,
    elevationBottomOffset: 0,
    elevationTopOffset: 10,
    data: {
      name,
      color,
      shapes: [
        {
          type: "rectangle",
          x: topLeftPt.x,
          y: topLeftPt.y,
          width,
          height,
          anchorX: 0,
          anchorY: 0,
          rotation: 0,
          hole: false
        }
      ],
      behaviors: [
        {
          name: `Trigger ${name}`,
          type: "monks-active-tiles.triggerTile",
          disabled: false,
          system: {
            events: ["tokenEnter"],
            uuid: `{{pp-ref:${tileLocalId}}}`,
            usetiletrigger: true
          }
        }
      ]
    }
  };
}

const lockTileCenter = gf(6.5, 12.5);
const lockOpenIcon = `modules/${MODULE_ID}/assets/icons/lock-unlocked.svg`;
const lockClosedIcon = `modules/${MODULE_ID}/assets/icons/lock-locked.svg`;

const tiles = [
  // 1. Ground Floor (11x15 grid = 1100x1500, c in [-4..7], r in [-1..14])
  {
    localId: "tile_ground",
    elevationOffset: 0,
    data: {
      name: "Erdgeschoss (Small Eastern House)",
      x: gf(1.5, 6.5).x,
      y: gf(1.5, 6.5).y,
      width: 1100,
      height: 1500,
      rotation: 0,
      alpha: 1,
      sort: 0,
      texture: {
        src: `modules/${MODULE_ID}/assets/prefabs/eastern-house/ground-floor.webp`,
        anchorX: 0.5,
        anchorY: 0.5,
        fit: "fill",
        scaleX: 1,
        scaleY: 1,
        alphaThreshold: 0.5
      }
    }
  },
  // 2. Top Floor (10x15 grid = 1000x1500, c in [-3..7], r in [-1..14])
  {
    localId: "tile_top",
    elevationOffset: 0,
    data: {
      name: "Obergeschoss (Small Eastern House)",
      x: tf(2.0, 6.5).x,
      y: tf(2.0, 6.5).y,
      width: 1000,
      height: 1500,
      rotation: 0,
      alpha: 1,
      sort: 0,
      texture: {
        src: `modules/${MODULE_ID}/assets/prefabs/eastern-house/top-floor.webp`,
        anchorX: 0.5,
        anchorY: 0.5,
        fit: "fill",
        scaleX: 1,
        scaleY: 1,
        alphaThreshold: 0.5
      }
    }
  },
  // 3. Outside Door Lock-Tile (Click to lock/unlock all 5 tagged doors via MATT + Tagger)
  {
    localId: "tile_lock_switch",
    elevationOffset: 0,
    data: {
      name: "Tür-Schloss (Alle Türen ver-/entriegeln)",
      x: lockTileCenter.x,
      y: lockTileCenter.y,
      width: 84,
      height: 84,
      rotation: 0,
      alpha: 1,
      sort: 30,
      texture: {
        src: lockOpenIcon,
        anchorX: 0.5,
        anchorY: 0.5,
        fit: "contain",
        scaleX: 1,
        scaleY: 1,
        alphaThreshold: 0.5
      },
      flags: {
        "monks-active-tiles": {
          active: true,
          record: false,
          restriction: "all",
          controlled: "all",
          trigger: ["click"],
          allowpaused: true,
          usealpha: false,
          pointer: true,
          vision: false,
          pertoken: false,
          minrequired: 0,
          chance: 100,
          fileindex: 0,
          files: [
            { id: "ppLockImgOpen001", name: lockOpenIcon, selected: true },
            { id: "ppLockImgLock002", name: lockClosedIcon, selected: false }
          ],
          variables: {
            locked: 0
          },
          actions: [
            {
              action: "checkvariable",
              id: "ehLockChk0000001",
              data: {
                entity: { id: "tile", name: "This Tile" },
                type: "all",
                name: "locked",
                value: "== 1",
                fail: "do_lock"
              }
            },
            // Branch A: Currently locked -> UNLOCK all doors
            {
              action: "changedoor",
              id: "ehUnlockDr000002",
              data: {
                entity: { id: "tagger:{{pp-tag:eastern-doors}}", match: "any", name: "Alle Haus-Türen" },
                type: "nothing",
                state: "CLOSED",
                movement: "nothing",
                light: "nothing",
                sight: "nothing",
                sound: "nothing"
              }
            },
            {
              action: "setvariable",
              id: "ehUnlockVar00003",
              data: {
                entity: { id: "tile", name: "This Tile" },
                name: "locked",
                value: "0"
              }
            },
            {
              action: "tileimage",
              id: "ehUnlockImg00004",
              data: {
                entity: { id: "tile", name: "This Tile" },
                select: "first",
                transition: "none"
              }
            },
            {
              action: "playsound",
              id: "ehUnlockSnd00005",
              data: {
                audiofile: "sounds/lock.wav",
                audiofor: "all",
                volume: 0.6,
                loop: false
              }
            },
            {
              action: "notification",
              id: "ehUnlockNot00006",
              data: {
                text: "Östliches Haus: Alle Türen entriegelt",
                type: "info",
                showto: "trigger"
              }
            },
            {
              action: "stop",
              id: "ehUnlockStp00007",
              data: {
                entity: { id: "tile", name: "This Tile" }
              }
            },
            // Branch B: Currently unlocked -> LOCK all doors
            {
              action: "anchor",
              id: "ehLockAnc0000008",
              data: {
                tag: "do_lock",
                stop: false
              }
            },
            {
              action: "changedoor",
              id: "ehLockDr00000009",
              data: {
                entity: { id: "tagger:{{pp-tag:eastern-doors}}", match: "any", name: "Alle Haus-Türen" },
                type: "nothing",
                state: "LOCKED",
                movement: "nothing",
                light: "nothing",
                sight: "nothing",
                sound: "nothing"
              }
            },
            {
              action: "setvariable",
              id: "ehLockVar0000010",
              data: {
                entity: { id: "tile", name: "This Tile" },
                name: "locked",
                value: "1"
              }
            },
            {
              action: "tileimage",
              id: "ehLockImg0000011",
              data: {
                entity: { id: "tile", name: "This Tile" },
                select: "last",
                transition: "none"
              }
            },
            {
              action: "playsound",
              id: "ehLockSnd0000012",
              data: {
                audiofile: "sounds/lock.wav",
                audiofor: "all",
                volume: 0.6,
                loop: false
              }
            },
            {
              action: "notification",
              id: "ehLockNot0000013",
              data: {
                text: "Östliches Haus: Alle Türen verriegelt",
                type: "warning",
                showto: "trigger"
              }
            }
          ]
        }
      }
    }
  },
  // 4. Bidirectional Interior Stairs (Trigger Tiles + Tagger Landing Markers)
  makeStairTriggerTile(
    "tile_stairs_int_up",
    "Innentreppe Hoch (EG → OG)",
    gf(5.5, 6.75),
    "{{pp-tag:eastern-land-int-top}}",
    "OG Innentreppe",
    "ehTeleIntUp00001"
  ),
  makeStairTriggerTile(
    "tile_stairs_int_down",
    "Innentreppe Runter (OG → EG)",
    tf(5.5, 6.75),
    "{{pp-tag:eastern-land-int-gf}}",
    "EG Innentreppe",
    "ehTeleIntDn00002"
  ),
  makeLandingTile("tile_land_int_top", "Ziel: OG Innentreppe", tf(4.5, 7.5), "{{pp-tag:eastern-land-int-top}}"),
  makeLandingTile("tile_land_int_gf", "Ziel: EG Innentreppe", gf(5.5, 5.5), "{{pp-tag:eastern-land-int-gf}}"),

  // 5. Bidirectional Exterior Stairs (West Path ↔ Top Floor Balcony)
  makeStairTriggerTile(
    "tile_stairs_ext_up",
    "Außentreppe Hoch (EG → Balkon)",
    gf(-2.75, 4.6),
    "{{pp-tag:eastern-land-ext-top}}",
    "OG Balkon",
    "ehTeleExtUp00003"
  ),
  makeStairTriggerTile(
    "tile_stairs_ext_down",
    "Außentreppe Runter (Balkon → EG)",
    tf(-2.5, 4.6),
    "{{pp-tag:eastern-land-ext-gf}}",
    "EG Hof",
    "ehTeleExtDn00004"
  ),
  makeLandingTile("tile_land_ext_top", "Ziel: OG Balkon", tf(-1.5, 6.5), "{{pp-tag:eastern-land-ext-top}}"),
  makeLandingTile("tile_land_ext_gf", "Ziel: EG Außentreppe", gf(-3.5, 6.5), "{{pp-tag:eastern-land-ext-gf}}")
];

const walls = [
  // ---- GROUND FLOOR OUTER WALLS ----
  // North wall (r = 0): solid + dining window + solid
  makeSolid(gf(0, 0), gf(2, 0)),
  makeWindow(gf(2, 0), gf(4, 0)),
  makeSolid(gf(4, 0), gf(6, 0)),
  // East wall (c = 6)
  makeSolid(gf(6, 0), gf(6, 4)),
  makeSolid(gf(6, 4), gf(6, 8)),
  makeSolid(gf(6, 8), gf(6, 12)),
  // West wall (c = 0)
  makeSolid(gf(0, 0), gf(0, 4)),
  makeSolid(gf(0, 4), gf(0, 8)),
  makeSolid(gf(0, 8), gf(0, 12)),
  // South wall (r = 12): front window + MAIN FRONT DOOR + front window
  makeWindow(gf(0, 12), gf(2, 12)),
  makeDoor(gf(2, 12), gf(4, 12)),
  makeWindow(gf(4, 12), gf(6, 12)),

  // ---- GROUND FLOOR INTERIOR WALLS ----
  // Divider 1 (r = 4): Shoji sliding door + open center stairs + solid right wall
  makeDoor(gf(0, 4), gf(2, 4)),
  makeSolid(gf(4, 4), gf(6, 4)),
  // Divider 2 (r = 8): partial entrance hall partitions
  makeSolid(gf(0, 8), gf(2, 8)),
  makeSolid(gf(4, 8), gf(6, 8)),
  // Interior staircase banister (west side of stairs; open at north r=6)
  makeRailing(gf(5, 6), gf(5, 8)),

  // ---- TOP FLOOR OUTER WALLS ----
  // North wall (r = 0): solid + red bedroom window + center solid + green bedroom window + solid
  makeSolid(tf(0, 0), tf(1, 0)),
  makeWindow(tf(1, 0), tf(2, 0)),
  makeSolid(tf(2, 0), tf(4, 0)),
  makeWindow(tf(4, 0), tf(5, 0)),
  makeSolid(tf(5, 0), tf(6, 0)),
  // East wall (c = 6)
  makeSolid(tf(6, 0), tf(6, 4)),
  makeSolid(tf(6, 4), tf(6, 8)),
  makeSolid(tf(6, 8), tf(6, 12)),
  // West wall (c = 0): solid + BALCONY DOOR (r=6..8) + solid
  makeSolid(tf(0, 0), tf(0, 6)),
  makeDoor(tf(0, 6), tf(0, 8)),
  makeSolid(tf(0, 8), tf(0, 12)),
  // South wall (r = 12): window + solid + window
  makeWindow(tf(0, 12), tf(2, 12)),
  makeSolid(tf(2, 12), tf(4, 12)),
  makeWindow(tf(4, 12), tf(6, 12)),

  // ---- TOP FLOOR INTERIOR WALLS & RAILINGS ----
  // Bedroom divider (c = 3, r = 0..4)
  makeSolid(tf(3, 0), tf(3, 4)),
  // Bedroom south wall (r = 4) with 2 bedroom doors
  makeSolid(tf(0, 4), tf(1.5, 4)),
  makeDoor(tf(1.5, 4), tf(2.5, 4)),
  makeSolid(tf(2.5, 4), tf(3.5, 4)),
  makeDoor(tf(3.5, 4), tf(4.5, 4)),
  makeSolid(tf(4.5, 4), tf(6, 4)),
  // Mezzanine / open timber loft railing overlooking ground-floor entrance (r = 8)
  makeRailing(tf(0, 8), tf(6, 8)),
  // Top-floor interior staircase handrail (c = 5, r = 6..7; open at r=7..8 to step onto/off stairs)
  makeRailing(tf(5, 6), tf(5, 7)),
  // West balcony railings (c = -2..0, r = 4..8; open at c=-2, r=4..5.5 for exterior stairs)
  makeRailing(tf(-2, 4), tf(0, 4)),
  makeRailing(tf(-2, 8), tf(0, 8)),
  makeRailing(tf(-2, 5.5), tf(-2, 8))
];

const lights = [
  // Gentle, natural warm interior lights (low alpha & luminosity — no color blowout)
  makeSoftLight("light_gf_dining", gf(3, 2), {
    bright: 10,
    dim: 22,
    color: "#ffe4be",
    alpha: 0.15,
    luminosity: 0.24
  }),
  makeSoftLight("light_gf_sw_lantern", gf(1.3, 10.5), {
    bright: 10,
    dim: 20,
    color: "#ffdca8",
    alpha: 0.15,
    luminosity: 0.24,
    animation: { type: "torch", speed: 2, intensity: 2, reverse: false }
  }),
  makeSoftLight("light_gf_se_brazier", gf(5.0, 10.0), {
    bright: 8,
    dim: 18,
    color: "#ffd49e",
    alpha: 0.14,
    luminosity: 0.22,
    animation: { type: "flame", speed: 2, intensity: 2, reverse: false }
  }),
  makeSoftLight("light_tf_hall", tf(3, 6), {
    bright: 12,
    dim: 24,
    color: "#ffe4be",
    alpha: 0.14,
    luminosity: 0.22
  })
];

const tokens = [
  makeCommonerToken("token_host", "Hausbesitzer (Commoner)", gf(1, 2), { rotation: 270 }),
  makeCommonerToken("token_resident", "Bewohnerin (Commoner)", gf(2, 6), { rotation: 270 }),
  makeCommonerToken("token_guest", "Hausgast (Commoner)", tf(2, 5), { rotation: 0 })
];

const regions = [
  makeStairRegion("region_stairs_int_up", "Innentreppe (EG → OG)", gf(5, 6), 100, 180, "tile_stairs_int_up", "#d4b97c"),
  makeStairRegion("region_stairs_int_down", "Innentreppe (OG → EG)", tf(5, 6), 100, 180, "tile_stairs_int_down", "#d4b97c"),
  makeStairRegion("region_stairs_ext_up", "Außentreppe (EG → Balkon)", gf(-3.5, 4), 150, 120, "tile_stairs_ext_up", "#86efac"),
  makeStairRegion("region_stairs_ext_down", "Außentreppe (Balkon → EG)", tf(-3, 4), 100, 120, "tile_stairs_ext_down", "#86efac")
];

const easternHouse = normalizeBlueprint({
  id: "pf_builtin_eastern_house",
  name: "Kleines Östliches Haus (2 Etagen)",
  description: "Voll ausgestattetes 2-Etagen-Haus (EG & OG): Zugeschnittene transparente Karten-Tiles, Wände, Fenster & 5 Türen, dezente warme Lichter, 3 D&D-2024-SRD-Commoner-Tokens, Außen-Schloss-Tile (ver-/entriegelt alle Türen per Tagger+MATT) sowie Innen- & Außentreppen hoch/runter (dreh- & spiegelbar).",
  category: "Gebäude",
  tags: ["haus", "gebäude", "2-etagen", "matt", "tagger", "treppen", "türen", "commoner", "beispiel"],
  thumbnail: `modules/${MODULE_ID}/assets/prefabs/eastern-house/thumbnail.webp`,
  defaultSnap: "grid",
  grid: { size: GRID, distance: 5, units: "ft", type: 1 },
  documents: {
    tiles,
    walls,
    lights,
    sounds: [],
    tokens,
    regions
  },
  createdAt: BASE_TIMESTAMP,
  updatedAt: BASE_TIMESTAMP
});

easternHouse.bounds = computeDocumentBounds(easternHouse.documents, GRID);
const finalBlueprint = normalizeBlueprint(easternHouse);

const envelope = {
  format: EXPORT_FORMAT,
  schemaVersion: SCHEMA_VERSION,
  moduleVersion: "1.0.0",
  exportedAt: new Date(BASE_TIMESTAMP).toISOString(),
  prefabs: [finalBlueprint]
};

const outDir = path.join(repoRoot, "examples");
fs.mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, "builtin-prefabs.pp-prefab.json");
fs.writeFileSync(outPath, `${JSON.stringify(envelope, null, 2)}\n`, "utf8");

console.log(`Built permanent showcase prefab -> ${outPath}`);
console.log("Stats:", finalBlueprint.stats, "Bounds:", finalBlueprint.bounds);
