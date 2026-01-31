#!/usr/bin/env tsx
/**
 * CLI script: Fetches the GBFS systems catalog and writes it to data/systems.json
 *
 * Usage:
 *   pnpm fetch-systems
 *   pnpm fetch-systems --out path/to/output.json
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchSystemsCatalog } from "../lib/fetch-systems-catalog.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const DEFAULT_OUT = resolve(PROJECT_ROOT, "data/systems.json");

async function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf("--out");
  const outArg = outIdx !== -1 ? args[outIdx + 1] : undefined;
  const outPath = outArg ? resolve(outArg) : DEFAULT_OUT;

  console.log("Fetching GBFS systems catalog…");
  const catalog = await fetchSystemsCatalog();

  console.log(`  Found ${catalog.systems.length} systems`);

  // Count by country
  const byCountry = new Map<string, number>();
  for (const s of catalog.systems) {
    byCountry.set(s.country_code, (byCountry.get(s.country_code) ?? 0) + 1);
  }
  const topCountries = [...byCountry.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);
  console.log("  Top 10 countries:");
  for (const [code, count] of topCountries) {
    console.log(`    ${code}: ${count}`);
  }

  // Count auth-required systems
  const authCount = catalog.systems.filter((s) => s.auth_type).length;
  console.log(`  Systems requiring auth: ${authCount}`);

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(catalog, null, 2));
  console.log(`\nWritten to ${outPath}`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
