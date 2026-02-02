#!/usr/bin/env tsx
/**
 * CLI script: Builds geo-index tiles from fetched station data.
 *
 * Reads all data/stations/*.json files, extracts geographic points,
 * detects city zones for dense areas, builds kdbush indexes,
 * and writes binary .bin tiles + manifest.json to data/tiles/.
 *
 * v2 tile strategy:
 *   - Dense cities (~20-30) get a single city tile each
 *   - Remaining points use adaptive geohash-4 / geohash-5 tiling
 *
 * Usage:
 *   pnpm build-tiles
 *   pnpm build-tiles --threshold 3000
 *   pnpm build-tiles --no-cities  (disable city zone detection)
 */

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { SystemStationData, StationPoint } from "../types/gbfs.js";
import {
  extractPoints,
  assignPointsToTiles,
  buildTile,
  buildManifest,
} from "../lib/geo-tile.js";
import { encodeGeohash } from "../lib/geohash.js";
import { detectCityZones, type DetectedCityZone } from "../lib/city-zones.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const STATIONS_DIR = resolve(PROJECT_ROOT, "data/stations");
const TILES_DIR = resolve(PROJECT_ROOT, "data/tiles");

function parseArgs() {
  const args = process.argv.slice(2);
  let threshold = 2000;
  let noCities = false;

  const threshIdx = args.indexOf("--threshold");
  if (threshIdx !== -1) {
    const val = args[threshIdx + 1];
    if (val) {
      threshold = parseInt(val, 10);
      if (isNaN(threshold) || threshold < 1) {
        console.error("Invalid --threshold value, using default 2000");
        threshold = 2000;
      }
    }
  }

  if (args.includes("--no-cities")) {
    noCities = true;
  }

  return { threshold, noCities };
}

