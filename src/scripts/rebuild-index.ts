#!/usr/bin/env tsx
/**
 * CLI script: Rebuild geo-index tiles from latest station data.
 *
 * Thin wrapper around build-tiles.ts that adds change detection.
 * Skips rebuild if station data hasn't changed since last build.
 *
 * Usage:
 *   pnpm rebuild-index                # rebuild if station data changed
 *   pnpm rebuild-index -- --force     # always rebuild
 */

import {
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  statSync,
  mkdirSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { sha256 } from "../lib/content-hash.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const STATIONS_DIR = resolve(PROJECT_ROOT, "data/stations");
const TILES_DIR = resolve(PROJECT_ROOT, "data/tiles");
const MANIFEST_PATH = resolve(TILES_DIR, "manifest.json");
const HASH_FILE = resolve(TILES_DIR, ".stations-hash");

function parseArgs(): { force: boolean } {
  return { force: process.argv.includes("--force") };
}

/**
 * Compute a hash of all station files to detect changes.
 * Uses file names + modification times (faster than hashing contents).
 */
function computeStationsHash(): string {
  if (!existsSync(STATIONS_DIR)) return "";

  const files = readdirSync(STATIONS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  const fingerprint = files
    .map((f) => {
      const stat = statSync(resolve(STATIONS_DIR, f));
      return `${f}:${stat.mtimeMs}`;
    })
    .join("\n");

  return sha256(fingerprint);
}

async function main() {
  const { force } = parseArgs();

  if (!existsSync(STATIONS_DIR)) {
    console.error(`No stations directory found at ${STATIONS_DIR}`);
    console.error("Run 'pnpm ingest -- --once' or 'pnpm fetch-station <system>' first.");
    process.exit(1);
  }

  const stationFiles = readdirSync(STATIONS_DIR).filter((f) =>
    f.endsWith(".json"),
  );

  if (stationFiles.length === 0) {
    console.error("No station data files found.");
    process.exit(1);
  }

  console.log(`Found ${stationFiles.length} station data files`);

  // Check if rebuild is needed
  if (!force) {
    const currentHash = computeStationsHash();
    let previousHash = "";

    if (existsSync(HASH_FILE)) {
      previousHash = readFileSync(HASH_FILE, "utf-8").trim();
    }

    if (currentHash === previousHash && existsSync(MANIFEST_PATH)) {
      console.log("Station data unchanged since last build. Use --force to rebuild.");
      return;
    }
  }

  console.log("Rebuilding geo-index tiles…\n");

  // Delegate to build-tiles.ts which has the full pipeline
  const buildScript = resolve(__dirname, "build-tiles.ts");
  execSync(`npx tsx ${buildScript}`, {
    cwd: PROJECT_ROOT,
    stdio: "inherit",
  });

  // Save hash for next change detection
  mkdirSync(TILES_DIR, { recursive: true });
  const hash = computeStationsHash();
  writeFileSync(HASH_FILE, hash);

  console.log("\nIndex rebuild complete.");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
