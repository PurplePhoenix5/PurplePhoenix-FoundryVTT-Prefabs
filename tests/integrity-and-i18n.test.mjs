import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { parseImportJson } from "../scripts/storage/import-export.js";

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function walkFiles(dir, exts) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

function flattenKeys(obj, prefix = "") {
  const out = new Set();
  for (const [k, v] of Object.entries(obj || {})) {
    const next = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const child of flattenKeys(v, next)) out.add(child);
    } else {
      out.add(next);
    }
  }
  return out;
}

test("module.json is valid and all referenced assets exist", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "module.json"), "utf8"));
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  assert.equal(manifest.id, "pp-prefabs");
  assert.equal(manifest.version, pkg.version, "module.json and package.json versions must match");
  assert.equal(manifest.persistentStorage, true);
  assert.equal(manifest.compatibility.minimum, "14");
  assert.equal(manifest.compatibility.verified, "14.370");
  assert.ok(manifest.manifest.endsWith("/releases/latest/download/module.json"));
  assert.ok(manifest.download.endsWith("/releases/latest/download/pp-prefabs.zip"));

  for (const rel of [...manifest.esmodules, ...manifest.styles, ...manifest.languages.map((l) => l.path)]) {
    assert.ok(fs.existsSync(path.join(repoRoot, rel)), `Missing manifest file: ${rel}`);
  }
});

test("all scripts pass Node ESM syntax check and every relative import resolves", async () => {
  const jsFiles = walkFiles(path.join(repoRoot, "scripts"), [".js"]);
  assert.ok(jsFiles.length >= 15);

  const importRegex = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;
  await Promise.all(jsFiles.map(async (file) => {
    await execFileAsync(process.execPath, ["--check", file]);

    const src = fs.readFileSync(file, "utf8");
    importRegex.lastIndex = 0;
    let match;
    while ((match = importRegex.exec(src)) !== null) {
      const resolved = path.resolve(path.dirname(file), match[1]);
      assert.ok(fs.existsSync(resolved), `Broken import "${match[1]}" in ${path.relative(repoRoot, file)}`);
    }
  }));
});

test("de.json and en.json have identical key sets and cover every PP_PREFABS.* key used in scripts and templates", () => {
  const de = JSON.parse(fs.readFileSync(path.join(repoRoot, "lang/de.json"), "utf8"));
  const en = JSON.parse(fs.readFileSync(path.join(repoRoot, "lang/en.json"), "utf8"));
  const deKeys = flattenKeys(de);
  const enKeys = flattenKeys(en);

  const missingInDe = [...enKeys].filter((k) => !deKeys.has(k));
  const missingInEn = [...deKeys].filter((k) => !enKeys.has(k));
  assert.deepEqual(missingInDe, [], `Keys missing in lang/de.json: ${missingInDe.join(", ")}`);
  assert.deepEqual(missingInEn, [], `Keys missing in lang/en.json: ${missingInEn.join(", ")}`);

  // Scan all .js and .hbs files for literal PP_PREFABS.<path> keys
  const sourceFiles = [
    ...walkFiles(path.join(repoRoot, "scripts"), [".js"]),
    ...walkFiles(path.join(repoRoot, "templates"), [".hbs"])
  ];
  const keyRegex = /["'](PP_PREFABS\.[A-Za-z0-9_.]+)["']/g;
  const usedKeys = new Set();
  for (const file of sourceFiles) {
    const content = fs.readFileSync(file, "utf8");
    keyRegex.lastIndex = 0;
    let m;
    while ((m = keyRegex.exec(content)) !== null) {
      usedKeys.add(m[1]);
    }
  }

  const undefinedKeys = [...usedKeys].filter((k) => !enKeys.has(k) && !k.endsWith("."));
  assert.deepEqual(undefinedKeys, [], `Undefined i18n keys referenced in code/templates: ${undefinedKeys.join(", ")}`);
});

test("parseImportJson validates versioned pp-prefabs JSON envelope", () => {
  const sample = JSON.stringify({
    format: "pp-prefabs",
    schemaVersion: 1,
    prefabs: [
      {
        schemaVersion: 1,
        id: "pf_test123456789012",
        name: "Campfire",
        documents: {
          tiles: [{ localId: "tile_1", data: { x: -50, y: -50, width: 100, height: 100 } }],
          walls: [],
          lights: [],
          sounds: [],
          tokens: [],
          regions: []
        }
      }
    ]
  });

  const parsed = parseImportJson(sample);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.prefabs.length, 1);
  assert.equal(parsed.prefabs[0].name, "Campfire");
  assert.equal(parsed.prefabs[0].stats.tiles, 1);
});