async function main() {
  const { threshold, noCities } = parseArgs();

  // Read all station data files
  let files: string[];
  try {
    files = readdirSync(STATIONS_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    console.error(`No station data found at ${STATIONS_DIR}`);
    console.error("Run fetch-station first to download station data.");
    process.exit(1);
  }

  if (files.length === 0) {
    console.error("No .json files found in data/stations/");
    process.exit(1);
  }

  console.log(`Reading ${files.length} station data files…`);

  // Extract all points from all systems
  const allPoints: StationPoint[] = [];
  let systemsProcessed = 0;
  let systemsWithData = 0;
  let totalStations = 0;
  let totalVehicles = 0;

  for (const file of files) {
    const filePath = resolve(STATIONS_DIR, file);
    try {
      const data = JSON.parse(
        readFileSync(filePath, "utf-8"),
      ) as SystemStationData;
      const points = extractPoints(data);
      if (points.length > 0) {
        allPoints.push(...points);
        systemsWithData++;
        totalStations += points.filter((p) => p.type === "station").length;
        totalVehicles += points.filter((p) => p.type === "vehicle").length;
      }
      systemsProcessed++;
    } catch (err) {
      console.warn(`  Skipping ${basename(file)}: ${err}`);
    }
  }

  console.log(`  Processed ${systemsProcessed} files (${systemsWithData} with geo data)`);
  console.log(`  Total stations: ${totalStations.toLocaleString()}`);
  console.log(`  Total vehicles: ${totalVehicles.toLocaleString()}`);
  console.log(`  Total points: ${allPoints.length.toLocaleString()}`);

  // Phase 1: Bucket all points into gh4 cells (needed for city zone detection)
  console.log(`\nBucketing into geohash-4 cells…`);
  const gh4Buckets = new Map<string, StationPoint[]>();
  for (const point of allPoints) {
    const key = encodeGeohash(point.lat, point.lon, 4);
    let bucket = gh4Buckets.get(key);
    if (!bucket) {
      bucket = [];
      gh4Buckets.set(key, bucket);
    }
    bucket.push(point);
  }
  console.log(`  ${gh4Buckets.size} distinct geohash-4 cells`);

  // Phase 2: Detect city zones
  let cityZones: DetectedCityZone[] = [];
  const cityAbsorbedGh4s = new Set<string>();

  if (!noCities) {
    console.log(`\nDetecting city zones (threshold: ${threshold})…`);
    cityZones = detectCityZones(gh4Buckets, threshold);

    for (const zone of cityZones) {
      for (const cell of zone.gh4Cells) {
        cityAbsorbedGh4s.add(cell);
      }
    }

    console.log(`  ${cityZones.length} city zones detected:`);
    for (const zone of cityZones.sort((a, b) => b.count - a.count)) {
      console.log(`    ${zone.key} (${zone.label}): ${zone.count.toLocaleString()} points [${zone.gh4Cells.join(", ")}]`);
    }
  }

  // Phase 3: Separate points — city zone points vs remaining points
  const remainingPoints: StationPoint[] = [];
  for (const point of allPoints) {
    const gh4 = encodeGeohash(point.lat, point.lon, 4);
    if (!cityAbsorbedGh4s.has(gh4)) {
      remainingPoints.push(point);
    }
  }

  // Phase 4: Assign remaining points to geohash tiles (adaptive gh4/gh5)
  console.log(`\nAssigning ${remainingPoints.length.toLocaleString()} remaining points to geohash tiles (split threshold: ${threshold})…`);
  const tileMap = assignPointsToTiles(remainingPoints, threshold);
  const manifest = buildManifest(tileMap, noCities ? undefined : cityZones);

  const gh4Count = [...tileMap.keys()].filter((k) => k.length === 4).length;
  const gh5Count = [...tileMap.keys()].filter((k) => k.length === 5).length;
  console.log(`  Geohash-4 tiles: ${gh4Count}`);
  console.log(`  Geohash-5 tiles: ${gh5Count}`);
  console.log(`  City tiles: ${cityZones.length}`);
  console.log(`  Total tiles: ${tileMap.size + cityZones.length}`);

  // Build and write tiles
  console.log(`\nBuilding tiles…`);
  mkdirSync(TILES_DIR, { recursive: true });

  let totalBytes = 0;
  let tilesWritten = 0;

  // Write city tiles
  for (const zone of cityZones) {
    const cityPoints: StationPoint[] = [];
    for (const gh4 of zone.gh4Cells) {
      const bucket = gh4Buckets.get(gh4);
      if (bucket) cityPoints.push(...bucket);
    }

    if (cityPoints.length === 0) continue;

    const buffer = buildTile(cityPoints);
    // City tile keys use "city:" prefix — replace colons with dashes for filenames
    const safeKey = zone.key.replace(/:/g, "-");
    const filePath = resolve(TILES_DIR, `${safeKey}.bin`);
    writeFileSync(filePath, Buffer.from(buffer));
    totalBytes += buffer.byteLength;
    tilesWritten++;
  }

  // Write geohash tiles
  for (const [key, points] of tileMap) {
    if (points.length === 0) continue;

    const buffer = buildTile(points);
    const filePath = resolve(TILES_DIR, `${key}.bin`);
    writeFileSync(filePath, Buffer.from(buffer));
    totalBytes += buffer.byteLength;
    tilesWritten++;

    if (tilesWritten % 500 === 0) {
      console.log(`  ${tilesWritten} tiles built…`);
    }
  }

  // Write manifest
  const manifestPath = resolve(TILES_DIR, "manifest.json");
  const manifestJson = JSON.stringify(manifest, null, 2);
  writeFileSync(manifestPath, manifestJson);

  console.log(`\nDone!`);
  console.log(`  Tiles written: ${tilesWritten}`);
  console.log(`  Total tile data: ${(totalBytes / 1024 / 1024).toFixed(1)} MB`);
  console.log(`  Manifest version: ${manifest.version}`);
  console.log(`  Manifest size: ${(Buffer.byteLength(manifestJson) / 1024).toFixed(1)} KB`);
  console.log(`  Output: ${TILES_DIR}/`);

  // Show the top 10 largest geohash tiles
  const tileSizes = [...tileMap.entries()]
    .map(([key, pts]) => ({ key, count: pts.length }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  console.log(`\n  Top 10 largest geohash tiles:`);
  for (const { key, count } of tileSizes) {
    console.log(`    ${key}: ${count.toLocaleString()} points`);
  }

  if (cityZones.length > 0) {
    console.log(`\n  City zone tiles:`);
    for (const zone of cityZones.sort((a, b) => b.count - a.count).slice(0, 10)) {
      console.log(`    ${zone.key}: ${zone.count.toLocaleString()} points`);
    }
  }
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
