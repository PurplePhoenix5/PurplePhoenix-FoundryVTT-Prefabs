import test from "node:test";
import assert from "node:assert/strict";

import { serializeSelection } from "../scripts/core/serializer.js";
import {
  buildPlacementPayload,
  groupSceneMembersByInstance,
  untransformMembersForSave
} from "../scripts/core/placement-engine.js";

test("buildPlacementPayload performs single-pass keepId allocation, elevation offset, FA Nexus level rebind, MATT remap, and missing-actor fallback", () => {
  const studioScene = {
    id: "StudioScene00001",
    grid: { size: 100, distance: 5, units: "ft", type: 1 },
    flags: {}
  };

  const { blueprint } = serializeSelection({
    scene: studioScene,
    anchor: { x: 1500, y: 1500 },
    baseElevation: 0,
    meta: { name: "Guard Post" },
    selection: {
      tiles: [
        {
          _id: "TileTrigger00001",
          x: 1450,
          y: 1450,
          width: 100,
          height: 100,
          elevation: 0,
          rotation: 0,
          flags: {
            "fa-nexus": { shadow: true, placementLevelId: "studioLevel00001" },
            "monks-active-tiles": {
              active: true,
              actions: [
                { action: "activate", data: { entity: { id: "Scene.StudioScene00001.Wall.WallGate00000001" } } },
                { action: "ping", data: { location: { x: 1600, y: 1500, sceneId: "StudioScene00001" } } }
              ]
            }
          }
        },
        {
          _id: "TileRoof00000002",
          x: 1400,
          y: 1400,
          width: 200,
          height: 200,
          elevation: 15,
          occlusion: { modes: [1], alpha: 0 },
          restrictions: { light: true, weather: true },
          flags: {}
        }
      ],
      walls: [
        { _id: "WallGate00000001", c: [1400, 1400, 1600, 1400], door: 1, flags: {} }
      ],
      lights: [
        { _id: "Light00000000001", x: 1500, y: 1500, elevation: 5, config: { dim: 20, bright: 10 }, flags: {} }
      ],
      sounds: [],
      tokens: [
        {
          _id: "TokGuard00000001",
          name: "Missing Guard",
          actorId: "MissingActor0001",
          actorLink: true,
          x: 1450,
          y: 1450,
          width: 1,
          height: 1,
          elevation: 0,
          flags: {}
        }
      ],
      regions: [
        {
          _id: "RegTrap000000001",
          name: "Trap Zone",
          shapes: [{ type: "rectangle", x: 1450, y: 1450, width: 100, height: 100, anchorX: 0, anchorY: 0, rotation: 0 }],
          elevation: { bottom: 0, top: 10, topInclusive: false },
          attachment: { token: "TokGuard00000001" },
          behaviors: [
            {
              _id: "BehMATT000000001",
              type: "monks-active-tiles.triggerTile",
              system: { uuid: "Scene.StudioScene00001.Tile.TileTrigger00001", usetiletrigger: true }
            }
          ],
          flags: {}
        }
      ]
    }
  });

  const targetScene = {
    id: "BattleMap0000001",
    grid: { size: 100, distance: 5, units: "ft", type: 1 },
    initialLevel: "UpperFloor000001",
    levels: new Map([["UpperFloor000001", { id: "UpperFloor000001", elevation: { bottom: 20, top: 30 } }]]),
    tiles: new Map(),
    walls: new Map(),
    lights: new Map(),
    sounds: new Map(),
    tokens: new Map(),
    regions: new Map()
  };

  const payload = buildPlacementPayload({
    blueprint,
    targetScene,
    targetAnchor: { x: 800, y: 600 },
    rotationDeg: 90,
    scaleToTargetGrid: true,
    worldActors: new Map() // empty world actors to test graceful fallback
  });

  const tile1 = payload.preparedByType.tiles[0];
  const tileRoof = payload.preparedByType.tiles[1];
  const wall1 = payload.preparedByType.walls[0];
  const light1 = payload.preparedByType.lights[0];
  const tok1 = payload.preparedByType.tokens[0];
  const reg1 = payload.preparedByType.regions[0];

  // Fresh 16-char IDs allocated & instance tags + native component lock attached
  assert.match(tile1._id, /^[A-Za-z0-9]{16}$/);
  assert.equal(tile1.flags["pp-prefabs"].instanceId, payload.instanceId);
  assert.equal(tile1.flags["pp-prefabs"].origLocked, false);
  assert.equal(tile1.locked, true);
  assert.equal(light1.locked, true);
  assert.equal(tok1.locked, true);
  assert.equal(reg1.locked, true);
  assert.equal(payload.instanceMeta.locked, false);
  assert.equal(tile1.flags["fa-nexus"].placementLevelId, "UpperFloor000001");

  // Elevation offset applied relative to targetLevel.elevation.bottom (20)
  assert.equal(tile1.elevation, 20);
  assert.equal(tileRoof.elevation, 35);
  assert.deepEqual(tileRoof.levels, ["UpperFloor000001"]);
  assert.equal(light1.elevation, 25);

  // MATT internal references point to NEW targetScene IDs
  const actions = tile1.flags["monks-active-tiles"].actions;
  assert.equal(actions[0].data.entity.id, `Scene.BattleMap0000001.Wall.${wall1._id}`);
  // Relative coord (100, 0) rotated 90° CW -> (0, 100) + (800, 600) = (800, 700)
  assert.deepEqual(actions[1].data.location, { x: 800, y: 700, sceneId: "BattleMap0000001" });

  // Region TriggerTile behavior + attachment.token remapped to NEW IDs
  assert.equal(reg1.behaviors[0].system.uuid, `Scene.BattleMap0000001.Tile.${tile1._id}`);
  assert.equal(reg1.attachment.token, tok1._id);
  assert.equal(reg1.elevation.bottom, 20);
  assert.equal(reg1.elevation.top, 30);

  // Missing world Actor handled gracefully with warning + unlinked fallback
  assert.equal(tok1.actorId, null);
  assert.equal(tok1.actorLink, false);
  assert.equal(tok1.level, "UpperFloor000001");
  assert.equal(payload.warnings.length, 1);
  assert.equal(payload.warnings[0].type, "missingActor");
  assert.equal(payload.instanceMeta.defaultSnap, "half");
});

