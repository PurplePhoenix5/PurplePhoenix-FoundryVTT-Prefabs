import test from "node:test";
import assert from "node:assert/strict";

import {
  applyInternalReferences,
  extractInternalReferences,
  stripInstanceTagSuffix,
  transformMattActionsCoordinates
} from "../scripts/core/uuid-remapper.js";
import { transformPlacedInstance } from "../scripts/core/placement-engine.js";
import { MODULE_ID } from "../scripts/constants.js";

const SRC_SCENE = "SceneSrc00000001";
const DST_SCENE = "SceneDst00000002";

const TILE_A = "TileOrig00000001";
const TILE_B = "TileOrig00000002";
const WALL_1 = "WallOrig00000001";
const SOUND_1 = "SndOrig000000001";
const TOKEN_1 = "TokOrig000000001";
const REGION_1 = "RegOrig000000001";
const BEH_1 = "BehOrig000000001";
const EXT_TILE = "ExtTile000000099";

test("extractInternalReferences & applyInternalReferences remap MATT v14, Wall triggers, Region attachments, and relative coords", () => {
  const uuidToLocalMap = new Map([
    [`Scene.${SRC_SCENE}.Tile.${TILE_A}`, "tile_1"],
    [`Scene.${SRC_SCENE}.Tile.${TILE_B}`, "tile_2"],
    [`Scene.${SRC_SCENE}.Wall.${WALL_1}`, "wall_1"],
    [`Scene.${SRC_SCENE}.AmbientSound.${SOUND_1}`, "sound_1"],
    [`Scene.${SRC_SCENE}.Token.${TOKEN_1}`, "token_1"],
    [`Scene.${SRC_SCENE}.Region.${REGION_1}`, "region_1"],
    [`Scene.${SRC_SCENE}.Region.${REGION_1}.RegionBehavior.${BEH_1}`, "region_1.rb_1"]
  ]);
  const idToLocalByType = new Map([
    [`Tile:${TILE_A}`, "tile_1"],
    [`Tile:${TILE_B}`, "tile_2"],
    [`Wall:${WALL_1}`, "wall_1"],
    [`AmbientSound:${SOUND_1}`, "sound_1"],
    [`Token:${TOKEN_1}`, "token_1"],
    [`Region:${REGION_1}`, "region_1"]
  ]);

  const docs = {
    tiles: [
      {
        localId: "tile_1",
        data: {
          flags: {
            "monks-active-tiles": {
              active: true,
              actions: [
                {
                  action: "activate",
                  data: {
                    // Comma-separated internal UUIDs + external world macro untouched
                    entity: {
                      id: `Scene.${SRC_SCENE}.Wall.${WALL_1},Scene.${SRC_SCENE}.AmbientSound.${SOUND_1}`,
                      name: "Multiple"
                    }
                  }
                },
                {
                  action: "teleport",
                  data: {
                    // Shorthand tile reference
                    location: { id: `Tile.${TILE_B}`, name: `Tile: ${TILE_B}` }
                  }
                },
                {
                  action: "ping",
                  data: {
                    // Coordinate-based location inside the studio scene
                    location: { x: 1600, y: 1500, sceneId: SRC_SCENE }
                  }
                },
                {
                  action: "runmacro",
                  data: {
                    // External scene reference (should be flagged) + World Macro (should stay untouched)
                    entity: { id: `Scene.${SRC_SCENE}.Tile.${EXT_TILE}`, name: "Outside Tile" },
                    macroid: "Macro.WorldMacro000001"
                  }
                }
              ]
            },
            "fa-nexus": {
              pathV2: { foundryWalls: { wallIds: [WALL_1] } }
            }
          }
        }
      },
      { localId: "tile_2", data: { flags: {} } }
    ],
    walls: [
      {
        localId: "wall_1",
        data: {
          flags: {
            "monks-active-tiles": {
              entity: { id: `Scene.${SRC_SCENE}.Tile.${TILE_A}`, name: `Tile: ${TILE_A}` }
            }
          }
        }
      }
    ],
    lights: [],
    sounds: [{ localId: "sound_1", data: { flags: {} } }],
    tokens: [{ localId: "token_1", data: { flags: {} } }],
    regions: [
      {
        localId: "region_1",
        data: {
          attachment: { token: TOKEN_1 },
          behaviors: [
            {
              type: "monks-active-tiles.triggerTile",
              system: { uuid: `Scene.${SRC_SCENE}.Tile.${TILE_A}`, usetiletrigger: true }
            },
            {
              type: "toggleBehavior",
              system: { behaviors: [`Scene.${SRC_SCENE}.Region.${REGION_1}.RegionBehavior.${BEH_1}`] }
            }
          ],
          flags: {}
        }
      }
    ]
  };

  const { documents: saved, report } = extractInternalReferences(docs, {
    sourceSceneId: SRC_SCENE,
    anchor: { x: 1500, y: 1500 },
    uuidToLocalMap,
    idToLocalByType
  });

  // Verify placeholders on save
  const actions = saved.tiles[0].data.flags["monks-active-tiles"].actions;
  assert.equal(actions[0].data.entity.id, "{{pp-ref:wall_1}},{{pp-ref:sound_1}}");
  assert.equal(actions[1].data.location.id, "{{pp-ref:tile_2}}");
  assert.deepEqual(actions[2].data.location, { __ppRelCoord: true, dx: 100, dy: 0 });
  assert.equal(actions[3].data.entity.id, `Scene.${SRC_SCENE}.Tile.${EXT_TILE}`);
  assert.equal(actions[3].data.macroid, "Macro.WorldMacro000001");
  assert.deepEqual(saved.tiles[0].data.flags["fa-nexus"].pathV2.foundryWalls.wallIds, ["{{pp-id:wall_1}}"]);
  assert.equal(saved.walls[0].data.flags["monks-active-tiles"].entity.id, "{{pp-ref:tile_1}}");
  assert.equal(saved.regions[0].data.attachment.token, "{{pp-id:token_1}}");
  assert.equal(saved.regions[0].data.behaviors[0].system.uuid, "{{pp-ref:tile_1}}");
  assert.equal(saved.regions[0].data.behaviors[1].system.behaviors[0], "{{pp-ref:region_1.rb_1}}");
  assert.equal(report.mattRelativeLocations, 1);
  assert.equal(report.externalSceneLinks.length, 1);
  assert.ok(report.internalLinks.length >= 6);

  // Now simulate placement onto DST_SCENE rotated 90° CW at anchor (2000, 2000)
  const NEW_TILE_A = "NewTileA00000001";
  const NEW_TILE_B = "NewTileB00000002";
  const NEW_WALL_1 = "NewWall100000001";
  const NEW_SOUND_1 = "NewSnd0100000001";
  const NEW_TOKEN_1 = "NewTok0100000001";
  const NEW_REGION_1 = "NewReg0100000001";
  const NEW_BEH_1 = "NewBeh0100000001";

  const localToNewIdMap = new Map([
    ["tile_1", NEW_TILE_A],
    ["tile_2", NEW_TILE_B],
    ["wall_1", NEW_WALL_1],
    ["sound_1", NEW_SOUND_1],
    ["token_1", NEW_TOKEN_1],
    ["region_1", NEW_REGION_1],
    ["region_1.rb_1", NEW_BEH_1]
  ]);
  const localToNewUuidMap = new Map([
    ["tile_1", `Scene.${DST_SCENE}.Tile.${NEW_TILE_A}`],
    ["tile_2", `Scene.${DST_SCENE}.Tile.${NEW_TILE_B}`],
    ["wall_1", `Scene.${DST_SCENE}.Wall.${NEW_WALL_1}`],
    ["sound_1", `Scene.${DST_SCENE}.AmbientSound.${NEW_SOUND_1}`],
    ["token_1", `Scene.${DST_SCENE}.Token.${NEW_TOKEN_1}`],
    ["region_1", `Scene.${DST_SCENE}.Region.${NEW_REGION_1}`],
    ["region_1.rb_1", `Scene.${DST_SCENE}.Region.${NEW_REGION_1}.RegionBehavior.${NEW_BEH_1}`]
  ]);

  const placed = applyInternalReferences(
    {
      tiles: saved.tiles.map((e) => e.data),
      walls: saved.walls.map((e) => e.data),
      regions: saved.regions.map((e) => e.data)
    },
    {
      targetSceneId: DST_SCENE,
      localToNewIdMap,
      localToNewUuidMap,
      transformOpts: { targetAnchor: { x: 2000, y: 2000 }, rotationDeg: 90 }
    }
  );

  const pActions = placed.tiles[0].flags["monks-active-tiles"].actions;
  assert.equal(pActions[0].data.entity.id, `Scene.${DST_SCENE}.Wall.${NEW_WALL_1},Scene.${DST_SCENE}.AmbientSound.${NEW_SOUND_1}`);
  assert.equal(pActions[1].data.location.id, `Scene.${DST_SCENE}.Tile.${NEW_TILE_B}`);
  assert.equal(pActions[1].data.location.name, `Tile: ${NEW_TILE_B}`);
  // (100, 0) rotated 90° CW -> (0, 100) + (2000, 2000) = (2000, 2100)
  assert.deepEqual(pActions[2].data.location, { x: 2000, y: 2100, sceneId: DST_SCENE });
  assert.deepEqual(placed.tiles[0].flags["fa-nexus"].pathV2.foundryWalls.wallIds, [NEW_WALL_1]);
  assert.equal(placed.walls[0].flags["monks-active-tiles"].entity.id, `Scene.${DST_SCENE}.Tile.${NEW_TILE_A}`);
  assert.equal(placed.walls[0].flags["monks-active-tiles"].entity.name, `Tile: ${NEW_TILE_A}`);
  assert.equal(placed.regions[0].attachment.token, NEW_TOKEN_1);
  assert.equal(placed.regions[0].behaviors[0].system.uuid, `Scene.${DST_SCENE}.Tile.${NEW_TILE_A}`);
  assert.equal(placed.regions[0].behaviors[1].system.behaviors[0], `Scene.${DST_SCENE}.Region.${NEW_REGION_1}.RegionBehavior.${NEW_BEH_1}`);
});

