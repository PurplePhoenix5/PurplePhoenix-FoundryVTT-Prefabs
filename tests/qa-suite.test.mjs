import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MODULE_ID } from "../scripts/constants.js";
import { parseImportJson } from "../scripts/storage/import-export.js";
import { buildPlacementPayload } from "../scripts/core/placement-engine.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const builtinPath = path.join(repoRoot, "examples", "builtin-prefabs.pp-prefab.json");

function mockScene(id = "TargetScene00001", gridSize = 100) {
  return {
    id,
    grid: { size: gridSize, distance: 5, units: "ft" },
    initialLevel: "lvlGround0000001",
    levels: new Map([["lvlGround0000001", { id: "lvlGround0000001", elevation: { bottom: 0, top: 10 } }]]),
    tiles: new Map(),
    walls: new Map(),
    lights: new Map(),
    sounds: new Map(),
    tokens: new Map(),
    regions: new Map()
  };
}

test("built-in Small Eastern House prefab parses cleanly and all bundled artwork assets exist", () => {
  const raw = fs.readFileSync(builtinPath, "utf8");
  const parsed = parseImportJson(raw);
  assert.equal(parsed.valid, true, `Parse errors: ${parsed.errors.join(", ")}`);
  assert.equal(parsed.prefabs.length, 1);

  const house = parsed.prefabs[0];
  assert.equal(house.id, "pf_builtin_eastern_house");
  assert.equal(house.stats.hasMatt, true);
  assert.equal(house.documents.tokens.length, 3);
  assert.equal(house.documents.regions.length, 4);

  // Verify every bundled `modules/pp-prefabs/...` asset referenced by the blueprint exists on disk
  const assetRefs = new Set([house.thumbnail]);
  for (const t of house.documents.tiles) {
    if (t.data?.texture?.src?.startsWith(`modules/${MODULE_ID}/`)) assetRefs.add(t.data.texture.src);
    for (const f of t.data?.flags?.["monks-active-tiles"]?.files || []) {
      if (f.name?.startsWith(`modules/${MODULE_ID}/`)) assetRefs.add(f.name);
    }
  }
  for (const ref of assetRefs) {
    const rel = ref.slice(`modules/${MODULE_ID}/`.length);
    assert.equal(fs.existsSync(path.join(repoRoot, rel)), true, `Missing bundled asset: ${ref}`);
  }

  // Lights must be subtle & soft (no saturated color blowout)
  for (const l of house.documents.lights) {
    assert.ok(l.data.config.alpha <= 0.2, `Light ${l.localId} alpha too intense: ${l.data.config.alpha}`);
    assert.ok(l.data.config.luminosity <= 0.3, `Light ${l.localId} luminosity too intense: ${l.data.config.luminosity}`);
  }

  // All 3 tokens reference the official D&D 2024 Modern SRD Commoner compendium actor
  for (const tok of house.documents.tokens) {
    assert.equal(tok.actorMeta.compendiumUuid, "Compendium.dnd5e.actors24.Actor.mmCommoner000000");
    assert.equal(tok.data.texture.src, "systems/dnd5e/tokens/humanoid/Commoner.webp");
  }
});

