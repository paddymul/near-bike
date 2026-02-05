#!/usr/bin/env tsx
/**
 * Smoke test: compares the single-world KDBush (ground truth) against
 * the two-tier tiled routing (box-index → tile KDBush → kNN).
 *
 * Both data sources are local files — no network calls. This enables
 * fast iteration on tiling parameters without deploying.
 *
 * Usage:
 *   pnpm smoketest-single-vs-tiles
 *   pnpm smoketest-single-vs-tiles -- --k 10 --samples 200
 *   pnpm smoketest-single-vs-tiles -- --tiles-dir src/test/fixtures/local-tiles
 */

import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { around, distance } from "geokdbush";
import { parseTile, parseBoxIndex } from "../lib/geo-tile.js";
import { queryNearest, type BoxIndex } from "../lib/geo-query.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const DEFAULT_WORLD = resolve(PROJECT_ROOT, "src/test/fixtures/world-flatbush.bin");
const DEFAULT_TILES = resolve(PROJECT_ROOT, "src/test/fixtures/local-tiles");

// ── CLI args ────────────────────────────────────────────────────────

function parseArgs() {
  const args = process.argv.slice(2);
  let k = 10;
  let samples = 200;
  let tilesDir = DEFAULT_TILES;
  let worldPath = DEFAULT_WORLD;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--k" && args[i + 1]) k = parseInt(args[++i]!, 10);
    if (args[i] === "--samples" && args[i + 1]) samples = parseInt(args[++i]!, 10);
    if (args[i] === "--tiles-dir" && args[i + 1]) tilesDir = resolve(args[++i]!);
    if (args[i] === "--world" && args[i + 1]) worldPath = resolve(args[++i]!);
  }

  return { k, samples, tilesDir, worldPath };
}

// ── Load world flatbush ─────────────────────────────────────────────

function loadWorldFlatbush(path: string) {
  const buf = readFileSync(path);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const { index, metadata } = parseTile(ab);

  // Pre-build inverse map
  const idToPos = new Uint32Array(index.ids.length);
  for (let p = 0; p < index.ids.length; p++) {
    idToPos[index.ids[p]] = p;
  }

  return { index, metadata, idToPos };
}

// ── Load tiled data source ──────────────────────────────────────────

function loadTiledSource(tilesDir: string): {
  boxIndex: BoxIndex;
  loadTile: (key: string) => Promise<ArrayBuffer | null>;
} {
  const boxIndexPath = resolve(tilesDir, "box-index.bin");
  if (!existsSync(boxIndexPath)) {
    console.error(`Box-index not found at ${boxIndexPath}`);
    console.error("Run 'pnpm build-local-tiles' first.");
    process.exit(1);
  }

  const boxBuf = readFileSync(boxIndexPath);
  const boxAb = boxBuf.buffer.slice(boxBuf.byteOffset, boxBuf.byteOffset + boxBuf.byteLength);
  const boxIndex = parseBoxIndex(boxAb);

  const loadTile = async (key: string): Promise<ArrayBuffer | null> => {
    const tilePath = resolve(tilesDir, `${key}.bin`);
    try {
      const buf = readFileSync(tilePath);
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    } catch {
      return null;
    }
  };

  return { boxIndex, loadTile };
}

// ── World flatbush query ────────────────────────────────────────────

interface StationResult {
  system_id: string;
  name: string;
  lat: number;
  lon: number;
  distance_km: number;
}

function queryWorldFlatbush(
  index: ReturnType<typeof loadWorldFlatbush>["index"],
  metadata: ReturnType<typeof loadWorldFlatbush>["metadata"],
  idToPos: Uint32Array,
  lat: number,
  lon: number,
  k: number,
): StationResult[] {
  const ids = around(index, lon, lat, k);
  const results: StationResult[] = [];

  for (const id of ids) {
    const meta = metadata.points[id];
    if (!meta) continue;

    const pos = idToPos[id]!;
    const pLon = index.coords[2 * pos]!;
    const pLat = index.coords[2 * pos + 1]!;
    const dist = distance(lon, lat, pLon, pLat);

    results.push({
      system_id: metadata.systems[meta.s]!,
      name: meta.name,
      lat: pLat,
      lon: pLon,
      distance_km: dist,
    });
  }

  return results;
}

// ── Random point generation ─────────────────────────────────────────

function randomLatLon(): { lat: number; lon: number } {
  return {
    lat: Math.random() * 140 - 60,
    lon: Math.random() * 360 - 180,
  };
}

function randomNearStation(
  index: ReturnType<typeof loadWorldFlatbush>["index"],
  idToPos: Uint32Array,
): { lat: number; lon: number } {
  const pointIdx = Math.floor(Math.random() * index.ids.length);
  const pos = idToPos[index.ids[pointIdx]!]!;
  const lon = index.coords[2 * pos]! + (Math.random() - 0.5) * 0.2;
  const lat = index.coords[2 * pos + 1]! + (Math.random() - 0.5) * 0.2;
  return { lat, lon };
}

// ── Main ────────────────────────────────────────────────────────────

