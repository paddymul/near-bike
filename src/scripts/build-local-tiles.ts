#!/usr/bin/env tsx
/**
 * Build local tiles from the parquet fixture.
 *
 * Reads stations.parquet, runs point-level box assignment, builds
 * individual KDBush tiles + a box-index, and writes them to disk.
 *
 * Output: src/test/fixtures/local-tiles/
 *   box-index.bin        — spatial routing index
 *   box-001.bin, ...     — individual tiles
 *   manifest.json        — build metadata
 *
 * Usage:
 *   pnpm build-local-tiles
 *   pnpm build-local-tiles -- --target-size 5000 --merge-cap 150
 *   pnpm build-local-tiles -- --output-dir src/test/fixtures/local-tiles
 */

import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assignPointsToBoxes } from "../lib/box-assign.js";
import { buildTile, buildBoxIndex } from "../lib/geo-tile.js";
import type { StationPoint } from "../types/gbfs.js";
import type { StationRow } from "../lib/compact-parquet.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const DEFAULT_PARQUET = resolve(PROJECT_ROOT, "src/test/fixtures/stations.parquet");
const DEFAULT_OUTPUT = resolve(PROJECT_ROOT, "src/test/fixtures/local-tiles");

// ── CLI args ────────────────────────────────────────────────────────

function parseArgs() {
  const args = process.argv.slice(2);
  let targetSize = 5000;
  let mergeCap = 150;
  let outputDir = DEFAULT_OUTPUT;
  let parquetPath = DEFAULT_PARQUET;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--target-size" && args[i + 1]) targetSize = parseInt(args[++i]!, 10);
    if (args[i] === "--merge-cap" && args[i + 1]) mergeCap = parseInt(args[++i]!, 10);
    if (args[i] === "--output-dir" && args[i + 1]) outputDir = resolve(args[++i]!);
    if (args[i] === "--parquet" && args[i + 1]) parquetPath = resolve(args[++i]!);
  }

  return { targetSize, mergeCap, outputDir, parquetPath };
}

// ── Read parquet ────────────────────────────────────────────────────

async function readParquet(path: string): Promise<StationRow[]> {
  const { parquetRead } = await import("hyparquet");
  const buf = readFileSync(path);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

  let rows: StationRow[] = [];
  await parquetRead({
    file: {
      byteLength: ab.byteLength,
      slice: (s: number, e: number) => ab.slice(s, e),
    },
    rowFormat: "object" as const,
    onComplete: (data: StationRow[]) => { rows = data; },
  });

  return rows;
}

// ── Main ────────────────────────────────────────────────────────────

async function main() {
  const { targetSize, mergeCap, outputDir, parquetPath } = parseArgs();

  console.log(`Reading parquet from ${parquetPath}...`);
  const rows = await readParquet(parquetPath);
  console.log(`  ${rows.length} station rows`);

  // Convert to StationPoint[]
  const points: StationPoint[] = rows.map((r) => ({
    lat: Number(r.lat),
    lon: Number(r.lon),
    id: r.station_id,
    system_id: r.system_id,
    name: r.name,
    type: "station" as const,
    capacity: r.capacity,
  }));

  console.log(`\nRunning box assignment (targetSize=${targetSize}, mergeCap=${mergeCap}km)...`);
  const boxes = assignPointsToBoxes(points, targetSize, mergeCap);
  console.log(`  ${boxes.length} boxes created`);

  // Stats
  const pointCounts = boxes.map((b) => b.points.length);
  const bboxSpans = boxes.map((b) => ({
    lat: b.bbox.maxLat - b.bbox.minLat,
    lon: b.bbox.maxLon - b.bbox.minLon,
  }));
  const maxLatSpan = Math.max(...bboxSpans.map((s) => s.lat));
  const maxLonSpan = Math.max(...bboxSpans.map((s) => s.lon));
  const avgPoints = Math.round(pointCounts.reduce((a, b) => a + b, 0) / pointCounts.length);
  const maxPoints = Math.max(...pointCounts);
  const minPoints = Math.min(...pointCounts);

  console.log(`  Points: avg=${avgPoints}, min=${minPoints}, max=${maxPoints}`);
  console.log(`  Max bbox span: lat=${maxLatSpan.toFixed(1)}°, lon=${maxLonSpan.toFixed(1)}°`);

  // Clean + create output dir
  try {
    // Remove old .bin files but keep the directory
    const existing = readdirSync(outputDir).filter((f) => f.endsWith(".bin") || f === "manifest.json");
    for (const f of existing) rmSync(resolve(outputDir, f));
  } catch { /* dir doesn't exist yet */ }
  mkdirSync(outputDir, { recursive: true });

  // Build and write individual tiles
  console.log(`\nBuilding tiles...`);
  let totalTileBytes = 0;
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i]!;
    const tileBuf = buildTile(box.points);
    const path = resolve(outputDir, `${box.boxId}.bin`);
    writeFileSync(path, Buffer.from(tileBuf));
    totalTileBytes += tileBuf.byteLength;

    if ((i + 1) % 50 === 0 || i === boxes.length - 1) {
      process.stdout.write(`\r  [${i + 1}/${boxes.length}] tiles written`);
    }
  }
  console.log();

  // Build and write box-index
  console.log("Building box-index...");
  const boxIndexBuf = buildBoxIndex(boxes);
  writeFileSync(resolve(outputDir, "box-index.bin"), Buffer.from(boxIndexBuf));

  // Write manifest
  const manifest = {
    built_at: new Date().toISOString(),
    source: parquetPath,
    target_size: targetSize,
    merge_distance_cap_km: mergeCap,
    box_count: boxes.length,
    total_points: points.length,
    total_systems: new Set(points.map((p) => p.system_id)).size,
  };
  writeFileSync(resolve(outputDir, "manifest.json"), JSON.stringify(manifest, null, 2));

  const tileSizeMB = (totalTileBytes / (1024 * 1024)).toFixed(2);
  const indexSizeKB = (boxIndexBuf.byteLength / 1024).toFixed(1);
  console.log(`\nWritten to ${outputDir}:`);
  console.log(`  ${boxes.length} tiles (${tileSizeMB} MB total)`);
  console.log(`  box-index.bin (${indexSizeKB} KB)`);
  console.log(`  manifest.json`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
