import test from "node:test";
import assert from "node:assert/strict";

import { serializeSelection } from "../scripts/core/serializer.js";
import { extractMeta, validateBlueprint } from "../scripts/core/schema.js";

test("serializeSelection strips volatile fields, converts to relative coords, preserves overhead + FA Nexus + MATT", () => {
  const mockScene = {
    id: "StudioScene00001",
    grid: { size: 100, distance: 5, units: "ft", type: 1 },
    flags: {
      "fa-nexus": {
        compositionRegistry: {
          version: 1,
          groups: {},
          relationships: [
            {
              id: "rel_1",
              type: "generated-by",
              generator: "path-v2",
              ownerUuid: "Scene.StudioScene00001.Tile.TileFloor0000001",
              dependentUuid: "Scene.StudioScene00001.Wall.WallDoor00000001"
            }
          ]
        }
      }
    }
  };

  const selection = {
    tiles: [
      {
        _id: "TileFloor0000001",
        x: 1500,
        y: 1500,
        width: 200,
        height: 200,
        elevation: 0,
        levels: ["defaultLevel0000"],
        rotation: 0,
        locked: true,
        texture: { src: "modules/fa-nexus/floor.webp", anchorX: 0.5, anchorY: 0.5, scaleX: 1, scaleY: 1 },
        occlusion: { modes: new Set(), alpha: 0 },
        flags: {
          "fa-nexus": { shadow: true, shadowAlpha: 0.6, placementLevelId: "defaultLevel0000" },
          "monks-active-tiles": {
            active: true,
            history: { Tok1: { count: 2 } },
            actions: [{ action: "activate", data: { entity: { id: "Scene.StudioScene00001.Wall.WallDoor00000001" } } }]
          },
          "pp-prefabs": { instanceId: "inst_old", origLocked: false }
        }
      },
      {
        _id: "TileRoof00000002",
        x: 1500,
        y: 1500,
        width: 200,
        height: 200,
        elevation: 10,
        levels: ["defaultLevel0000"],
        texture: { anchorX: 0.5, anchorY: 0.5 },
        occlusion: { modes: new Set([1]), alpha: 0 },
        restrictions: { light: true, weather: true },
        flags: {}
      }
    ],
    walls: [
      {
        _id: "WallDoor00000001",
        c: [1400, 1400, 1600, 1400],
        levels: ["defaultLevel0000"],
        door: 1,
        flags: {}
      }
    ],
    lights: [
      { _id: "Light00000000001", x: 1500, y: 1500, elevation: 0, config: { dim: 20, bright: 10 }, flags: {} }
    ],
    sounds: [],
    tokens: [
      {
        _id: "Token00000000001",
        name: "Guard",
        actorId: "ActorGuard000001",
        actorLink: false,
        x: 1450,
        y: 1450,
        width: 1,
        height: 1,
        elevation: 0,
        level: "defaultLevel0000",
        _movementHistory: [{ x: 1400, y: 1400 }],
        _regions: ["Reg1"],
        flags: {}
      }
    ],
    regions: []
  };

  const { blueprint, integrityReport } = serializeSelection({
    scene: mockScene,
    selection,
    anchor: { x: 1500, y: 1500 },
    baseElevation: 0,
    meta: { name: "Tent Prefab", category: "Lager & Zelte", tags: ["zelt", " ZELT ", "dach"] }
  });

  const validation = validateBlueprint(blueprint);
  assert.equal(validation.valid, true);
  assert.deepEqual(blueprint.tags, ["zelt", "dach"]);
  assert.equal(blueprint.stats.total, 5);
  assert.equal(blueprint.stats.hasFaNexus, true);
  assert.equal(blueprint.stats.hasMatt, true);
  assert.equal(blueprint.stats.hasOverhead, true);

  // Tile 1 normalized relative to (1500, 1500) (v14 center-anchored tile -> relative x=0, y=0)
  const t1 = blueprint.documents.tiles[0];
  assert.equal(t1.data.x, 0);
  assert.equal(t1.data.y, 0);
  assert.equal(t1.data.locked, false);
  assert.equal(t1.data._id, undefined);
  assert.equal(t1.data.levels, undefined);
  assert.equal(t1.data.flags["pp-prefabs"], undefined);
  assert.equal(t1.data.flags["fa-nexus"].placementLevelId, undefined);
  assert.equal(t1.data.flags["fa-nexus"].shadow, true);
  assert.equal(t1.data.flags["monks-active-tiles"].history, undefined);
  assert.equal(t1.data.flags["monks-active-tiles"].actions[0].data.entity.id, "{{pp-ref:wall_1}}");

  // Tile 2 roof preserved with elevationOffset = 10 & array occlusion.modes
  const t2 = blueprint.documents.tiles[1];
  assert.equal(t2.elevationOffset, 10);
  assert.deepEqual(t2.data.occlusion.modes, [1]);

  // Token volatile fields stripped + actorMeta captured
  const tok = blueprint.documents.tokens[0];
  assert.equal(tok.data._movementHistory, undefined);
  assert.equal(tok.data._regions, undefined);
  assert.equal(tok.data.level, undefined);
  assert.equal(tok.actorMeta.actorId, "ActorGuard000001");

  // FA Nexus scene compositionRegistry relationship captured with placeholders
  const rels = blueprint.moduleData["fa-nexus"].compositionRelationships;
  assert.equal(rels.length, 1);
  assert.equal(rels[0].ownerUuid, "{{pp-ref:tile_1}}");
  assert.equal(rels[0].dependentUuid, "{{pp-ref:wall_1}}");

  // Integrity report includes internal links, FA Nexus, overhead, and world actor warning
  assert.equal(integrityReport.internalLinkCount, 1);
  assert.equal(integrityReport.worldActorCount, 1);

  const meta = extractMeta(blueprint);
  assert.equal(meta.gridCols, 2);
  assert.equal(meta.gridRows, 2);
});
