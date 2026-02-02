#!/usr/bin/env tsx
/**
 * CLI script: Queries the nearest bike stations/vehicles from built tiles.
 *
 * Usage:
 *   pnpm query-nearest -- 48.8566 2.3522
 *   pnpm query-nearest -- 48.8566 2.3522 --k 10
 *   npx tsx src/scripts/query-nearest.ts 48.8566 2.3522
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { queryNearest } from "../lib/geo-query.js";
import type { TileManifest } from "../types/gbfs.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const TILES_DIR = resolve(PROJECT_ROOT, "data/tiles");

function parseArgs() {
  const args = process.argv.slice(2);

  // Find lat/lon (first two numeric-looking arguments)
  let lat: number | undefined;
  let lon: number | undefined;
  let k = 5;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--k") {
      const val = args[i + 1];
      if (val) {
        k = parseInt(val, 10);
        i++; // skip next
      }
      continue;
    }
    if (arg.startsWith("--")) continue;

    const num = parseFloat(arg);
    if (!isNaN(num)) {
      if (lat === undefined) {
        lat = num;
      } else if (lon === undefined) {
        lon = num;
      }
    }
  }

  if (lat === undefined || lon === undefined) {
    console.error("Usage: query-nearest <lat> <lon> [--k <count>]");
    console.error("Example: query-nearest 48.8566 2.3522 --k 10");
    process.exit(1);
  }

  return { lat, lon, k };
}

async function main() {
  const { lat, lon, k } = parseArgs();

  // Load manifest
  let manifest: TileManifest;
  try {
    manifest = JSON.parse(
      readFileSync(resolve(TILES_DIR, "manifest.json"), "utf-8"),
    ) as TileManifest;
  } catch {
    console.error(`No tile manifest found at ${TILES_DIR}/manifest.json`);
    console.error("Run build-tiles first to build the geo-index.");
    process.exit(1);
  }

  console.log(`Querying nearest to (${lat}, ${lon}) with k=${k}…`);
  console.log(
    `Loaded manifest: ${manifest.total_tiles.toLocaleString()} tiles, ${manifest.total_points.toLocaleString()} points`,
  );

  // loadTile reads from disk
  // City tile keys use "city:" prefix — filenames use dashes instead of colons
  const loadTile = async (key: string): Promise<ArrayBuffer | null> => {
    try {
      const safeKey = key.replace(/:/g, "-");
      const buffer = readFileSync(resolve(TILES_DIR, `${safeKey}.bin`));
      // Convert Node Buffer to ArrayBuffer
      return buffer.buffer.slice(
        buffer.byteOffset,
        buffer.byteOffset + buffer.byteLength,
      );
    } catch {
      return null;
    }
  };

  const start = performance.now();
  const results = await queryNearest(lat, lon, k, manifest, loadTile);
  const elapsed = performance.now() - start;

  if (results.length === 0) {
    console.log("\nNo results found. Are you querying far from any bike systems?");
    return;
  }

  // Print results as a table
  console.log("");
  console.log(
    `  ${"#".padStart(3)}  ${"Distance".padEnd(10)}  ${"System".padEnd(20)}  ${"Name".padEnd(30)}  ${"Type".padEnd(8)}  Cap`,
  );
  console.log("  " + "─".repeat(90));

  for (let i = 0; i < results.length; i++) {
    const r = results[i]!;
    const dist =
      r.distance_km < 1
        ? `${(r.distance_km * 1000).toFixed(0)} m`
        : `${r.distance_km.toFixed(2)} km`;
    const cap = r.point.capacity !== undefined ? String(r.point.capacity) : "—";
    const displayName = String(
      r.point.type === "vehicle"
        ? `(dockless: ${r.point.id ?? "unknown"})`
        : (r.point.name || r.point.id || "unknown"),
    );
    const sysId = String(r.point.system_id ?? "").slice(0, 20).padEnd(20);
    const nameCol = displayName.slice(0, 30).padEnd(30);
    const typeCol = String(r.point.type ?? "").padEnd(8);

    console.log(
      `  ${String(i + 1).padStart(3)}  ${dist.padEnd(10)}  ${sysId}  ${nameCol}  ${typeCol}  ${cap}`,
    );
  }

  console.log("");
  console.log(`  Query time: ${elapsed.toFixed(1)}ms`);
  console.log(
    `  Tiles loaded: ${new Set(results.map((r) => r.tile_key)).size}`,
  );
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
