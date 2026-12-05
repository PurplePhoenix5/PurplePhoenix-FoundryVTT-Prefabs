import test from "node:test";
import assert from "node:assert/strict";

import {
  computeDocumentBounds,
  normalizeAngle,
  snapAnchor,
  transformLightData,
  transformPoint,
  transformRegionShape,
  transformSoundData,
  transformTileData,
  transformTokenData,
  transformWallData
} from "../scripts/core/transform.js";

test("transformPoint rotates 90 deg CW around anchor in Foundry Y-down coordinates", () => {
  const p = transformPoint(100, 0, {
    targetAnchor: { x: 500, y: 500 },
    rotationDeg: 90
  });
  assert.equal(Math.round(p.x), 500);
  assert.equal(Math.round(p.y), 600);
});

test("transformPoint applies scale -> flipX -> rotate -> translate", () => {
  const p = transformPoint(100, 50, {
    targetAnchor: { x: 1000, y: 1000 },
    scale: 2,
    flipX: true,
    rotationDeg: 90
  });
  // scale: (200, 100) -> flipX: (-200, 100) -> rot 90 CW: (-100, -200) -> translate: (900, 800)
  assert.equal(Math.round(p.x), 900);
  assert.equal(Math.round(p.y), 800);
});

test("transformTileData rotates and flips Foundry v14 center-anchored tiles around the prefab anchor", () => {
  // In Foundry v14, Tile.x / Tile.y is the tile's anchor point (default anchorX=0.5, anchorY=0.5 = center).
  const tile = {
    x: 100,
    y: 0,
    width: 200,
    height: 100,
    rotation: 30,
    texture: { src: "a.webp", anchorX: 0.5, anchorY: 0.5, scaleX: 1, scaleY: 1 }
  };
  const rotated = transformTileData(tile, {
    targetAnchor: { x: 1000, y: 1000 },
    rotationDeg: 90,
    flipX: true,
    scale: 1
  });
  // Center is (100, 0) -> flipX: (-100, 0) -> rot 90 CW: (0, -100) -> world center (1000, 900)
  assert.equal(rotated.x, 1000);
  assert.equal(rotated.y, 900);
  assert.equal(rotated.width, 200);
  assert.equal(rotated.height, 100);
  // Sprite angle with odd flip: -30 + 90 = 60
  assert.equal(rotated.rotation, 60);
  assert.equal(rotated.texture.scaleX, -1);
  assert.equal(rotated.texture.scaleY, 1);

  // Centered tile directly on anchor (1000, 1000) must NOT drift when flipped or rotated
  const centered = { x: 1000, y: 1000, width: 400, height: 200, rotation: 0, texture: { anchorX: 0.5, anchorY: 0.5, scaleX: 1, scaleY: 1 } };
  const flippedInPlace = transformTileData(centered, {
    originAnchor: { x: 1000, y: 1000 },
    targetAnchor: { x: 1000, y: 1000 },
    flipX: true
  });
  assert.equal(flippedInPlace.x, 1000);
  assert.equal(flippedInPlace.y, 1000);
  assert.equal(flippedInPlace.texture.scaleX, -1);

  const rotatedInPlace = transformTileData(centered, {
    originAnchor: { x: 1000, y: 1000 },
    targetAnchor: { x: 1000, y: 1000 },
    rotationDeg: 90
  });
  assert.equal(rotatedInPlace.x, 1000);
  assert.equal(rotatedInPlace.y, 1000);
  assert.equal(rotatedInPlace.rotation, 90);
});

test("transformTileData preserves FA Nexus drop shadow angle by default and rotates only when enabled", () => {
  const tile = {
    x: -50,
    y: -50,
    width: 100,
    height: 100,
    rotation: 0,
    flags: { "fa-nexus": { shadow: true, shadowOffsetAngle: 45 } }
  };
  const keepGlobal = transformTileData(tile, { targetAnchor: { x: 500, y: 500 }, rotationDeg: 90, rotateFaNexusShadows: false });
  assert.equal(keepGlobal.flags["fa-nexus"].shadowOffsetAngle, 45);

  const rotateShadow = transformTileData(tile, { targetAnchor: { x: 500, y: 500 }, rotationDeg: 90, rotateFaNexusShadows: true });
  assert.equal(rotateShadow.flags["fa-nexus"].shadowOffsetAngle, 135);
});

