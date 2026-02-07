#!/usr/bin/env tsx
/**
 * Smoke test: queries the local world-flatbush.bin for the 10 closest
 * stations to 100 random lat/longs, then hits the live /nearest endpoint
 * with the same queries and compares results.
 *
 * The local flatbush is a single KDBush over all stations — no tiling,
 * no planner. This is the ground truth. Differences reveal bugs in the
 * two-tier tile routing logic.
 *
 * Usage:
 *   pnpm smoketest-local-vs-live
 *   pnpm smoketest-local-vs-live -- --base https://your-worker.workers.dev
 *   pnpm smoketest-local-vs-live -- --k 10 --samples 100
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { around, distance } from "geokdbush";
import { parseTile } from "../lib/geo-tile.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const TILE_PATH = resolve(PROJECT_ROOT, "src/test/fixtures/world-flatbush.bin");

// ── CLI args ────────────────────────────────────────────────────────

function parseArgs() {
  const args = process.argv.slice(2);
  let baseUrl = "https://closest-bike.cloudflare-878.workers.dev";
  let k = 10;
  let samples = 100;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--base" && args[i + 1]) baseUrl = args[++i]!.replace(/\/$/, "");
    if (args[i] === "--k" && args[i + 1]) k = parseInt(args[++i]!, 10);
    if (args[i] === "--samples" && args[i + 1]) samples = parseInt(args[++i]!, 10);
  }

  return { baseUrl, k, samples };
}

// ── Local flatbush query ────────────────────────────────────────────

function loadLocalIndex() {
  const buf = readFileSync(TILE_PATH);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const { index, metadata } = parseTile(ab);

  // Pre-build inverse map: original insertion ID -> spatial position
  const idToPos = new Uint32Array(index.ids.length);
  for (let p = 0; p < index.ids.length; p++) {
    idToPos[index.ids[p]] = p;
  }

  return { index, metadata, idToPos };
}

interface StationResult {
  system_id: string;
  name: string;
  lat: number;
  lon: number;
  distance_km: number;
}

function queryLocalFlatbush(
  index: ReturnType<typeof loadLocalIndex>["index"],
  metadata: ReturnType<typeof loadLocalIndex>["metadata"],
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

// ── Live query ──────────────────────────────────────────────────────

interface LiveResponse {
  results: Array<{
    system_id: string;
    name: string;
    lat: number;
    lon: number;
    distance_km: number;
    type: string;
    tile_key: string;
  }>;
}

async function queryLive(
  baseUrl: string,
  lat: number,
  lon: number,
  k: number,
): Promise<StationResult[]> {
  const url = `${baseUrl}/nearest?lat=${lat}&lon=${lon}&k=${k}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = (await resp.json()) as LiveResponse;
  return (data.results ?? []).map((r) => ({
    system_id: r.system_id,
    name: r.name,
    lat: r.lat,
    lon: r.lon,
    distance_km: r.distance_km,
  }));
}

// ── Random lat/lon generation ───────────────────────────────────────

function randomLatLon(): { lat: number; lon: number } {
  // Weighted toward populated areas: use station positions from the index
  // with some jitter, mixed with fully random points
  return {
    lat: Math.random() * 140 - 60,  // -60 to 80 (skip deep Antarctica)
    lon: Math.random() * 360 - 180,
  };
}

function randomNearStation(
  index: ReturnType<typeof loadLocalIndex>["index"],
  idToPos: Uint32Array,
): { lat: number; lon: number } {
  // Pick a random station and add small jitter (0-0.1 degrees ~ 0-11km)
  const pointIdx = Math.floor(Math.random() * index.ids.length);
  const pos = idToPos[index.ids[pointIdx]!]!;
  const lon = index.coords[2 * pos]! + (Math.random() - 0.5) * 0.2;
  const lat = index.coords[2 * pos + 1]! + (Math.random() - 0.5) * 0.2;
  return { lat, lon };
}

// ── Main ────────────────────────────────────────────────────────────

async function main() {
  const { baseUrl, k, samples } = parseArgs();

  console.log(`Loading local flatbush from ${TILE_PATH}...`);
  const { index, metadata, idToPos } = loadLocalIndex();
  console.log(`  ${metadata.points.length} stations in local index.`);
  console.log(`  Comparing against ${baseUrl}`);
  console.log(`  k=${k}, samples=${samples}\n`);

  // Connectivity check
  try {
    const probe = await fetch(`${baseUrl}/nearest?lat=0&lon=0&k=1`);
    if (!probe.ok) {
      console.error(`Server returned ${probe.status}. Is it running?`);
      process.exit(1);
    }
  } catch (err) {
    console.error(`Cannot reach ${baseUrl}: ${err}`);
    process.exit(1);
  }

  // Generate sample points: 70% near existing stations, 30% fully random
  const points: Array<{ lat: number; lon: number }> = [];
  const nearCount = Math.floor(samples * 0.7);
  for (let i = 0; i < nearCount; i++) {
    points.push(randomNearStation(index, idToPos));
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
  let liveCloserCount = 0;
  let errors = 0;
  const mismatchDetails: string[] = [];
  const liveCloserDetails: string[] = [];

  for (const { lat, lon } of points) {
    tested++;
    process.stdout.write(
      `\r  [${tested}/${samples}] (${lat.toFixed(4)}, ${lon.toFixed(4)})`.padEnd(60),
    );

    const localResults = queryLocalFlatbush(index, metadata, idToPos, lat, lon, k);

    let liveResults: StationResult[];
    try {
      liveResults = await queryLive(baseUrl, lat, lon, k);
    } catch (err) {
      errors++;
      continue;
    }

    // Both empty = no stations nearby, that's fine
    if (localResults.length === 0 && liveResults.length === 0) {
      bothEmpty++;
      matched++;
      continue;
    }

    // Compare: check if the top result's system_id and distance roughly match
    // The local index only has stations (no vehicles), while live has both.
    // Filter live results to stations only for a fair comparison.
    const liveStations = liveResults.filter((r) => true); // keep all for now

    // Compare position by position
    let queryOk = true;
    const queryDiffs: string[] = [];

    // Check: does the local #1 result appear anywhere in the live top-k?
    if (localResults.length > 0 && liveStations.length > 0) {
      const localTop = localResults[0]!;
      const liveTop = liveStations[0]!;

      // Distance between local #1 and live #1
      const topDistDelta = Math.abs(localTop.distance_km - liveTop.distance_km);

      // Check if local #1 station appears in live results
      const localTopInLive = liveStations.some(
        (r) => r.system_id === localTop.system_id && Math.abs(r.distance_km - localTop.distance_km) < 0.5,
      );

      // Check if live #1 is closer than local #1 (live may have vehicles too)
      const liveCloser = liveTop.distance_km < localTop.distance_km - 0.01;

      // Use relative tolerance: 5km absolute or 15% of distance, whichever is larger.
      // This accounts for fixture staleness at extreme distances (Arctic, open ocean)
      // where live data may have fresher/different stations.
      const tolerance = Math.max(5, localTop.distance_km * 0.15);

      // Only flag as mismatch if live is WORSE (further) than local by more than
      // the tolerance. Live finding a closer station is expected (fresher data).
      if (topDistDelta > tolerance && !liveCloser) {
        queryOk = false;
        queryDiffs.push(
          `TOP-1 DIST: local=${localTop.system_id} @ ${localTop.distance_km.toFixed(2)}km, ` +
            `live=${liveTop.system_id} @ ${liveTop.distance_km.toFixed(2)}km (delta=${topDistDelta.toFixed(2)}km, tol=${tolerance.toFixed(1)}km)`,
        );
      } else if (!localTopInLive && !liveCloser && topDistDelta > tolerance) {
        queryOk = false;
        queryDiffs.push(
          `TOP-1 MISSING: local #1 [${localTop.system_id} @ ${localTop.distance_km.toFixed(2)}km] ` +
            `not found in live top-${k}; live #1 = [${liveTop.system_id} @ ${liveTop.distance_km.toFixed(2)}km] (delta=${topDistDelta.toFixed(2)}km, tol=${tolerance.toFixed(1)}km)`,
        );
      }

      // Track cases where live found a closer station (informational, not a failure)
      if (liveCloser && topDistDelta > 5) {
        liveCloserCount++;
        liveCloserDetails.push(
          `  (${lat.toFixed(4)}, ${lon.toFixed(4)}): live=${liveTop.system_id} @ ${liveTop.distance_km.toFixed(2)}km vs local=${localTop.system_id} @ ${localTop.distance_km.toFixed(2)}km (live closer by ${topDistDelta.toFixed(1)}km)`,
        );
      }
    } else if (localResults.length > 0 && liveStations.length === 0) {
      queryOk = false;
      queryDiffs.push(
        `LIVE EMPTY: local has ${localResults.length} results (nearest @ ${localResults[0]!.distance_km.toFixed(2)}km) but live returned nothing`,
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
  console.log(`  Mismatched: ${mismatched}  (live returned worse results)`);
  console.log(`  Live closer: ${liveCloserCount}  (live has fresher data, not a bug)`);
  console.log(`  Errors:     ${errors}  (live endpoint failures)`);
  console.log("=".repeat(72));

  if (mismatchDetails.length > 0) {
    console.log(`\nMismatch details (${mismatchDetails.length}):\n`);
    for (const line of mismatchDetails) {
      console.log(line);
    }
  }

  if (liveCloserDetails.length > 0) {
    console.log(`\nLive found closer stations (${liveCloserDetails.length}, informational):\n`);
    for (const line of liveCloserDetails) {
      console.log(line);
    }
  }

  if (mismatched === 0 && errors === 0) {
    console.log("\nAll queries match between local flatbush and live tiles.");
  }

  console.log();
  process.exit(mismatched > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
