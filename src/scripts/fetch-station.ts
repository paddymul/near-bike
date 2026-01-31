#!/usr/bin/env tsx
/**
 * CLI script: Reads data/systems.json, picks a system by number or name,
 * fetches its station/vehicle data, and writes it to data/stations/<system_id>.json
 *
 * Usage:
 *   pnpm fetch-station 0              # by index
 *   pnpm fetch-station citi_bike      # by system_id
 *   pnpm fetch-station "Citi Bike"    # by name (substring match)
 *   pnpm fetch-station --list         # list all systems
 *   pnpm fetch-station --list "new york"  # search systems
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchStationData } from "../lib/fetch-station-data.js";
import type { SystemsCatalog, GbfsSystem } from "../types/gbfs.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const SYSTEMS_PATH = resolve(PROJECT_ROOT, "data/systems.json");
const STATIONS_DIR = resolve(PROJECT_ROOT, "data/stations");

function loadCatalog(): SystemsCatalog {
  try {
    const raw = readFileSync(SYSTEMS_PATH, "utf-8");
    return JSON.parse(raw) as SystemsCatalog;
  } catch {
    console.error(`Could not read ${SYSTEMS_PATH}`);
    console.error("Run 'pnpm fetch-systems' first.");
    process.exit(1);
  }
}

function findSystem(catalog: SystemsCatalog, query: string): GbfsSystem | null {
  // Try as a number (index)
  const idx = parseInt(query, 10);
  if (!isNaN(idx) && idx >= 0 && idx < catalog.systems.length) {
    return catalog.systems[idx] ?? null;
  }

  // Try exact system_id match
  const byId = catalog.systems.find(
    (s) => s.system_id.toLowerCase() === query.toLowerCase(),
  );
  if (byId) return byId;

  // Try substring match on name
  const lq = query.toLowerCase();
  const byName = catalog.systems.find((s) =>
    s.name.toLowerCase().includes(lq),
  );
  return byName ?? null;
}

function listSystems(catalog: SystemsCatalog, search?: string) {
  let systems = catalog.systems;
  if (search) {
    const lq = search.toLowerCase();
    systems = systems.filter(
      (s) =>
        s.name.toLowerCase().includes(lq) ||
        s.location.toLowerCase().includes(lq) ||
        s.system_id.toLowerCase().includes(lq) ||
        s.country_code.toLowerCase() === lq,
    );
  }

  console.log(`\n${systems.length} systems${search ? ` matching "${search}"` : ""}:\n`);
  for (let i = 0; i < systems.length; i++) {
    const s = systems[i]!;
    // Find original index in full catalog
    const originalIdx = catalog.systems.indexOf(s);
    const auth = s.auth_type ? ` [auth: ${s.auth_type}]` : "";
    console.log(
      `  [${originalIdx}] ${s.name} — ${s.location}, ${s.country_code}${auth}`,
    );
  }
  console.log();
}

async function main() {
  const args = process.argv.slice(2);
  const catalog = loadCatalog();

  // --list mode
  if (args[0] === "--list") {
    listSystems(catalog, args[1]);
    return;
  }

  const query = args[0];
  if (!query) {
    console.error("Usage:");
    console.error("  pnpm fetch-station <index|system_id|name>");
    console.error("  pnpm fetch-station --list [search]");
    process.exit(1);
  }

  const system = findSystem(catalog, query);
  if (!system) {
    console.error(`No system found for "${query}".`);
    console.error("Use --list to see available systems.");
    process.exit(1);
  }

  console.log(`\nFetching data for: ${system.name} (${system.system_id})`);
  console.log(`  Location: ${system.location}, ${system.country_code}`);
  console.log(`  Discovery URL: ${system.auto_discovery_url}`);
  console.log();

  const data = await fetchStationData(system);

  // Summary
  const stationCount = data.station_information?.data?.stations?.length ?? 0;
  const statusCount = data.station_status?.data?.stations?.length ?? 0;
  const bikeCount = data.free_bike_status?.data?.bikes?.length ?? 0;

  console.log("Results:");
  console.log(`  Stations: ${stationCount}`);
  console.log(`  Station statuses: ${statusCount}`);
  console.log(`  Free vehicles: ${bikeCount}`);

  if (data.errors.length > 0) {
    console.log(`\n  Errors (${data.errors.length}):`);
    for (const e of data.errors) {
      console.log(`    ⚠ ${e}`);
    }
  }

  // Write output
  mkdirSync(STATIONS_DIR, { recursive: true });
  const outPath = resolve(STATIONS_DIR, `${system.system_id}.json`);
  writeFileSync(outPath, JSON.stringify(data, null, 2));
  console.log(`\nWritten to ${outPath}`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
