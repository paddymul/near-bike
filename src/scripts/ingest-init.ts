#!/usr/bin/env tsx
/**
 * CLI script: Initialize the ingest SQLite database.
 *
 * Reads the systems catalog (data/systems.json) and populates
 * the system_config table with all known systems.
 *
 * Usage:
 *   pnpm ingest-init
 */

import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SystemsCatalog } from "../types/gbfs.js";
import { IngestDb } from "../lib/ingest-db.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const DB_PATH = resolve(PROJECT_ROOT, "data/ingest.db");
const CATALOG_PATH = resolve(PROJECT_ROOT, "data/systems.json");

async function main() {
  // Load systems catalog
  if (!existsSync(CATALOG_PATH)) {
    console.error(`No systems catalog found at ${CATALOG_PATH}`);
    console.error("Run 'pnpm fetch-systems' first.");
    process.exit(1);
  }

  const catalog = JSON.parse(
    readFileSync(CATALOG_PATH, "utf-8"),
  ) as SystemsCatalog;

  console.log(
    `Loaded ${catalog.systems.length} systems from catalog (fetched ${catalog.fetched_at})`,
  );

  // Open/create database
  const db = await IngestDb.open(DB_PATH);

  let added = 0;
  let skipped = 0;

  for (const system of catalog.systems) {
    // Extract host from auto_discovery_url for rate limiting
    let host: string | null = null;
    try {
      host = new URL(system.auto_discovery_url).hostname;
    } catch {
      // Invalid URL — skip host extraction
    }

    // Skip authenticated systems for now (v2)
    const enabled = !system.auth_type;

    const existing = db.getSystemConfig(system.system_id);
    if (existing) {
      skipped++;
      continue;
    }

    db.upsertSystemConfig({
      system_id: system.system_id,
      enabled,
      host,
      priority: 5,
    });
    added++;
  }

  db.save();
  db.close();

  console.log(`\nDatabase: ${DB_PATH}`);
  console.log(`  Added: ${added} systems`);
  console.log(`  Skipped (already existed): ${skipped}`);

  const counts = (await IngestDb.open(DB_PATH));
  const { total, enabled } = counts.getSystemCount();
  counts.close();
  console.log(`  Total: ${total} (${enabled} enabled)`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
