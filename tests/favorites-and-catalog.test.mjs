import test from "node:test";
import assert from "node:assert/strict";

import { normalizeFavoritesData, toggleFavoriteKey } from "../scripts/storage/favorites.js";
import {
  buildFolderTree,
  filterCatalogItems,
  formatGridBadge,
  isVideoPath,
  normalizeFolderPath,
  resolveStaticThumbnailUrl
} from "../scripts/integrations/fa-nexus-bridge.js";

test("normalizeFavoritesData deduplicates and sanitizes all three buckets", () => {
  const clean = normalizeFavoritesData({
    prefabs: [" pf_1 ", "pf_2", "pf_1", "", null],
    assets: ["assets:camp/fire", "assets:camp/fire"],
    tokens: ["tokens:wolf"]
  });
  assert.deepEqual(clean, {
    prefabs: ["pf_1", "pf_2"],
    assets: ["assets:camp/fire"],
    tokens: ["tokens:wolf"]
  });
});

test("toggleFavoriteKey adds new items to front and removes existing items cleanly", () => {
  const step1 = toggleFavoriteKey({}, "assets", "assets:fire");
  assert.equal(step1.isFavorite, true);
  assert.deepEqual(step1.data.assets, ["assets:fire"]);

  const step2 = toggleFavoriteKey(step1.data, "assets", "assets:tent");
  assert.equal(step2.isFavorite, true);
  assert.deepEqual(step2.data.assets, ["assets:tent", "assets:fire"]);

  const step3 = toggleFavoriteKey(step2.data, "assets", "assets:fire");
  assert.equal(step3.isFavorite, false);
  assert.deepEqual(step3.data.assets, ["assets:tent"]);
});

test("buildFolderTree computes hierarchical counts and respects expandedPaths", () => {
  const items = [
    { folder: "Nature/Trees/Pine" },
    { folder: "Nature/Trees/Oak" },
    { folder: "Nature/Rocks" },
    { folder: "Camp/Fire" },
    { folder: "" }
  ];

  // Collapsed root shows only top-level sorted alphabetically
  const collapsed = buildFolderTree(items, { expandedPaths: new Set() });
  assert.deepEqual(
    collapsed.map((r) => [r.path, r.depth, r.count, r.hasChildren, r.expanded]),
    [
      ["Camp", 0, 1, true, false],
      ["Nature", 0, 3, true, false]
    ]
  );

  // Expanding Nature reveals Rocks and Trees (with Trees still collapsed)
  const expanded = buildFolderTree(items, { expandedPaths: new Set(["nature"]) });
  assert.deepEqual(
    expanded.map((r) => [r.path, r.depth, r.count, r.hasChildren]),
    [
      ["Camp", 0, 1, true],
      ["Nature", 0, 3, true],
      ["Nature/Rocks", 1, 1, false],
      ["Nature/Trees", 1, 2, true]
    ]
  );
});

test("filterCatalogItems combines query tokens, folder prefix, favorites, and locked-premium filter", () => {
  const items = [
    {
      key: "assets:camp/campfire_lit",
      folder: "Camp/Fire",
      folderLower: "camp/fire",
      locked: false,
      searchText: "campfire lit camp/fire fire light"
    },
    {
      key: "assets:camp/campfire_unlit",
      folder: "Camp/Fire",
      folderLower: "camp/fire",
      locked: true,
      searchText: "campfire unlit camp/fire fire"
    },
    {
      key: "assets:nature/pine_tree",
      folder: "Nature/Trees",
      folderLower: "nature/trees",
      locked: false,
      searchText: "pine tree nature/trees"
    }
  ];

  // Default hides locked premium
  const freeOnly = filterCatalogItems(items, { showLockedPremium: false });
  assert.equal(freeOnly.length, 2);

  // Multi-word AND search + folder prefix
  const searchCamp = filterCatalogItems(items, {
    query: "camp fire",
    folderLower: "camp",
    showLockedPremium: true
  });
  assert.equal(searchCamp.length, 2);

  // Favorites-only filter
  const favOnly = filterCatalogItems(items, {
    favoritesOnly: true,
    favoriteKeys: new Set(["assets:nature/pine_tree"]),
    showLockedPremium: false
  });
  assert.deepEqual(favOnly.map((i) => i.key), ["assets:nature/pine_tree"]);

  assert.equal(normalizeFolderPath("\\Camp//Fire/"), "Camp/Fire");
  assert.equal(formatGridBadge(1.5, 2), "1.5×2");

  // Main-color-only filter collapses secondary variants while keeping main variants & standalone items
  const colorItems = [
    { key: "assets:tent_red", locked: false, hasColorVariants: true, isMainColor: true, searchText: "tent red" },
    { key: "assets:tent_blue", locked: false, hasColorVariants: true, isMainColor: false, searchText: "tent blue" },
    { key: "assets:anvil", locked: false, hasColorVariants: false, isMainColor: true, searchText: "anvil" }
  ];
  const mainOnly = filterCatalogItems(colorItems, { mainColorOnly: true });
  assert.deepEqual(mainOnly.map((i) => i.key), ["assets:tent_red", "assets:anvil"]);
});

test("isVideoPath and resolveStaticThumbnailUrl prevent video URLs from being placed in <img> tags", () => {
  assert.equal(isVideoPath("Animations/Torch_Flame.webm"), true);
  assert.equal(isVideoPath("https://r2-public.forgotten-adventures.net/assets/thumbnails/fire.webm?v=2"), true);
  assert.equal(isVideoPath("fx/portal.MP4"), true);
  assert.equal(isVideoPath("props/table.webp"), false);

  // Local .webm without an image thumbnail must return "" so the browser renders <video>
  assert.equal(
    resolveStaticThumbnailUrl({ source: "local", isVideo: true, rawThumbUrl: "", path: "modules/jb2a/fire.webm" }),
    ""
  );

  // Cloud .webm whose R2 thumbnail URL also ends in .webm must return "" (not an unrenderable <img>)
  assert.equal(
    resolveStaticThumbnailUrl({
      source: "cloud",
      isVideo: true,
      rawThumbUrl: "https://r2-public.forgotten-adventures.net/assets/thumbnails/Animations/fire.webm",
      path: "Animations/fire.webm"
    }),
    ""
  );

  // Static image thumbnails for local or cloud items are preserved
  assert.equal(
    resolveStaticThumbnailUrl({
      source: "local",
      isVideo: true,
      rawThumbUrl: "modules/fa-nexus/cache/fire_thumb.webp",
      path: "modules/fa-nexus/fire.webm"
    }),
    "modules/fa-nexus/cache/fire_thumb.webp"
  );
  assert.equal(
    resolveStaticThumbnailUrl({
      source: "local",
      isVideo: false,
      rawThumbUrl: "",
      path: "modules/my-assets/chair.webp"
    }),
    "modules/my-assets/chair.webp"
  );
});