test("built-in Small Eastern House isolates Tagger tags per placed instance, resolves Commoner actors, and keeps stairs/doors accurate under all rotations and flips", () => {
  const { prefabs } = parseImportJson(fs.readFileSync(builtinPath, "utf8"));
  const house = prefabs[0];

  const configs = [
    { rotationDeg: 0, flipX: false, flipY: false, gridSize: 100 },
    { rotationDeg: 90, flipX: false, flipY: false, gridSize: 100 },
    { rotationDeg: 180, flipX: true, flipY: false, gridSize: 70 },
    { rotationDeg: 270, flipX: false, flipY: true, gridSize: 140 }
  ];

  const compActors = new Map([["Compendium.dnd5e.actors24.Actor.mmCommoner000000", "WorldCommoner001"]]);

  for (const cfg of configs) {
    const payload = buildPlacementPayload({
      blueprint: house,
      targetScene: mockScene("SceneHouse000001", cfg.gridSize),
      targetAnchor: { x: 1500, y: 1500 },
      rotationDeg: cfg.rotationDeg,
      flipX: cfg.flipX,
      flipY: cfg.flipY,
      scaleToTargetGrid: true,
      worldActors: new Map([["WorldCommoner001", { id: "WorldCommoner001" }]]),
      compendiumActorMap: compActors
    });

    const serialized = JSON.stringify(payload.preparedByType);
    assert.equal(serialized.includes("{{pp-ref:"), false);
    assert.equal(serialized.includes("{{pp-id:"), false);
    assert.equal(serialized.includes("{{pp-tag:"), false);
    assert.equal(serialized.includes("__ppRelCoord"), false);
    assert.equal(payload.warnings.length, 0);

    // Every Commoner token binds cleanly to the resolved World Actor
    for (const tok of payload.preparedByType.tokens) {
      assert.equal(tok.actorId, "WorldCommoner001");
      assert.equal(tok.actorLink, false);
    }

    // Verify all 4 stair MATT tiles target a matching Tagger landing marker Tile present in this same instance
    const tileTags = new Set();
    for (const t of payload.preparedByType.tiles) {
      for (const tag of t.flags?.tagger?.tags || []) tileTags.add(tag);
    }
    const stairTeleports = payload.preparedByType.tiles
      .flatMap((t) => t.flags?.["monks-active-tiles"]?.actions || [])
      .filter((a) => a.action === "teleport");
    assert.equal(stairTeleports.length, 4);
    for (const tp of stairTeleports) {
      assert.ok(tp.data.location.id.startsWith("tagger:"));
      const targetTag = tp.data.location.id.slice(7);
      assert.equal(tileTags.has(targetTag), true, `Missing landing tile with tag ${targetTag}`);
    }
  }

  // Two placed copies on the same scene get completely disjoint Tagger tags (doors & stairs never cross-trigger)
  const scene = mockScene("SceneHouseDual01", 100);
  const copyA = buildPlacementPayload({ blueprint: house, targetScene: scene, targetAnchor: { x: 1500, y: 1500 } });
  const copyB = buildPlacementPayload({ blueprint: house, targetScene: scene, targetAnchor: { x: 4000, y: 1500 } });

  const doorsA = copyA.preparedByType.walls.filter((w) => w.door === 1);
  const doorsB = copyB.preparedByType.walls.filter((w) => w.door === 1);
  assert.equal(doorsA.length, 5);
  assert.equal(doorsB.length, 5);

  const tagA = doorsA[0].flags.tagger.tags[0];
  const tagB = doorsB[0].flags.tagger.tags[0];
  assert.notEqual(tagA, tagB);
  assert.ok(doorsA.every((w) => w.flags.tagger.tags[0] === tagA));
  assert.ok(doorsB.every((w) => w.flags.tagger.tags[0] === tagB));

  // Verify the Lock-Tile targets the exact matching per-instance door tag with valid MATT v14 changedoor fields
  const lockTileA = copyA.preparedByType.tiles.find((t) => t.name.includes("Tür-Schloss"));
  const changeDoorActs = lockTileA.flags["monks-active-tiles"].actions.filter((a) => a.action === "changedoor");
  assert.equal(changeDoorActs.length, 2);
  assert.deepEqual(changeDoorActs.map((a) => a.data.state).sort(), ["CLOSED", "LOCKED"]);
  for (const act of changeDoorActs) {
    assert.equal(act.data.entity.id, `tagger:${tagA}`);
    assert.equal(act.data.type, "nothing");
    assert.equal(act.data.movement, "nothing");
    assert.equal(act.data.light, "nothing");
    assert.equal(act.data.sight, "nothing");
    assert.equal(act.data.sound, "nothing");
  }
});
