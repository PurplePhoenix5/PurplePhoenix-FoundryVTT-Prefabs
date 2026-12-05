import test from "node:test";
import assert from "node:assert/strict";

import { MODULE_ID } from "../scripts/constants.js";
import {
  isTrustedAutomationOrUndo,
  shouldBlockLinkedMemberDelete,
  shouldBlockLinkedMemberUpdate
} from "../scripts/core/member-guard.js";
import {
  getInstanceBounds,
  transformPlacedInstance
} from "../scripts/core/placement-engine.js";

test("linked Tokens can always be unlocked, moved, resized, re-locked, and deleted once unlocked", () => {
  const lockedToken = { id: "tok1", locked: true };
  const unlockedToken = { id: "tok2", locked: false };

  // Unlocking via TokenHUD must ALWAYS succeed, even when the parent Prefab is locked
  assert.equal(shouldBlockLinkedMemberUpdate("Token", lockedToken, { locked: false }), false);

  // Moving/deleting a still-locked linked Token stays protected
  assert.equal(shouldBlockLinkedMemberUpdate("Token", lockedToken, { x: 500, y: 600 }), true);
  assert.equal(shouldBlockLinkedMemberUpdate("Token", lockedToken, { rotation: 90 }), true);
  assert.equal(shouldBlockLinkedMemberDelete("Token", lockedToken), true);

  // Once unlocked, all gameplay updates & deletion succeed freely
  assert.equal(shouldBlockLinkedMemberUpdate("Token", unlockedToken, { x: 800, y: 900 }), false);
  assert.equal(shouldBlockLinkedMemberUpdate("Token", unlockedToken, { rotation: 180, width: 2 }), false);
  assert.equal(shouldBlockLinkedMemberDelete("Token", unlockedToken), false);

  // Re-locking an unlocked Token via TokenHUD succeeds
  assert.equal(shouldBlockLinkedMemberUpdate("Token", unlockedToken, { locked: true }), false);

  // Simultaneous unlock + move succeeds
  assert.equal(shouldBlockLinkedMemberUpdate("Token", lockedToken, { locked: false, x: 400 }), false);
});

test("non-Token linked members keep full native-layer lock protection while Wall doors stay toggleable", () => {
  assert.equal(shouldBlockLinkedMemberUpdate("Tile", { locked: true }, { locked: false }), true);
  assert.equal(shouldBlockLinkedMemberUpdate("Tile", { locked: true }, { x: 200 }), true);
  assert.equal(shouldBlockLinkedMemberDelete("Tile", { locked: false }), true);

  assert.equal(shouldBlockLinkedMemberUpdate("AmbientLight", { locked: true }, { locked: false }), true);
  assert.equal(shouldBlockLinkedMemberUpdate("AmbientSound", { locked: true }, { locked: false }), true);
  assert.equal(shouldBlockLinkedMemberUpdate("Region", { locked: true }, { locked: false }), true);

  // Wall doors can still open/close (`ds`), while wall endpoints (`c`) stay protected
  assert.equal(shouldBlockLinkedMemberUpdate("Wall", {}, { ds: 1 }), false);
  assert.equal(shouldBlockLinkedMemberUpdate("Wall", {}, { c: [0, 0, 100, 100] }), true);
  assert.equal(shouldBlockLinkedMemberDelete("Wall", {}), true);
});

