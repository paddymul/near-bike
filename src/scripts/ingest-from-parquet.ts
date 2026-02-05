#!/usr/bin/env tsx
/**
 * Reads the stations parquet fixture and writes SystemStationData JSON
 * into the local wrangler dev KV store for each system_id.
 *
 * After running this, start `wrangler dev` and hit:
 *   curl "http://localhost:8787/planner/run?sync=true"
 * to build tiles and enable /nearest queries locally.
 *
 * Usage:
 *   pnpm ingest-from-parquet
 *   pnpm ingest-from-parquet -- --limit 10
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const PARQUET_PATH = resolve(PROJECT_ROOT, "src/test/fixtures/stations.parquet");
const WRANGLER_BIN = resolve(PROJECT_ROOT, "node_modules/.bin/wrangler");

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

function kvPutLocal(key: string, value: string): void {
  execFileSync(WRANGLER_BIN, [
    "kv", "key", "put",
    "--binding", "GBFS_KV",
    "--local",
    "--preview",
    key,
    value,
  ], {
    cwd: PROJECT_ROOT,
    encoding: "utf-8",
    maxBuffer: 50 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function parseLimit(): number | undefined {
  const args = process.argv.slice(2);
  const idx = args.indexOf("--limit");
  if (idx !== -1 && args[idx + 1]) return parseInt(args[idx + 1]!, 10);
  return undefined;
}

async function main() {
  const limit = parseLimit();

  console.log(`Reading parquet from ${PARQUET_PATH}...`);
  const rows = await readParquetRows();
  console.log(`  ${rows.length} station rows loaded.`);

  // Group by system_id
  const bySystem = new Map<string, StationRow[]>();
  for (const row of rows) {
    let arr = bySystem.get(row.system_id);
    if (!arr) {
      arr = [];
      bySystem.set(row.system_id, arr);
    }
    arr.push(row);
  }

  let systemIds = Array.from(bySystem.keys()).sort();
  console.log(`  ${systemIds.length} unique systems.`);

  if (limit) {
    systemIds = systemIds.slice(0, limit);
    console.log(`  --limit ${limit}: processing first ${systemIds.length} systems.`);
  }
  console.log();

  let written = 0;

  for (const systemId of systemIds) {
    const stations = bySystem.get(systemId)!;
    written++;

    process.stdout.write(
      `\r  [${written}/${systemIds.length}] Writing station:${systemId} (${stations.length} stations)...`.padEnd(90),
    );

    // Build a minimal SystemStationData that the worker can use
    const data = {
      system: {
        country_code: "",
        name: systemId,
        location: "",
        system_id: systemId,
        url: "",
        auto_discovery_url: "",
        supported_versions: [],
        auth_info_url: null,
        auth_type: null,
        auth_param_name: null,
      },
      fetched_at: new Date().toISOString(),
      discovery: null,
      station_information: {
        last_updated: Math.floor(Date.now() / 1000),
        ttl: 86400,
        data: {
          stations: stations.map((s) => ({
            station_id: s.station_id,
            name: s.name,
            lat: s.lat,
            lon: s.lon,
            capacity: s.capacity,
          })),
        },
      },
      station_status: null,
      free_bike_status: null,
      errors: [],
    };

    const key = `station:${systemId}`;
    const value = JSON.stringify(data);

    try {
      kvPutLocal(key, value);
    } catch (err) {
      console.warn(`\n  Failed to write ${key}: ${(err as Error).message?.slice(0, 120)}`);
    }
  }

  console.log(`\n\nWritten ${written} station keys to local KV.`);
  console.log(`\nNext steps:`);
  console.log(`  1. Start wrangler dev:  pnpm exec wrangler dev --port 8787`);
  console.log(`  2. Build tiles:         curl "http://localhost:8787/planner/run?sync=true"`);
  console.log(`  3. Test:                curl "http://localhost:8787/nearest?lat=52.52&lon=13.40&k=5"`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