test("transformWallData flips one-way dir and door swing on odd mirror", () => {
  const wall = {
    c: [0, -100, 100, -100],
    dir: 1,
    door: 1,
    animation: { type: "swing", direction: 1, flip: false }
  };
  const flipped = transformWallData(wall, { targetAnchor: { x: 400, y: 400 }, flipX: true });
  assert.deepEqual(flipped.c, [400, 300, 300, 300]);
  assert.equal(flipped.dir, 2);
  assert.equal(flipped.animation.direction, -1);
  assert.equal(flipped.animation.flip, true);

  // Double flip (flipX + flipY = 180° rotation) preserves handedness
  const doubleFlipped = transformWallData(wall, { targetAnchor: { x: 400, y: 400 }, flipX: true, flipY: true });
  assert.equal(doubleFlipped.dir, 1);
  assert.equal(doubleFlipped.animation.direction, 1);
  assert.equal(doubleFlipped.animation.flip, false);
});

test("transformLightData & transformSoundData keep grid-unit radii unscaled and mirror directional light angles", () => {
  const light = { x: 100, y: 0, rotation: 30, config: { dim: 40, bright: 20, angle: 90 } };
  const moved = transformLightData(light, { targetAnchor: { x: 500, y: 500 }, scale: 1.5, flipY: true, rotationDeg: 90 });
  assert.equal(moved.x, 500);
  assert.equal(moved.y, 650);
  // Directional: flipY => 180 - 30 = 150, +90 => 240
  assert.equal(moved.rotation, 240);
  assert.equal(moved.config.dim, 40);
  assert.equal(moved.config.bright, 20);

  const sound = { x: -50, y: 50, radius: 30 };
  const movedSound = transformSoundData(sound, { targetAnchor: { x: 500, y: 500 }, scale: 2 });
  assert.equal(movedSound.x, 400);
  assert.equal(movedSound.y, 600);
  assert.equal(movedSound.radius, 30);
});

test("transformTokenData swaps non-square dimensions on 90 deg rotation and adjusts pixel footprint", () => {
  const token = { x: -100, y: -50, width: 2, height: 1, rotation: 0, lockRotation: false };
  // Center is (0, 0) in 100px grid
  const placed = transformTokenData(token, {
    targetAnchor: { x: 500, y: 500 },
    rotationDeg: 90,
    srcGridSize: 100,
    dstGridSize: 70,
    scale: 0.7
  });
  assert.equal(placed.width, 1);
  assert.equal(placed.height, 2);
  assert.equal(placed.x, Math.round(500 - 35));
  assert.equal(placed.y, Math.round(500 - 70));
  assert.equal(placed.rotation, 90);
});

test("transformRegionShape handles all 10 Foundry v14 shape types", () => {
  const opts = { targetAnchor: { x: 1000, y: 1000 }, rotationDeg: 90, scale: 1, srcGridSize: 100, dstGridSize: 100 };

  const rect = transformRegionShape({ type: "rectangle", x: 0, y: 0, width: 200, height: 100, anchorX: 0, anchorY: 0, rotation: 0 }, opts);
  assert.equal(rect.rotation, 90);
  assert.equal(rect.width, 200);
  assert.equal(rect.height, 100);
  // Original center (100, 50) -> rot 90 CW -> (-50, 100) -> world (950, 1100)
  // Reconstructed center from (rect.x, rect.y) rotated 90° must match (950, 1100):
  const rad = Math.PI / 2;
  const cx = rect.x + (100 * Math.cos(rad) - 50 * Math.sin(rad));
  const cy = rect.y + (100 * Math.sin(rad) + 50 * Math.cos(rad));
  assert.equal(Math.round(cx), 950);
  assert.equal(Math.round(cy), 1100);

  const circle = transformRegionShape({ type: "circle", x: 100, y: 0, radius: 50 }, { ...opts, scale: 2 });
  assert.equal(circle.x, 1000);
  assert.equal(circle.y, 1200);
  assert.equal(circle.radius, 100);

  const ellipse = transformRegionShape({ type: "ellipse", x: 0, y: 100, radiusX: 60, radiusY: 30, rotation: 15 }, opts);
  assert.equal(ellipse.x, 900);
  assert.equal(ellipse.y, 1000);
  assert.equal(ellipse.rotation, 105);

  const ring = transformRegionShape({ type: "ring", x: 50, y: 0, radius: 80, innerWidth: 10, outerWidth: 20 }, { ...opts, scale: 2 });
  assert.equal(ring.radius, 160);
  assert.equal(ring.innerWidth, 20);
  assert.equal(ring.outerWidth, 40);

  const cone = transformRegionShape({ type: "cone", x: 0, y: 0, radius: 100, angle: 60, rotation: 45, curvature: "round" }, opts);
  assert.equal(cone.rotation, 135);

  const line = transformRegionShape({ type: "line", x: 0, y: 0, length: 200, width: 20, rotation: 0 }, opts);
  assert.equal(line.rotation, 90);

  const poly = transformRegionShape({ type: "polygon", points: [0, 0, 100, 0, 100, 100], origin: { x: 50, y: 50 } }, opts);
  assert.deepEqual(poly.points, [1000, 1000, 1000, 1100, 900, 1100]);
  assert.deepEqual(poly.origin, { x: 950, y: 1050 });

  const emanation = transformRegionShape({ type: "emanation", base: { type: "circle", x: 50, y: 0, radius: 25 }, radius: 50 }, { ...opts, scale: 2 });
  assert.equal(emanation.radius, 100);
  assert.equal(emanation.base.radius, 50);

  const tokenShape = transformRegionShape({ type: "token", x: -50, y: -50, width: 1, height: 1, shape: 0 }, opts);
  assert.equal(tokenShape.x, 950);
  assert.equal(tokenShape.y, 950);

  const gridShape = transformRegionShape({ type: "grid", offsets: [{ i: 0, j: 0 }], origin: null }, {
    targetAnchor: { x: 500, y: 500 },
    rotationDeg: 0,
    scale: 1,
    srcGridSize: 100,
    dstGridSize: 100
  });
  assert.deepEqual(gridShape.offsets, [{ i: 5, j: 5 }]);
});

