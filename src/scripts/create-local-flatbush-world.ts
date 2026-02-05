#!/usr/bin/env tsx
/**
 * Reads the stations parquet fixture and builds a single KDBush index
 * covering all stations worldwide. Writes the index + metadata to a
 * binary file using the same tile format as geo-tile.ts.
 *
 * Output: src/test/fixtures/world-flatbush.bin
 *
 * Usage:
 *   pnpm create-local-flatbush-world
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildTile } from "../lib/geo-tile.js";
import { stripOutliers } from "../lib/box-assign.js";
import type { StationPoint } from "../types/gbfs.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const FIXTURES_DIR = resolve(PROJECT_ROOT, "src/test/fixtures");
const PARQUET_PATH = resolve(FIXTURES_DIR, "stations.parquet");
const OUTPUT_PATH = resolve(FIXTURES_DIR, "world-flatbush.bin");

interface StationRow {
  station_id: string;
  system_id: string;
  name: string;
  lat: number;
  lon: number;
  capacity: number;
}

async function readParquetRows(): Promise<StationRow[]> {
  const buffer = readFileSync(PARQUET_PATH);
  const ab = buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  );

  const { parquetRead } = await import("hyparquet");

  let rows: StationRow[] = [];
  await parquetRead({
    file: {
      byteLength: ab.byteLength,
      slice: (s: number, e: number) => ab.slice(s, e),
    },
    rowFormat: "object" as const,
    onComplete: (data: StationRow[]) => {
      rows = data;
    },
  });

  return rows;
}

async function main() {
  console.log(`Reading parquet from ${PARQUET_PATH}...`);
  const rows = await readParquetRows();
  console.log(`  ${rows.length} station rows loaded.`);

  if (rows.length === 0) {
    console.error("No rows found. Run populate-parquet-fixture first.");
    process.exit(1);
  }

  // Convert to StationPoint[] for buildTile
  const allPoints: StationPoint[] = rows.map((r) => ({
    lat: r.lat,
    lon: r.lon,
    id: r.station_id,
    system_id: r.system_id,
    name: r.name,
    type: "station" as const,
    capacity: r.capacity,
  }));

  // Strip geographic outliers per system (>500km from median).
  // Same cleanup applied in box-assign.ts for tile building.
  const systemGroups = new Map<string, StationPoint[]>();
  for (const p of allPoints) {
    let group = systemGroups.get(p.system_id);
    if (!group) {
      group = [];
      systemGroups.set(p.system_id, group);
    }
    group.push(p);
  }

  const points: StationPoint[] = [];
  let strippedCount = 0;
  for (const [, group] of systemGroups) {
    const cleaned = stripOutliers(group);
    strippedCount += group.length - cleaned.length;
    points.push(...cleaned);
  }
  console.log(`  Stripped ${strippedCount} outlier stations from ${systemGroups.size} systems.`);

  console.log("Building KDBush index...");
  const tileBuf = buildTile(points);

  mkdirSync(FIXTURES_DIR, { recursive: true });
  writeFileSync(OUTPUT_PATH, Buffer.from(tileBuf));

  const sizeMB = (tileBuf.byteLength / (1024 * 1024)).toFixed(2);
  console.log(`Written ${OUTPUT_PATH} (${sizeMB} MB, ${points.length} points)`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
