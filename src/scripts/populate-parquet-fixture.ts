#!/usr/bin/env tsx
/**
 * Reads all station JSON files from data/stations/ and writes a parquet
 * file containing every station's lat/lon/name/capacity.
 *
 * Output: src/test/fixtures/stations.parquet
 *
 * Usage:
 *   pnpm populate-parquet-fixture
 *   pnpm populate-parquet-fixture -- --limit 10
 */

import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { stationsToParquet, type StationRow } from "../lib/compact-parquet.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const STATIONS_DIR = resolve(PROJECT_ROOT, "data/stations");
const FIXTURES_DIR = resolve(PROJECT_ROOT, "src/test/fixtures");
const OUTPUT_PATH = resolve(FIXTURES_DIR, "stations.parquet");

function parseLimit(): number | undefined {
  const args = process.argv.slice(2);
  const idx = args.indexOf("--limit");
  if (idx !== -1 && args[idx + 1]) return parseInt(args[idx + 1]!, 10);
  return undefined;
}

async function main() {
  const limit = parseLimit();

  let files = readdirSync(STATIONS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  console.log(`Found ${files.length} station files in ${STATIONS_DIR}`);

  if (limit) {
    files = files.slice(0, limit);
    console.log(`  --limit ${limit}: processing first ${files.length} files.`);
  }
  console.log();

  if (files.length === 0) {
    console.error("No station files found. Run 'bash fetch-all-stations.bash' first.");
    process.exit(1);
  }

  const rows: StationRow[] = [];
  const seen = new Set<string>();
  let processed = 0;
  let errors = 0;
  let skippedNoStations = 0;

  for (const file of files) {
    const systemId = basename(file, ".json");
    processed++;

    process.stdout.write(
      `\r  [${processed}/${files.length}] ${systemId}`.padEnd(80),
    );

    let raw: string;
    try {
      raw = readFileSync(resolve(STATIONS_DIR, file), "utf-8");
    } catch {
      errors++;
      continue;
    }

    let data: {
      station_information?: {
        data?: {
          stations?: Array<{
            station_id: string;
            name?: string;
            lat: number;
            lon: number;
            capacity?: number;
          }>;
        };
      };
    };

    try {
      data = JSON.parse(raw);
    } catch {
      errors++;
      continue;
    }

    const stations = data.station_information?.data?.stations;
    if (!Array.isArray(stations) || stations.length === 0) {
      skippedNoStations++;
      continue;
    }

    for (const s of stations) {
      const lat = Number(s.lat);
      const lon = Number(s.lon);
      if (!isFinite(lat) || !isFinite(lon)) continue;

      const dedupeKey = `${systemId}:${s.station_id}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      rows.push({
        station_id: String(s.station_id),
        system_id: systemId,
        name: String(s.name ?? ""),
        lat,
        lon,
        capacity: s.capacity ?? 0,
      });
    }
  }

  console.log(
    `\n\nExtracted ${rows.length} station rows from ${processed} files ` +
      `(${errors} errors, ${skippedNoStations} with no stations).`,
  );

  if (rows.length === 0) {
    console.error("No station rows extracted. Nothing to write.");
    process.exit(1);
  }

  console.log("Writing parquet...");
  const buf = await stationsToParquet(rows);

  mkdirSync(FIXTURES_DIR, { recursive: true });
  writeFileSync(OUTPUT_PATH, Buffer.from(buf));

  const sizeMB = (buf.byteLength / (1024 * 1024)).toFixed(2);
  console.log(`Written ${OUTPUT_PATH} (${sizeMB} MB, ${rows.length} rows)`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
