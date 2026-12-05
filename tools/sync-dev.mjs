// tools/sync-dev.mjs
// Mirrors module runtime files into the local portable Foundry VTT v14.370 Data/modules/pp-prefabs folder.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const CANDIDATE_TARGETS = [
  process.argv[2] ? path.resolve(process.argv[2]) : null,
  process.env.FVTT_MODULE_TARGET ? path.resolve(process.env.FVTT_MODULE_TARGET) : null,
  "G:\\My Drive\\Desktop\\DnD\\FVTT\\FoundryVTT-WindowsPortable-14.370\\Data\\modules\\pp-prefabs",
  "C:\\Users\\emanu\\GoogleDrive\\Desktop\\DnD\\FVTT\\FoundryVTT-WindowsPortable-14.370\\Data\\modules\\pp-prefabs"
].filter(Boolean);

const targetDir = CANDIDATE_TARGETS.find((candidate) => fs.existsSync(path.dirname(candidate)));
if (!targetDir) {
  throw new Error(
    `Foundry Data/modules directory not found. Checked parent directories:\n  - ${CANDIDATE_TARGETS.map((c) => path.dirname(c)).join("\n  - ")}`
  );
}

const ENTRIES = [
  "module.json",
  "LICENSE",
  "README.md",
  "CHANGELOG.md",
  "assets",
  "examples",
  "lang",
  "styles",
  "templates",
  "scripts"
];

fs.mkdirSync(targetDir, { recursive: true });

for (const entry of ENTRIES) {
  const src = path.join(repoRoot, entry);
  const dst = path.join(targetDir, entry);
  if (!fs.existsSync(src)) throw new Error(`Missing source entry: ${entry}`);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
}

console.log(`Synced pp-prefabs dev build -> ${targetDir}`);