test("groupSceneMembersByInstance and untransformMembersForSave recover exact canonical blueprint orientation", () => {
  const studioScene = {
    id: "StudioCanonical1",
    grid: { size: 100, distance: 5, units: "ft", type: 1 },
    flags: {}
  };

  const { blueprint } = serializeSelection({
    scene: studioScene,
    anchor: { x: 1000, y: 1000 },
    baseElevation: 0,
    meta: { name: "Canonical Inn" },
    selection: {
      tiles: [{
        _id: "TileOrigInn00001",
        x: 1100,
        y: 950,
        width: 200,
        height: 100,
        rotation: 0,
        texture: { src: "inn.webp", anchorX: 0.5, anchorY: 0.5, scaleX: 1, scaleY: 1 },
        flags: {
          "monks-active-tiles": {
            actions: [{ action: "teleport", data: { location: { x: 1200, y: 1050, sceneId: "StudioCanonical1" } } }]
          }
        }
      }],
      walls: [{ _id: "WallOrigInn00001", c: [1000, 900, 1200, 900], dir: 1, door: 1, flags: {} }],
      lights: [],
      sounds: [],
      tokens: [{
        _id: "TokOrigHorse0001",
        name: "Horse",
        x: 1000,
        y: 1000,
        width: 2,
        height: 1,
        rotation: 0,
        lockRotation: false,
        texture: { scaleX: 1, scaleY: 1 },
        flags: {}
      }],
      regions: []
    }
  });

  // Place rotated 90° CW AND flipped horizontally onto a live scene at anchor (2000, 1500)
  const liveScene = {
    id: "LiveScene0000001",
    grid: { size: 100, distance: 5, units: "ft", type: 1 },
    initialLevel: "lvl0",
    levels: new Map([["lvl0", { id: "lvl0", elevation: { bottom: 0, top: 10 } }]]),
    tiles: [],
    walls: [],
    lights: [],
    sounds: [],
    tokens: [],
    regions: []
  };

  const placed = buildPlacementPayload({
    blueprint,
    targetScene: liveScene,
    targetAnchor: { x: 2000, y: 1500 },
    rotationDeg: 90,
    flipX: true,
    scaleToTargetGrid: true
  });

  for (const key of ["tiles", "walls", "tokens"]) {
    liveScene[key] = placed.preparedByType[key].map((d) => ({ ...d, id: d._id }));
  }

  const grouped = groupSceneMembersByInstance(liveScene);
  assert.equal(grouped.size, 1);
  const instMembers = grouped.get(placed.instanceId);
  assert.equal(instMembers.tiles.length, 1);
  assert.equal(instMembers.walls.length, 1);
  assert.equal(instMembers.tokens.length, 1);

  // Untransform rotated+flipped placed members for Save-Back and re-serialize
  const restoredMembers = untransformMembersForSave(instMembers, placed.instanceMeta, {
    sceneId: liveScene.id,
    gridSize: 100
  });
  const { blueprint: savedBack } = serializeSelection({
    scene: liveScene,
    selection: restoredMembers,
    anchor: placed.instanceMeta.anchor,
    baseElevation: 0,
    meta: { name: "Canonical Inn" }
  });

  assert.equal(savedBack.documents.tiles[0].data.x, blueprint.documents.tiles[0].data.x);
  assert.equal(savedBack.documents.tiles[0].data.y, blueprint.documents.tiles[0].data.y);
  assert.equal(savedBack.documents.tiles[0].data.rotation, 0);
  assert.equal(savedBack.documents.tiles[0].data.texture.scaleX, 1);
  assert.deepEqual(
    savedBack.documents.tiles[0].data.flags["monks-active-tiles"].actions[0].data.location,
    blueprint.documents.tiles[0].data.flags["monks-active-tiles"].actions[0].data.location
  );
  assert.deepEqual(savedBack.documents.walls[0].data.c, blueprint.documents.walls[0].data.c);
  assert.equal(savedBack.documents.walls[0].data.dir, 1);
  assert.equal(savedBack.documents.tokens[0].data.width, 2);
  assert.equal(savedBack.documents.tokens[0].data.height, 1);
  assert.equal(savedBack.documents.tokens[0].data.x, blueprint.documents.tokens[0].data.x);
  assert.equal(savedBack.documents.tokens[0].data.y, blueprint.documents.tokens[0].data.y);
});