test("snapAnchor supports grid, half, center, and free modes", () => {
  assert.deepEqual(snapAnchor({ x: 142, y: 187 }, 100, "grid"), { x: 100, y: 200 });
  assert.deepEqual(snapAnchor({ x: 142, y: 187 }, 100, "half"), { x: 150, y: 200 });
  assert.deepEqual(snapAnchor({ x: 142, y: 187 }, 100, "center"), { x: 150, y: 150 });
  assert.deepEqual(snapAnchor({ x: 142.6, y: 187.2 }, 100, "free"), { x: 143, y: 187 });
  assert.equal(normalizeAngle(-90), 270);
});

test("computeDocumentBounds covers Foundry v14 center-anchored tiles and walls", () => {
  const bounds = computeDocumentBounds({
    tiles: [{ data: { x: 0, y: 0, width: 100, height: 100, rotation: 0, texture: { anchorX: 0.5, anchorY: 0.5 } } }],
    walls: [{ data: { c: [-200, 0, 200, 150] } }],
    lights: [],
    sounds: [],
    tokens: [],
    regions: []
  }, 100);
  assert.deepEqual(bounds, { minX: -200, minY: -50, maxX: 200, maxY: 150, width: 400, height: 200 });
});

function spriteLinearMatrix(rotDeg, sx, sy) {
  const rad = (rotDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  // PIXI / Foundry PrimarySpriteMesh: R(rot) * Diag(sx, sy)
  return [c * sx, -s * sy, s * sx, c * sy];
}

function mul2x2(a, b) {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3]
  ];
}

function assertMatrixClose(actual, expected, msg) {
  for (let i = 0; i < 4; i += 1) {
    assert.ok(Math.abs(actual[i] - expected[i]) < 1e-6, `${msg}: idx ${i} got ${actual[i]} expected ${expected[i]}`);
  }
}

test("transformTileData & transformTokenData match exact 2x2 world-space flip matrices for all rotations and signs", () => {
  const angles = [0, 30, 45, 90, 135, 180, 225, 270, 315];
  const signs = [[1, 1], [-1, 1], [1, -1], [-1, -1]];
  const flipCases = [
    { flipX: true, flipY: false, mat: [-1, 0, 0, 1] },
    { flipX: false, flipY: true, mat: [1, 0, 0, -1] },
    { flipX: true, flipY: true, mat: [-1, 0, 0, -1] }
  ];

  for (const rot of angles) {
    for (const [sx, sy] of signs) {
      const m0 = spriteLinearMatrix(rot, sx, sy);
      for (const fc of flipCases) {
        const expected = mul2x2(fc.mat, m0);

        const tile = {
          x: 1120,
          y: 940,
          width: 200,
          height: 100,
          rotation: rot,
          texture: { src: "t.webp", anchorX: 0.5, anchorY: 0.5, scaleX: sx, scaleY: sy }
        };
        const outTile = transformTileData(tile, {
          originAnchor: { x: 1000, y: 1000 },
          targetAnchor: { x: 1000, y: 1000 },
          flipX: fc.flipX,
          flipY: fc.flipY
        });
        assertMatrixClose(
          spriteLinearMatrix(outTile.rotation, outTile.texture.scaleX, outTile.texture.scaleY),
          expected,
          `Tile rot=${rot} scale=(${sx},${sy}) flip=(${fc.flipX},${fc.flipY})`
        );
        assert.equal(outTile.x, fc.flipX ? 880 : 1120);
        assert.equal(outTile.y, fc.flipY ? 1060 : 940);

        const token = {
          x: 1070,
          y: 890,
          width: 1,
          height: 1,
          rotation: rot,
          lockRotation: false,
          texture: { src: "k.webp", scaleX: sx, scaleY: sy }
        };
        const outTok = transformTokenData(token, {
          originAnchor: { x: 1000, y: 1000 },
          targetAnchor: { x: 1000, y: 1000 },
          flipX: fc.flipX,
          flipY: fc.flipY,
          srcGridSize: 100,
          dstGridSize: 100
        });
        assertMatrixClose(
          spriteLinearMatrix(outTok.rotation, outTok.texture.scaleX, outTok.texture.scaleY),
          expected,
          `Token rot=${rot} scale=(${sx},${sy}) flip=(${fc.flipX},${fc.flipY})`
        );
      }
    }
  }
});