test("extractInternalReferences & applyInternalReferences scope internal Tagger tags per instance and preserve external tags", () => {
  const docs = {
    tiles: [
      {
        localId: "tile_1",
        data: {
          flags: {
            "monks-active-tiles": {
              actions: [
                { action: "changedoor", data: { entity: { id: "tagger:house-doors-pp123456" } } },
                { action: "teleport", data: { location: { id: "tagger:stairs-top-pp123456,global-tag" } } }
              ]
            }
          }
        }
      },
      {
        localId: "tile_2",
        data: {
          flags: {
            tagger: { tags: ["stairs-top-pp123456", "external-keep"] }
          }
        }
      }
    ],
    walls: [
      {
        localId: "wall_1",
        data: {
          flags: {
            tagger: { tags: ["house-doors-pp123456"] }
          }
        }
      }
    ],
    lights: [],
    sounds: [],
    tokens: [],
    regions: []
  };

  const { documents: saved } = extractInternalReferences(docs, { sourceSceneId: SRC_SCENE });

  // Internal tags become {{pp-tag:...}}; external tags stay clean & verbatim
  assert.deepEqual(saved.walls[0].data.flags.tagger.tags, ["{{pp-tag:house-doors}}"]);
  assert.deepEqual(saved.tiles[1].data.flags.tagger.tags, ["{{pp-tag:stairs-top}}", "external-keep"]);
  assert.equal(saved.tiles[0].data.flags["monks-active-tiles"].actions[0].data.entity.id, "tagger:{{pp-tag:house-doors}}");
  assert.equal(saved.tiles[0].data.flags["monks-active-tiles"].actions[1].data.location.id, "tagger:{{pp-tag:stairs-top}},global-tag");

  // Resolve for Instance A vs Studio (empty suffix)
  const instA = applyInternalReferences(
    { tiles: saved.tiles.map((e) => e.data), walls: saved.walls.map((e) => e.data) },
    { targetSceneId: DST_SCENE, instanceTagSuffix: "-ppaaaaaa" }
  );
  const studio = applyInternalReferences(
    { tiles: saved.tiles.map((e) => e.data), walls: saved.walls.map((e) => e.data) },
    { targetSceneId: DST_SCENE, instanceTagSuffix: "" }
  );

  assert.deepEqual(instA.walls[0].flags.tagger.tags, ["house-doors-ppaaaaaa"]);
  assert.equal(instA.tiles[0].flags["monks-active-tiles"].actions[0].data.entity.id, "tagger:house-doors-ppaaaaaa");
  assert.equal(instA.tiles[0].flags["monks-active-tiles"].actions[1].data.location.id, "tagger:stairs-top-ppaaaaaa,global-tag");
  assert.deepEqual(studio.walls[0].flags.tagger.tags, ["house-doors"]);
  assert.equal(stripInstanceTagSuffix("house-doors-ppaaaaaa"), "house-doors");
});

