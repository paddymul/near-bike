#!/usr/bin/env tsx
/**
 * CLI script: Builds geo-index tiles from fetched station data.
 *
 * Reads all data/stations/*.json files, extracts geographic points,
 * assigns them to bounding boxes (~5000 points each, keeping GBFS
 * systems together), builds kdbush indexes, and writes binary .bin
 * tiles + a box-index.bin routing tile to data/tiles/.
 *
 * Usage:
 *   pnpm build-tiles
 *   pnpm build-tiles --target-size 3000
 */

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { SystemStationData } from "../types/gbfs.js";
import { extractPoints, buildTile, buildBoxIndex } from "../lib/geo-tile.js";
import { assignPointsToBoxes } from "../lib/box-assign.js";
import type { StationPoint } from "../types/gbfs.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const STATIONS_DIR = resolve(PROJECT_ROOT, "data/stations");
const TILES_DIR = resolve(PROJECT_ROOT, "data/tiles");

function parseArgs() {
  const args = process.argv.slice(2);
  let targetSize = 5000;

  const sizeIdx = args.indexOf("--target-size");
  if (sizeIdx !== -1) {
    const val = args[sizeIdx + 1];
    if (val) {
      targetSize = parseInt(val, 10);
      if (isNaN(targetSize) || targetSize < 1) {
        console.error("Invalid --target-size value, using default 5000");
        targetSize = 5000;
      }
    }
  }

  return { targetSize };
}

async function main() {
  const { targetSize } = parseArgs();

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

  // Assign points to bounding boxes
  console.log(`\nAssigning points to bounding boxes (target: ${targetSize} per box)…`);
  const boxes = assignPointsToBoxes(allPoints, targetSize);

  console.log(`  Boxes created: ${boxes.length}`);

  // Show box size distribution
  const sizes = boxes.map((b) => b.points.length).sort((a, b) => a - b);
  if (sizes.length > 0) {
    const min = sizes[0]!;
    const max = sizes[sizes.length - 1]!;
    const median = sizes[Math.floor(sizes.length / 2)]!;
    console.log(`  Box sizes: min=${min}, median=${median}, max=${max}`);
  }

  // Build and write tiles
  console.log(`\nBuilding tiles…`);
  mkdirSync(TILES_DIR, { recursive: true });

  let totalBytes = 0;
  let tilesWritten = 0;

  for (const box of boxes) {
    if (box.points.length === 0) continue;

    const buffer = buildTile(box.points);
    const filePath = resolve(TILES_DIR, `${box.boxId}.bin`);
    writeFileSync(filePath, Buffer.from(buffer));
    totalBytes += buffer.byteLength;
    tilesWritten++;

    if (tilesWritten % 50 === 0) {
      console.log(`  ${tilesWritten} tiles built…`);
    }
  }

  // Build and write box-index
  const boxIndexBuffer = buildBoxIndex(boxes);
  const boxIndexPath = resolve(TILES_DIR, "box-index.bin");
  writeFileSync(boxIndexPath, Buffer.from(boxIndexBuffer));

  console.log(`\nDone!`);
  console.log(`  Tiles written: ${tilesWritten}`);
  console.log(`  Total tile data: ${(totalBytes / 1024 / 1024).toFixed(1)} MB`);
  console.log(`  Box index: ${(boxIndexBuffer.byteLength / 1024).toFixed(1)} KB`);
  console.log(`  Output: ${TILES_DIR}/`);

  // Show the top 10 largest boxes
  const boxSizes = boxes
    .map((b) => ({ id: b.boxId, count: b.points.length, systems: b.systems.length }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  console.log(`\n  Top 10 largest boxes:`);
  for (const { id, count, systems } of boxSizes) {
    console.log(`    ${id}: ${count.toLocaleString()} points (${systems} systems)`);
  }
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