test("transformTileData normalizes non-central anchor (0,0) to (0.5,0.5) on flip without drifting center", () => {
  // Top-left anchored 200x100 tile at (1000, 1000) has geometric center (1100, 1050)
  const tile = {
    x: 1000,
    y: 1000,
    width: 200,
    height: 100,
    rotation: 0,
    texture: { src: "a.webp", anchorX: 0, anchorY: 0, scaleX: 1, scaleY: 1 }
  };
  const flippedH = transformTileData(tile, {
    originAnchor: { x: 1000, y: 1000 },
    targetAnchor: { x: 1000, y: 1000 },
    flipX: true
  });
  // Mirrored center across x=1000 is (900, 1050), normalized to anchor (0.5, 0.5)
  assert.equal(flippedH.texture.anchorX, 0.5);
  assert.equal(flippedH.texture.anchorY, 0.5);
  assert.equal(flippedH.texture.scaleX, -1);
  assert.equal(flippedH.x, 900);
  assert.equal(flippedH.y, 1050);

  // Flipping back H returns to original center (1100, 1050) with scaleX = +1
  const back = transformTileData(flippedH, {
    originAnchor: { x: 1000, y: 1000 },
    targetAnchor: { x: 1000, y: 1000 },
    flipX: true
  });
  assert.equal(back.x, 1100);
  assert.equal(back.y, 1050);
  assert.equal(back.texture.scaleX, 1);
});

test("transformRegionShape reflects East-zero cone and line angles accurately", () => {
  // Cone pointing NE-ish (30° CW from East)
  const cone = { type: "cone", x: 100, y: 0, radius: 100, angle: 60, rotation: 30 };
  const coneFlipX = transformRegionShape(cone, { targetAnchor: { x: 500, y: 500 }, flipX: true });
  assert.equal(coneFlipX.x, 400);
  assert.equal(coneFlipX.rotation, 150);

  const coneFlipY = transformRegionShape(cone, { targetAnchor: { x: 500, y: 500 }, flipY: true });
  assert.equal(coneFlipY.x, 600);
  assert.equal(coneFlipY.rotation, 330);

  const line = { type: "line", x: 0, y: 50, length: 200, width: 20, rotation: 60 };
  const lineFlipX = transformRegionShape(line, { targetAnchor: { x: 500, y: 500 }, flipX: true });
  assert.equal(lineFlipX.rotation, 120);
  const lineFlipY = transformRegionShape(line, { targetAnchor: { x: 500, y: 500 }, flipY: true });
  assert.equal(lineFlipY.rotation, 300);
});

test("computeDocumentBounds accurately encompasses emanation radius and directional line shapes", () => {
  const emanationBounds = computeDocumentBounds({
    regions: [{
      data: {
        shapes: [{
          type: "emanation",
          radius: 150,
          base: { type: "circle", x: 100, y: 200, radius: 50 }
        }]
      }
    }]
  }, 100);
  assert.deepEqual(emanationBounds, { minX: -100, minY: 0, maxX: 300, maxY: 400, width: 400, height: 400 });

  // East-pointing line (rotation = 0) of length 300 and width 20 starting at (100, 200)
  const lineBounds = computeDocumentBounds({
    regions: [{
      data: {
        shapes: [{ type: "line", x: 100, y: 200, length: 300, width: 20, rotation: 0 }]
      }
    }]
  }, 100);
  assert.deepEqual(lineBounds, { minX: 100, minY: 190, maxX: 400, maxY: 210, width: 300, height: 20 });
});