test("transformPlacedInstance rotates & flips raw MATT world-coordinate teleport locations around instance anchor", async () => {
  const instId = "inst_tele_rot_01";
  const tile = {
    id: "tileTele00000001",
    x: 850,
    y: 1000,
    width: 100,
    height: 100,
    rotation: 0,
    locked: true,
    texture: { anchorX: 0.5, anchorY: 0.5, scaleX: 1, scaleY: 1 },
    flags: {
      [MODULE_ID]: { instanceId: instId },
      "monks-active-tiles": {
        actions: [
          {
            action: "teleport",
            data: {
              entity: { id: "token" },
              location: { x: 1150, y: 1000, sceneId: DST_SCENE }
            }
          }
        ]
      }
    }
  };

  const patches = [];
  const scene = {
    id: DST_SCENE,
    grid: { size: 100 },
    flags: {
      [MODULE_ID]: {
        instances: {
          [instId]: {
            instanceId: instId,
            anchor: { x: 1000, y: 1000 },
            rotation: 0,
            flipX: false,
            flipY: false,
            locked: false
          }
        }
      }
    },
    tiles: [tile],
    walls: [],
    lights: [],
    sounds: [],
    tokens: [],
    regions: [],
    async updateEmbeddedDocuments(docName, updates) {
      patches.push({ docName, updates });
    },
    async update() {}
  };

  // Rotate 90° CW around anchor (1000, 1000): (1150, 1000) -> (1000, 1150)
  await transformPlacedInstance(scene, instId, { deltaRotationDeg: 90 });
  const tilePatch = patches.find((p) => p.docName === "Tile")?.updates?.[0];
  assert.ok(tilePatch?.["flags.monks-active-tiles.actions"]);
  assert.deepEqual(
    tilePatch["flags.monks-active-tiles.actions"][0].data.location,
    { x: 1000, y: 1150, sceneId: DST_SCENE }
  );

  // Flip horizontally around anchor (1000, 1000): (1150, 1000) -> (850, 1000)
  const flipped = transformMattActionsCoordinates(tile.flags["monks-active-tiles"].actions, {
    sceneId: DST_SCENE,
    transformOpts: { originAnchor: { x: 1000, y: 1000 }, targetAnchor: { x: 1000, y: 1000 }, flipX: true }
  });
  assert.equal(flipped.changed, true);
  assert.deepEqual(flipped.actions[0].data.location, { x: 850, y: 1000, sceneId: DST_SCENE });
});

