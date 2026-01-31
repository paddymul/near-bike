#!/usr/bin/env tsx
/**
 * CLI script: Reads a previously-fetched station data file, then re-fetches
 * just the real-time availability (station_status + free_bike_status).
 *
 * Writes output to data/availability/<system_id>.json
 *
 * Usage:
 *   npx tsx src/scripts/fetch-availability.ts dublin
 *   npx tsx src/scripts/fetch-availability.ts "Citi Bike"
 *   npx tsx src/scripts/fetch-availability.ts 0
 *   npx tsx src/scripts/fetch-availability.ts --list          # list fetched systems
 *   npx tsx src/scripts/fetch-availability.ts --list "york"   # search fetched systems
 */

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import {
  fetchAvailability,
  stationDataToAvailabilityInput,
} from "../lib/fetch-availability.js";
import type { SystemStationData } from "../types/gbfs.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const STATIONS_DIR = resolve(PROJECT_ROOT, "data/stations");
const AVAILABILITY_DIR = resolve(PROJECT_ROOT, "data/availability");

function loadStationData(systemId: string): SystemStationData | null {
  const filePath = resolve(STATIONS_DIR, `${systemId}.json`);
  try {
    const raw = readFileSync(filePath, "utf-8");
    return JSON.parse(raw) as SystemStationData;
  } catch {
    return null;
  }
}

function listFetchedSystems(search?: string) {
  let files: string[];
  try {
    files = readdirSync(STATIONS_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    console.error(`No station data found in ${STATIONS_DIR}`);
    console.error("Run 'npx tsx src/scripts/fetch-station.ts <system>' first.");
    process.exit(1);
  }

  const systems: { idx: number; id: string; name: string; location: string }[] = [];
  for (let i = 0; i < files.length; i++) {
    const id = basename(files[i]!, ".json");
    const data = loadStationData(id);
    if (data) {
      systems.push({
        idx: i,
        id,
        name: data.system.name,
        location: `${data.system.location}, ${data.system.country_code}`,
      });
    }
  }

  let filtered = systems;
  if (search) {
    const lq = search.toLowerCase();
    filtered = systems.filter(
      (s) =>
        s.name.toLowerCase().includes(lq) ||
        s.location.toLowerCase().includes(lq) ||
        s.id.toLowerCase().includes(lq),
    );
  }

  console.log(
    `\n${filtered.length} fetched system${filtered.length !== 1 ? "s" : ""}${search ? ` matching "${search}"` : ""}:\n`,
  );
  for (const s of filtered) {
    console.log(`  [${s.idx}] ${s.name} (${s.id}) — ${s.location}`);
  }
  console.log();
}

function findStationFile(query: string): SystemStationData | null {
  // Try as direct system_id
  const direct = loadStationData(query);
  if (direct) return direct;

  // List all station files, try matching
  let files: string[];
  try {
    files = readdirSync(STATIONS_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    return null;
  }

  // Try as index
  const idx = parseInt(query, 10);
  if (!isNaN(idx) && idx >= 0 && idx < files.length) {
    const id = basename(files[idx]!, ".json");
    return loadStationData(id);
  }

  // Try substring match on system name/id
  const lq = query.toLowerCase();
  for (const file of files) {
    const id = basename(file, ".json");
    const data = loadStationData(id);
    if (
      data &&
      (data.system.name.toLowerCase().includes(lq) ||
        data.system.system_id.toLowerCase().includes(lq))
    ) {
      return data;
    }
  }

  return null;
}

async function main() {
  const args = process.argv.slice(2);

  // --list mode
  if (args[0] === "--list") {
    listFetchedSystems(args[1]);
    return;
  }

  const query = args[0];
  if (!query) {
    console.error("Usage:");
    console.error("  npx tsx src/scripts/fetch-availability.ts <system_id|name|index>");
    console.error("  npx tsx src/scripts/fetch-availability.ts --list [search]");
    console.error("\nRequires station data to already be fetched (run fetch-station first).");
    process.exit(1);
  }

  const stationData = findStationFile(query);
  if (!stationData) {
    console.error(`No station data found for "${query}".`);
    console.error("Use --list to see fetched systems, or fetch station data first:");
    console.error("  npx tsx src/scripts/fetch-station.ts <system>");
    process.exit(1);
  }

  const system = stationData.system;
  console.log(`\nRefreshing availability for: ${system.name} (${system.system_id})`);
  console.log(`  Location: ${system.location}, ${system.country_code}`);
  console.log();

  const input = stationDataToAvailabilityInput(stationData);
  const data = await fetchAvailability(input);

  // Summary
  const statusCount = data.station_status?.data?.stations?.length ?? 0;
  const bikeCount = data.free_bike_status?.data?.bikes?.length ?? 0;

  console.log("Results:");
  console.log(`  Station statuses: ${statusCount}`);
  console.log(`  Free vehicles: ${bikeCount}`);

  if (data.errors.length > 0) {
    console.log(`\n  Errors (${data.errors.length}):`);
    for (const e of data.errors) {
      console.log(`    ⚠ ${e}`);
    }
  }

  // Write output
  mkdirSync(AVAILABILITY_DIR, { recursive: true });
  const outPath = resolve(AVAILABILITY_DIR, `${system.system_id}.json`);
  writeFileSync(outPath, JSON.stringify(data, null, 2));
  console.log(`\nWritten to ${outPath}`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