test("transformPlacedInstance & getInstanceBounds leave explicitly unlocked Tokens independent", async () => {
  const instId = "inst_guard_test_1";
  const tile = {
    id: "tileA",
    x: 100,
    y: 100,
    width: 100,
    height: 100,
    rotation: 0,
    locked: true,
    texture: { anchorX: 0.5, anchorY: 0.5, scaleX: 1, scaleY: 1 },
    flags: { [MODULE_ID]: { instanceId: instId } }
  };
  const lockedGuard = {
    id: "tokLocked",
    x: 100,
    y: 100,
    width: 1,
    height: 1,
    rotation: 0,
    locked: true,
    texture: { scaleX: 1, scaleY: 1 },
    flags: { [MODULE_ID]: { instanceId: instId } }
  };
  const unlockedGuard = {
    id: "tokUnlocked",
    x: 2500,
    y: 2500,
    width: 1,
    height: 1,
    rotation: 0,
    locked: false,
    texture: { scaleX: 1, scaleY: 1 },
    flags: { [MODULE_ID]: { instanceId: instId } }
  };

  const recordedUpdates = [];
  const scene = {
    id: "SceneGuard000001",
    grid: { size: 100 },
    flags: {
      [MODULE_ID]: {
        instances: {
          [instId]: {
            instanceId: instId,
            anchor: { x: 150, y: 150 },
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
    tokens: [lockedGuard, unlockedGuard],
    regions: [],
    async updateEmbeddedDocuments(docName, updates) {
      recordedUpdates.push({ docName, updates });
    },
    async update() {}
  };

  // Bounds should NOT stretch to (2500, 2500) because tokUnlocked is unlocked
  const bounds = getInstanceBounds(scene, instId);
  assert.ok(bounds.maxX < 500, `Expected bounds not to include unlocked distant token, got maxX=${bounds.maxX}`);
  assert.ok(bounds.maxY < 500, `Expected bounds not to include unlocked distant token, got maxY=${bounds.maxY}`);

  // Moving the Prefab moves the tile & lockedGuard, but leaves unlockedGuard untouched
  await transformPlacedInstance(scene, instId, { targetAnchor: { x: 350, y: 150 } });

  const tokenBatch = recordedUpdates.find((u) => u.docName === "Token");
  assert.ok(tokenBatch, "Expected locked Token to be updated");
  assert.deepEqual(
    tokenBatch.updates.map((u) => u._id),
    ["tokLocked"]
  );
  assert.equal(tokenBatch.updates[0].x, 300);

  // Token-only prefab with all tokens unlocked still computes valid bounds via fallback
  scene.tiles = [];
  scene.tokens = [unlockedGuard];
  const fallbackBounds = getInstanceBounds(scene, instId);
  assert.equal(fallbackBounds.minX, 2500);
  assert.equal(fallbackBounds.minY, 2500);
});

test("member-guard permits MATT runtime spatial actions and Foundry core undo history without unlinking", () => {
  const lockedTile = { id: "tileTrap", locked: true };
  const lockedToken = { id: "tokNpc", locked: true };

  assert.equal(isTrustedAutomationOrUndo({}), false);
  assert.equal(isTrustedAutomationOrUndo({ ppPrefabsInternal: true }), true);
  assert.equal(isTrustedAutomationOrUndo({ isUndo: true }), true);
  assert.equal(isTrustedAutomationOrUndo({ tileTeleport: true }), true);
  assert.equal(isTrustedAutomationOrUndo({ originaltile: "TileTrigger12345" }), true);
  assert.equal(isTrustedAutomationOrUndo({ bypass: true }), true);

  // Manual edits remain blocked, while MATT move/rotation/teleport & Foundry undo succeed
  assert.equal(shouldBlockLinkedMemberUpdate("Tile", lockedTile, { rotation: 90 }, {}), true);
  assert.equal(shouldBlockLinkedMemberUpdate("Tile", lockedTile, { rotation: 90 }, { bypass: true }), false);
  assert.equal(shouldBlockLinkedMemberUpdate("Tile", lockedTile, { x: 400, y: 500 }, { originaltile: "t1" }), false);
  assert.equal(shouldBlockLinkedMemberUpdate("Token", lockedToken, { x: 900, y: 900 }, { tileTeleport: true }), false);
  assert.equal(shouldBlockLinkedMemberUpdate("Wall", {}, { c: [0, 0, 100, 0] }, { isUndo: true }), false);
  assert.equal(shouldBlockLinkedMemberDelete("Tile", lockedTile, { isUndo: true }), false);
});