test("extractInternalReferences & applyInternalReferences support JSON-stringified MATT entity & location objects", () => {
  const uuidToLocalMap = new Map([
    [`Scene.${SRC_SCENE}.Tile.${TILE_B}`, "tile_2"]
  ]);
  const idToLocalByType = new Map([
    [`Tile:${TILE_B}`, "tile_2"]
  ]);

  const docs = {
    tiles: [
      {
        localId: "tile_1",
        data: {
          flags: {
            "monks-active-tiles": {
              actions: [
                {
                  action: "changedoor",
                  data: {
                    entity: JSON.stringify({ id: "tagger:vault-doors", match: "any" })
                  }
                },
                {
                  action: "teleport",
                  data: {
                    location: JSON.stringify({ id: `Tile.${TILE_B}`, name: "Target" })
                  }
                }
              ]
            }
          }
        }
      },
      { localId: "tile_2", data: { flags: {} } }
    ],
    walls: [
      {
        localId: "wall_1",
        data: {
          flags: {
            tagger: { tags: ["vault-doors"] },
            "monks-active-tiles": {
              entity: JSON.stringify({ id: `Tile.${TILE_B}`, match: "exact" })
            }
          }
        }
      }
    ],
    lights: [],
    sounds: [],
    tokens: [],
    regions: []
  };

  const { documents: saved } = extractInternalReferences(docs, {
    sourceSceneId: SRC_SCENE,
    uuidToLocalMap,
    idToLocalByType
  });

  assert.deepEqual(saved.walls[0].data.flags.tagger.tags, ["{{pp-tag:vault-doors}}"]);
  assert.equal(
    JSON.parse(saved.tiles[0].data.flags["monks-active-tiles"].actions[0].data.entity).id,
    "tagger:{{pp-tag:vault-doors}}"
  );
  assert.equal(
    JSON.parse(saved.tiles[0].data.flags["monks-active-tiles"].actions[1].data.location).id,
    "{{pp-ref:tile_2}}"
  );
  assert.equal(
    JSON.parse(saved.walls[0].data.flags["monks-active-tiles"].entity).id,
    "{{pp-ref:tile_2}}"
  );

  const placed = applyInternalReferences(
    {
      tiles: saved.tiles.map((e) => e.data),
      walls: saved.walls.map((e) => e.data)
    },
    {
      targetSceneId: DST_SCENE,
      instanceTagSuffix: "-pp778899",
      localToNewUuidMap: new Map([["tile_2", `Scene.${DST_SCENE}.Tile.NewTileB00000002`]])
    }
  );

  assert.equal(
    JSON.parse(placed.tiles[0].flags["monks-active-tiles"].actions[0].data.entity).id,
    "tagger:vault-doors-pp778899"
  );
  assert.equal(
    JSON.parse(placed.walls[0].flags["monks-active-tiles"].entity).id,
    `Scene.${DST_SCENE}.Tile.NewTileB00000002`
  );
});