async function main() {
  const { k, samples, tilesDir, worldPath } = parseArgs();

  console.log(`Loading world flatbush from ${worldPath}...`);
  const { index: worldIndex, metadata: worldMeta, idToPos: worldIdToPos } =
    loadWorldFlatbush(worldPath);
  console.log(`  ${worldMeta.points.length} stations in world index.`);

  console.log(`Loading tiled data from ${tilesDir}...`);
  const { boxIndex, loadTile } = loadTiledSource(tilesDir);
  console.log(`  ${boxIndex.metadata.length} boxes in box-index.`);
  console.log(`  k=${k}, samples=${samples}\n`);

  // Generate sample points: 70% near stations, 30% random
  const points: Array<{ lat: number; lon: number }> = [];
  const nearCount = Math.floor(samples * 0.7);
  for (let i = 0; i < nearCount; i++) {
    points.push(randomNearStation(worldIndex, worldIdToPos));
  }
  for (let i = nearCount; i < samples; i++) {
    points.push(randomLatLon());
  }
  // Shuffle
  for (let i = points.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [points[i], points[j]] = [points[j]!, points[i]!];
  }

  let tested = 0;
  let matched = 0;
  let mismatched = 0;
  let bothEmpty = 0;
  let errors = 0;
  const mismatchDetails: string[] = [];

  for (const { lat, lon } of points) {
    tested++;
    process.stdout.write(
      `\r  [${tested}/${samples}] (${lat.toFixed(4)}, ${lon.toFixed(4)})`.padEnd(60),
    );

    const worldResults = queryWorldFlatbush(worldIndex, worldMeta, worldIdToPos, lat, lon, k);

    let tiledResults: StationResult[];
    try {
      const raw = await queryNearest(lat, lon, k, boxIndex, loadTile);
      tiledResults = raw.map((r) => ({
        system_id: r.system_id,
        name: r.name,
        lat: r.lat,
        lon: r.lon,
        distance_km: r.distance_km,
      }));
    } catch (err) {
      errors++;
      continue;
    }

    // Both empty = no stations nearby
    if (worldResults.length === 0 && tiledResults.length === 0) {
      bothEmpty++;
      matched++;
      continue;
    }

    let queryOk = true;
    const queryDiffs: string[] = [];

    if (worldResults.length > 0 && tiledResults.length > 0) {
      const worldTop = worldResults[0]!;
      const tiledTop = tiledResults[0]!;
      const topDistDelta = Math.abs(worldTop.distance_km - tiledTop.distance_km);

      // Check if world #1 appears in tiled results
      const worldTopInTiled = tiledResults.some(
        (r) =>
          r.system_id === worldTop.system_id &&
          Math.abs(r.distance_km - worldTop.distance_km) < 0.5,
      );

      // Tiled found something closer (shouldn't happen, but not a bug if it does)
      const tiledCloser = tiledTop.distance_km < worldTop.distance_km - 0.01;

      if (topDistDelta > 5) {
        queryOk = false;
        queryDiffs.push(
          `TOP-1 DIST: world=${worldTop.system_id} @ ${worldTop.distance_km.toFixed(2)}km, ` +
            `tiled=${tiledTop.system_id} @ ${tiledTop.distance_km.toFixed(2)}km (delta=${topDistDelta.toFixed(2)}km)`,
        );
      } else if (!worldTopInTiled && !tiledCloser && topDistDelta > 1) {
        queryOk = false;
        queryDiffs.push(
          `TOP-1 MISSING: world #1 [${worldTop.system_id} @ ${worldTop.distance_km.toFixed(2)}km] ` +
            `not found in tiled top-${k}; tiled #1 = [${tiledTop.system_id} @ ${tiledTop.distance_km.toFixed(2)}km]`,
        );
      }
    } else if (worldResults.length > 0 && tiledResults.length === 0) {
      queryOk = false;
      queryDiffs.push(
        `TILED EMPTY: world has ${worldResults.length} results ` +
          `(nearest @ ${worldResults[0]!.distance_km.toFixed(2)}km) but tiled returned nothing`,
      );
    }

    if (queryOk) {
      matched++;
    } else {
      mismatched++;
      for (const d of queryDiffs) {
        mismatchDetails.push(`  (${lat.toFixed(4)}, ${lon.toFixed(4)}): ${d}`);
      }
    }
  }

  // ── Report ──────────────────────────────────────────────────────
  console.log("\n\n" + "=".repeat(72));
  console.log(`  Tested:     ${tested}`);
  console.log(`  Matched:    ${matched}  (${bothEmpty} both-empty)`);
  console.log(`  Mismatched: ${mismatched}`);
  console.log(`  Errors:     ${errors}`);
  console.log("=".repeat(72));

  if (mismatchDetails.length > 0) {
    console.log(`\nMismatch details (${mismatchDetails.length}):\n`);
    for (const line of mismatchDetails) {
      console.log(line);
    }
  }

  if (mismatched === 0 && errors === 0) {
    console.log("\nAll queries match between world flatbush and tiled routing.");
  }

  console.log();
  process.exit(mismatched > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
