#!/usr/bin/env tsx
/**
 * CLI script: Compact raw JSON snapshots into parquet files.
 *
 * Reads all snapshots for a given date, extracts availability and station
 * data, writes compressed parquet files, and optionally cleans up raw JSON.
 *
 * Usage:
 *   pnpm compact                          # Compact yesterday's data
 *   pnpm compact -- --date 2026-02-02     # Compact a specific date
 *   pnpm compact -- --keep                # Don't delete raw snapshots after
 *   pnpm compact -- --all                 # Compact all dates with snapshots
 */

import { existsSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { IngestDb } from "../lib/ingest-db.js";
import {
  readDateSnapshots,
  extractAvailabilityRows,
  extractStationRows,
  extractVehicleRows,
  availabilityToParquet,
  stationsToParquet,
  cleanSnapshots,
} from "../lib/compact-parquet.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const DB_PATH = resolve(PROJECT_ROOT, "data/ingest.db");
const SNAPSHOTS_DIR = resolve(PROJECT_ROOT, "data/snapshots");
const PARQUET_DIR = resolve(PROJECT_ROOT, "data/parquet");
const AVAILABILITY_DIR = resolve(PARQUET_DIR, "availability");

// ── CLI argument parsing ─────────────────────────────────────────────

interface CliArgs {
  date: string | null;
  keep: boolean;
  all: boolean;
}

function parseArgs(): CliArgs {
  const args = process.argv.slice(2);
  let date: string | null = null;
  let keep = false;
  let all = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--date") {
      date = args[i + 1] ?? null;
      i++;
    } else if (arg === "--keep") {
      keep = true;
    } else if (arg === "--all") {
      all = true;
    }
  }

  return { date, keep, all };
}

/**
 * Get yesterday's date as YYYY-MM-DD.
 */
function yesterday(): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().split("T")[0]!;
}

/**
 * List all date directories in snapshots/.
 */
function listSnapshotDates(): string[] {
  if (!existsSync(SNAPSHOTS_DIR)) return [];
  return readdirSync(SNAPSHOTS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
    .map((d) => d.name)
    .sort();
}

// ── Compact one date ─────────────────────────────────────────────────

async function compactDate(date: string, keep: boolean, db: IngestDb | null): Promise<void> {
  console.log(`\nCompacting ${date}…`);

  const startedAt = new Date().toISOString();
  if (db) {
    db.logCompactionStart(date, startedAt);
  }

  // Read all snapshots for this date
  const { statuses, vehicles, stationInfos } = readDateSnapshots(SNAPSHOTS_DIR, date);
  const snapshotCount = statuses.length + vehicles.length + stationInfos.length;

  if (snapshotCount === 0) {
    console.log(`  No snapshots found for ${date}`);
    if (db) {
      db.logCompactionFailed(date, "No snapshots found");
    }
    return;
  }

  console.log(
    `  Found: ${statuses.length} status, ${vehicles.length} vehicle, ${stationInfos.length} station_info snapshots`,
  );

  // Extract rows
  const availRows = extractAvailabilityRows(statuses);
  const stationRows = extractStationRows(stationInfos);
  const vehicleRows = extractVehicleRows(vehicles);

  console.log(
    `  Extracted: ${availRows.length} availability rows, ${stationRows.length} station rows, ${vehicleRows.length} vehicle rows`,
  );

  let totalBytes = 0;

  // Write availability parquet
  if (availRows.length > 0) {
    mkdirSync(AVAILABILITY_DIR, { recursive: true });
    const buffer = await availabilityToParquet(availRows);
    const outPath = resolve(AVAILABILITY_DIR, `${date}.parquet`);
    writeFileSync(outPath, Buffer.from(buffer));
    totalBytes += buffer.byteLength;
    console.log(
      `  Wrote ${outPath.replace(PROJECT_ROOT + "/", "")} (${(buffer.byteLength / 1024).toFixed(1)} KB, ${availRows.length} rows)`,
    );
  }

  // Write/update stations parquet (only if we have new station_info)
  if (stationRows.length > 0) {
    mkdirSync(PARQUET_DIR, { recursive: true });
    const buffer = await stationsToParquet(stationRows);
    const outPath = resolve(PARQUET_DIR, "stations.parquet");
    writeFileSync(outPath, Buffer.from(buffer));
    totalBytes += buffer.byteLength;
    console.log(
      `  Wrote ${outPath.replace(PROJECT_ROOT + "/", "")} (${(buffer.byteLength / 1024).toFixed(1)} KB, ${stationRows.length} rows)`,
    );
  }

  // Clean up raw snapshots
  let filesCleaned = 0;
  if (!keep) {
    filesCleaned = cleanSnapshots(SNAPSHOTS_DIR, date);
    console.log(`  Cleaned ${filesCleaned} snapshot files`);
  } else {
    console.log(`  Keeping raw snapshots (--keep)`);
  }

  // Log compaction result
  if (db) {
    db.logCompactionDone(date, snapshotCount, totalBytes);
    db.save();
  }

  console.log(`  Done! ${(totalBytes / 1024).toFixed(1)} KB parquet written`);
}

// ── Main ─────────────────────────────────────────────────────────────

async function main() {
  const { date, keep, all } = parseArgs();

  // DB is optional for compaction
  let db: IngestDb | null = null;
  if (existsSync(DB_PATH)) {
    db = await IngestDb.open(DB_PATH);
  }

  if (all) {
    const dates = listSnapshotDates();
    if (dates.length === 0) {
      console.log("No snapshot dates found.");
      return;
    }
    console.log(`Compacting ${dates.length} dates…`);
    for (const d of dates) {
      await compactDate(d, keep, db);
    }
  } else {
    const targetDate = date ?? yesterday();
    await compactDate(targetDate, keep, db);
  }

  if (db) {
    db.save();
    db.close();
  }
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
