import { MODULE_ID } from "../constants.js";

const BUCKETS = Object.freeze(["prefabs", "assets", "tokens"]);

/**
 * Normalize a persisted favorites structure into clean, deduplicated arrays per bucket.
 */
export function normalizeFavoritesData(raw) {
  const out = { prefabs: [], assets: [], tokens: [] };
  if (!raw || typeof raw !== "object") return out;
  for (const bucket of BUCKETS) {
    const arr = Array.isArray(raw[bucket]) ? raw[bucket] : [];
    const seen = new Set();
    for (const entry of arr) {
      const key = String(entry || "").trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out[bucket].push(key);
    }
  }
  return out;
}

/**
 * Pure toggle helper (unit-testable without Foundry runtime).
 */
export function toggleFavoriteKey(rawData, bucket, key) {
  const data = normalizeFavoritesData(rawData);
  const cleanBucket = BUCKETS.includes(bucket) ? bucket : "prefabs";
  const cleanKey = String(key || "").trim();
  if (!cleanKey) return { data, isFavorite: false };

  const idx = data[cleanBucket].indexOf(cleanKey);
  let isFavorite;
  if (idx >= 0) {
    data[cleanBucket].splice(idx, 1);
    isFavorite = false;
  } else {
    data[cleanBucket].unshift(cleanKey);
    isFavorite = true;
  }
  return { data, isFavorite };
}

/**
 * Client-scoped Favorites manager for Prefabs, FA Assets (Tiles), and FA Tokens.
 */
export class FavoritesStore {
  static _readRaw() {
    try {
      return game?.settings?.get?.(MODULE_ID, "favorites") || {};
    } catch {
      return {};
    }
  }

  static getAll() {
    return normalizeFavoritesData(this._readRaw());
  }

  static getSet(bucket) {
    const all = this.getAll();
    return new Set(all[bucket] || []);
  }

  static has(bucket, key) {
    if (!key) return false;
    return this.getSet(bucket).has(String(key).trim());
  }

  static count(bucket) {
    const all = this.getAll();
    return (all[bucket] || []).length;
  }

  static async toggle(bucket, key) {
    const { data, isFavorite } = toggleFavoriteKey(this._readRaw(), bucket, key);
    if (game?.settings?.set) {
      await game.settings.set(MODULE_ID, "favorites", data);
    }
    Hooks.callAll("ppPrefabsFavoritesChanged", { bucket, key, isFavorite, data });
    return isFavorite;
  }
}
