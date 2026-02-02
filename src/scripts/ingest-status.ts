#!/usr/bin/env tsx
/**
 * CLI script: Show ingest health dashboard.
 *
 * Reads from the SQLite ingest database and displays:
 * - Overall statistics
 * - Recent failures
 * - Stale systems (no fetch in 24h)
 * - Top systems by fetch count
 *
 * Usage:
 *   pnpm ingest-status
 */

import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { IngestDb } from "../lib/ingest-db.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const DB_PATH = resolve(PROJECT_ROOT, "data/ingest.db");

async function main() {
  if (!existsSync(DB_PATH)) {
    console.error(`No ingest database found at ${DB_PATH}`);
    console.error("Run 'pnpm ingest-init' first.");
    process.exit(1);
  }

  const db = await IngestDb.open(DB_PATH);

  // ── Overall stats ──────────────────────────────────────────────
  const stats = db.getStats();
  console.log("═══ Ingest Status Dashboard ═══\n");
  console.log(`  Systems: ${stats.enabled_systems} enabled / ${stats.total_systems} total`);
  console.log(`  Total fetches: ${stats.total_fetches.toLocaleString()}`);
  console.log(`  Total errors: ${stats.total_errors.toLocaleString()}`);
  console.log(`  Fetches today: ${stats.fetches_today.toLocaleString()}`);
  console.log(`  Errors today: ${stats.errors_today}`);

  // ── Recent errors ──────────────────────────────────────────────
  const errors = db.getRecentErrors(10);
  if (errors.length > 0) {
    console.log(`\n── Recent Errors (last 24h) ──`);
    for (const err of errors) {
      console.log(
        `  ${err.fetched_at}  ${String(err.system_id).padEnd(25)}  ${err.feed_type}  ${err.error}`,
      );
    }
  } else {
    console.log(`\n  No errors in the last 24h ✓`);
  }

  // ── System statuses ────────────────────────────────────────────
  const statuses = db.getSystemStatuses(20);
  if (statuses.length > 0) {
    // Show failing systems first
    const failing = statuses.filter((s) => s.consecutive_fails > 0);
    if (failing.length > 0) {
      console.log(`\n── Failing Systems ──`);
      console.log(
        `  ${"System".padEnd(30)}  ${"Consecutive Fails".padEnd(18)}  Last Error`,
      );
      console.log("  " + "─".repeat(80));
      for (const s of failing) {
        console.log(
          `  ${s.system_id.padEnd(30)}  ${String(s.consecutive_fails).padEnd(18)}  ${s.last_error ?? "—"}`,
        );
      }
    }

    // Show most active systems
    const active = statuses
      .filter((s) => s.total_fetches > 0)
      .sort((a, b) => b.total_fetches - a.total_fetches)
      .slice(0, 10);

    if (active.length > 0) {
      console.log(`\n── Most Active Systems ──`);
      console.log(
        `  ${"System".padEnd(30)}  ${"Fetches".padEnd(10)}  Last Fetch`,
      );
      console.log("  " + "─".repeat(70));
      for (const s of active) {
        console.log(
          `  ${s.system_id.padEnd(30)}  ${String(s.total_fetches).padEnd(10)}  ${s.last_fetch ?? "never"}`,
        );
      }
    }
  } else {
    console.log(`\n  No system activity recorded yet.`);
    console.log(`  Run 'pnpm ingest -- --once' to start ingesting.`);
  }

  db.close();
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
