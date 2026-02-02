#!/usr/bin/env tsx
/**
 * CLI script: Main ingest loop.
 *
 * Fetches GBFS feeds for all enabled systems, writes time-series
 * snapshots, and logs everything to the SQLite metadata database.
 *
 * Usage:
 *   pnpm ingest                      # Run continuous loop
 *   pnpm ingest -- --once            # Single pass, then exit
 *   pnpm ingest -- paris             # Ingest only matching systems
 *   pnpm ingest -- paris --once      # Single pass, one system
 *   pnpm ingest -- --interval 60     # Check every 60s instead of default 5s
 */

import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { IngestDb } from "../lib/ingest-db.js";
import { sha256, hasChanged } from "../lib/content-hash.js";
import {
  runBatch,
  getInterval,
  isDue,
  extractHost,
  getBackoffMs,
  type FetchTask,
  type FetchResult,
} from "../lib/ingest-scheduler.js";
import { fetchStationData } from "../lib/fetch-station-data.js";
import {
  fetchAvailability,
  stationDataToAvailabilityInput,
} from "../lib/fetch-availability.js";
import type {
  GbfsSystem,
  SystemStationData,
  SystemAvailabilityData,
  SystemsCatalog,
} from "../types/gbfs.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const DB_PATH = resolve(PROJECT_ROOT, "data/ingest.db");
const STATIONS_DIR = resolve(PROJECT_ROOT, "data/stations");
const SNAPSHOTS_DIR = resolve(PROJECT_ROOT, "data/snapshots");
const SYSTEMS_PATH = resolve(PROJECT_ROOT, "data/systems.json");

// ── Types ────────────────────────────────────────────────────────────

interface IngestResult {
  system_id: string;
  feed_type: string;
  success: boolean;
  changed: boolean;
  rows: number;
  bytes: number;
  duration_ms: number;
  error?: string;
  content_hash?: string;
  snapshot_path?: string;
}

// ── CLI argument parsing ─────────────────────────────────────────────

interface CliArgs {
  once: boolean;
  filter: string | null;
  loopInterval: number; // seconds between loop checks
}

function parseArgs(): CliArgs {
  const args = process.argv.slice(2);
  let once = false;
  let filter: string | null = null;
  let loopInterval = 5;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--once") {
      once = true;
    } else if (arg === "--interval") {
      const val = args[i + 1];
      if (val) {
        loopInterval = parseInt(val, 10);
        i++;
      }
    } else if (!arg.startsWith("--")) {
      filter = arg;
    }
  }

  return { once, filter, loopInterval };
}

// ── Snapshot writing ─────────────────────────────────────────────────

/**
 * Get the snapshot directory path for the current time bucket.
 * Format: snapshots/YYYY-MM-DD/HH-MM/
 *
 * Buckets to the nearest 5 minutes.
 */
function getSnapshotDir(now: Date): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const min = Math.floor(now.getUTCMinutes() / 5) * 5;
  const mmStr = String(min).padStart(2, "0");

  return resolve(SNAPSHOTS_DIR, `${yyyy}-${mm}-${dd}`, `${hh}-${mmStr}`);
}

/**
 * Write a snapshot file and return the relative path.
 */
function writeSnapshot(
  snapshotDir: string,
  systemId: string,
  feedType: string,
  data: unknown,
): string {
  mkdirSync(snapshotDir, { recursive: true });
  const filename = `${systemId}.${feedType}.json`;
  const filePath = resolve(snapshotDir, filename);
  const json = JSON.stringify(data);
  writeFileSync(filePath, json);

  // Return relative path from project root
  return filePath.replace(PROJECT_ROOT + "/", "");
}

// ── System lookup ────────────────────────────────────────────────────

/**
 * Load the systems catalog from disk.
 */
function loadCatalog(): SystemsCatalog | null {
  if (!existsSync(SYSTEMS_PATH)) return null;
  return JSON.parse(readFileSync(SYSTEMS_PATH, "utf-8")) as SystemsCatalog;
}

/**
 * Load cached station data from disk (for the discovery URLs).
 */
function loadStationData(systemId: string): SystemStationData | null {
  const filePath = resolve(STATIONS_DIR, `${systemId}.json`);
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf-8")) as SystemStationData;
  } catch {
    return null;
  }
}

/**
 * Find a system in the catalog by system_id.
 */
function findSystem(
  catalog: SystemsCatalog,
  systemId: string,
): GbfsSystem | undefined {
  return catalog.systems.find(
    (s) => s.system_id.toLowerCase() === systemId.toLowerCase(),
  );
}

// ── Ingest one system ────────────────────────────────────────────────

/**
 * Fetch and process a single system's feeds.
 * Returns one or more IngestResult entries.
 */
async function ingestSystem(
  system: GbfsSystem,
  db: IngestDb,
  now: Date,
): Promise<IngestResult[]> {
  const results: IngestResult[] = [];
  const systemId = system.system_id;
  const snapshotDir = getSnapshotDir(now);

  // Check if we have cached station data (for discovery URLs)
  const cached = loadStationData(systemId);

  if (!cached) {
    // First fetch: need to do a full station data pull
    const start = performance.now();
    try {
      const data = await fetchStationData(system);
      const duration_ms = Math.round(performance.now() - start);

      // Save to stations/ as the "latest" copy
      mkdirSync(STATIONS_DIR, { recursive: true });
      const stationJson = JSON.stringify(data, null, 2);
      writeFileSync(resolve(STATIONS_DIR, `${systemId}.json`), stationJson);

      // Log station_info
      const infoJson = data.station_information
        ? JSON.stringify(data.station_information)
        : "";
      const infoHash = infoJson ? sha256(infoJson) : null;
      const infoRows = data.station_information?.data?.stations?.length ?? 0;

      if (infoJson) {
        const snapshotPath = writeSnapshot(
          snapshotDir,
          systemId,
          "station_info",
          data.station_information,
        );
        results.push({
          system_id: systemId,
          feed_type: "station_info",
          success: true,
          changed: true,
          rows: infoRows,
          bytes: Buffer.byteLength(infoJson),
          duration_ms,
          content_hash: infoHash ?? undefined,
          snapshot_path: snapshotPath,
        });
      }

      // Log status
      const statusJson = data.station_status
        ? JSON.stringify(data.station_status)
        : "";
      const statusHash = statusJson ? sha256(statusJson) : null;
      const statusRows = data.station_status?.data?.stations?.length ?? 0;

      if (statusJson) {
        const snapshotPath = writeSnapshot(
          snapshotDir,
          systemId,
          "status",
          data.station_status,
        );
        results.push({
          system_id: systemId,
          feed_type: "status",
          success: true,
          changed: true,
          rows: statusRows,
          bytes: Buffer.byteLength(statusJson),
          duration_ms,
          content_hash: statusHash ?? undefined,
          snapshot_path: snapshotPath,
        });
      }

      // Log vehicles
      const vehiclesJson = data.free_bike_status
        ? JSON.stringify(data.free_bike_status)
        : "";
      const vehiclesHash = vehiclesJson ? sha256(vehiclesJson) : null;
      const vehicleRows =
        data.free_bike_status?.data?.bikes?.length ?? 0;

      if (vehiclesJson) {
        const snapshotPath = writeSnapshot(
          snapshotDir,
          systemId,
          "vehicles",
          data.free_bike_status,
        );
        results.push({
          system_id: systemId,
          feed_type: "vehicles",
          success: true,
          changed: true,
          rows: vehicleRows,
          bytes: Buffer.byteLength(vehiclesJson),
          duration_ms,
          content_hash: vehiclesHash ?? undefined,
          snapshot_path: snapshotPath,
        });
      }

      // Handle errors from the fetch
      if (data.errors.length > 0) {
        for (const err of data.errors) {
          results.push({
            system_id: systemId,
            feed_type: "discovery",
            success: false,
            changed: false,
            rows: 0,
            bytes: 0,
            duration_ms,
            error: err,
          });
        }
      }
    } catch (err: unknown) {
      const duration_ms = Math.round(performance.now() - start);
      results.push({
        system_id: systemId,
        feed_type: "discovery",
        success: false,
        changed: false,
        rows: 0,
        bytes: 0,
        duration_ms,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return results;
  }

  // Incremental fetch: we have cached data, just re-fetch availability
  const start = performance.now();
  try {
    const input = stationDataToAvailabilityInput(cached);
    const avail: SystemAvailabilityData = await fetchAvailability(input);
    const duration_ms = Math.round(performance.now() - start);

    // Check station_status for changes
    if (avail.station_status) {
      const statusJson = JSON.stringify(avail.station_status);
      const prevHash = db.getLastHash(systemId, "status");
      const { changed, hash } = hasChanged(statusJson, prevHash);
      const statusRows = avail.station_status.data?.stations?.length ?? 0;

      let snapshotPath: string | undefined;
      if (changed) {
        snapshotPath = writeSnapshot(
          snapshotDir,
          systemId,
          "status",
          avail.station_status,
        );
      }

      results.push({
        system_id: systemId,
        feed_type: "status",
        success: true,
        changed,
        rows: statusRows,
        bytes: Buffer.byteLength(statusJson),
        duration_ms,
        content_hash: hash,
        snapshot_path: snapshotPath,
      });
    }

    // Check free_bike_status for changes
    if (avail.free_bike_status) {
      const vehiclesJson = JSON.stringify(avail.free_bike_status);
      const prevHash = db.getLastHash(systemId, "vehicles");
      const { changed, hash } = hasChanged(vehiclesJson, prevHash);
      const vehicleRows = avail.free_bike_status.data?.bikes?.length ?? 0;

      let snapshotPath: string | undefined;
      if (changed) {
        snapshotPath = writeSnapshot(
          snapshotDir,
          systemId,
          "vehicles",
          avail.free_bike_status,
        );
      }

      results.push({
        system_id: systemId,
        feed_type: "vehicles",
        success: true,
        changed,
        rows: vehicleRows,
        bytes: Buffer.byteLength(vehiclesJson),
        duration_ms,
        content_hash: hash,
        snapshot_path: snapshotPath,
      });
    }

    // Handle errors from the fetch
    if (avail.errors.length > 0) {
      for (const err of avail.errors) {
        results.push({
          system_id: systemId,
          feed_type: "status",
          success: false,
          changed: false,
          rows: 0,
          bytes: 0,
          duration_ms,
          error: err,
        });
      }
    }
  } catch (err: unknown) {
    const duration_ms = Math.round(performance.now() - start);
    results.push({
      system_id: systemId,
      feed_type: "status",
      success: false,
      changed: false,
      rows: 0,
      bytes: 0,
      duration_ms,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return results;
}

// ── Main ─────────────────────────────────────────────────────────────

async function main() {
  const { once, filter, loopInterval } = parseArgs();

  // Verify prerequisites
  if (!existsSync(DB_PATH)) {
    console.error(`No ingest database found at ${DB_PATH}`);
    console.error("Run 'pnpm ingest-init' first.");
    process.exit(1);
  }

  const catalog = loadCatalog();
  if (!catalog) {
    console.error(`No systems catalog found at ${SYSTEMS_PATH}`);
    console.error("Run 'pnpm fetch-systems' first.");
    process.exit(1);
  }

  const db = await IngestDb.open(DB_PATH);

  // Graceful shutdown
  const abortController = new AbortController();
  let stopping = false;

  function shutdown() {
    if (stopping) return;
    stopping = true;
    console.log("\nShutting down… (finishing current batch)");
    abortController.abort();
  }

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  if (once) {
    console.log("Running single ingest pass…");
  } else {
    console.log(`Starting ingest loop (check every ${loopInterval}s)…`);
    console.log("Press Ctrl+C to stop.\n");
  }

  let totalFetched = 0;
  let totalErrors = 0;
  let passes = 0;

  // ── Main loop ──────────────────────────────────────────────────────

  while (!stopping) {
    passes++;
    const passStart = performance.now();
    const now = new Date();

    // Get enabled systems from DB
    let systems = db.getEnabledSystems();

    // Apply filter if specified
    if (filter) {
      const lowerFilter = filter.toLowerCase();
      systems = systems.filter((s) =>
        s.system_id.toLowerCase().includes(lowerFilter),
      );
    }

    // Filter to systems that are due for fetching
    const due = systems.filter((sys) => {
      const interval = getInterval(sys, now);
      const lastFetch = db.getLastFetchTime(sys.system_id, "status");
      const backoff = getBackoffMs(sys.consecutive_fails);

      // If system has consecutive failures, add backoff delay
      if (backoff > 0) {
        const lastAttempt = sys.last_failure_at;
        if (lastAttempt) {
          const elapsed = now.getTime() - new Date(lastAttempt).getTime();
          if (elapsed < backoff) return false;
        }
      }

      return isDue(lastFetch, interval, now);
    });

    if (due.length === 0) {
      if (once) {
        console.log("No systems due for fetching.");
        break;
      }
      // Wait and check again
      await sleep(loopInterval * 1000);
      continue;
    }

    console.log(
      `\n─── Pass ${passes} at ${now.toISOString()} ─── ${due.length} systems due`,
    );

    // Build fetch tasks
    const tasks: FetchTask<IngestResult[]>[] = due.map((sys) => {
      const system = findSystem(catalog, sys.system_id);
      if (!system) {
        return {
          id: sys.system_id,
          host: sys.host ?? "unknown",
          execute: async () => [
            {
              system_id: sys.system_id,
              feed_type: "discovery",
              success: false,
              changed: false,
              rows: 0,
              bytes: 0,
              duration_ms: 0,
              error: `System "${sys.system_id}" not found in catalog`,
            },
          ],
        };
      }

      return {
        id: sys.system_id,
        host: sys.host ?? extractHost(system.auto_discovery_url),
        execute: () => ingestSystem(system, db, now),
      };
    });

    // Run batch with concurrency limiting
    const batchResults = await runBatch(tasks, {
      concurrency: 20,
      perHostDelay: 1000,
      signal: abortController.signal,
      onStart: (id) => {
        process.stdout.write(`  ↻ ${id}…`);
      },
      onDone: (result) => {
        const r = result as FetchResult<IngestResult[]>;
        if (r.error) {
          console.log(` ✗ (${r.duration_ms}ms)`);
        } else {
          const changed = r.result?.filter((x) => x.changed).length ?? 0;
          const total = r.result?.length ?? 0;
          console.log(
            ` ✓ ${changed}/${total} changed (${r.duration_ms}ms)`,
          );
        }
      },
    });

    // Process results: log to SQLite and update system configs
    let passErrors = 0;
    let passFetched = 0;

    for (const batchResult of batchResults) {
      const ingestResults = batchResult.result ?? [];

      // If the batch itself failed (not individual feeds)
      if (batchResult.error) {
        db.logFetch({
          system_id: batchResult.id,
          feed_type: "discovery",
          fetched_at: now.toISOString(),
          duration_ms: batchResult.duration_ms,
          http_status: null,
          bytes: null,
          rows: null,
          rows_changed: null,
          content_hash: null,
          ttl: null,
          last_updated: null,
          error: batchResult.error.message,
          snapshot_path: null,
        });
        db.recordFailure(batchResult.id, now.toISOString());
        passErrors++;
        continue;
      }

      let hasError = false;

      for (const r of ingestResults) {
        db.logFetch({
          system_id: r.system_id,
          feed_type: r.feed_type,
          fetched_at: now.toISOString(),
          duration_ms: r.duration_ms,
          http_status: r.success ? 200 : null,
          bytes: r.bytes,
          rows: r.rows,
          rows_changed: null, // TODO: compute diff from previous
          content_hash: r.content_hash ?? null,
          ttl: null,
          last_updated: null,
          error: r.error ?? null,
          snapshot_path: r.snapshot_path ?? null,
        });

        if (r.success) {
          passFetched++;
        } else {
          passErrors++;
          hasError = true;
        }
      }

      // Update system config
      const systemId = batchResult.id;
      if (hasError && ingestResults.every((r) => !r.success)) {
        db.recordFailure(systemId, now.toISOString());
      } else if (ingestResults.some((r) => r.success)) {
        db.recordSuccess(systemId, now.toISOString());
      }
    }

    // Save DB after each pass
    db.save();

    totalFetched += passFetched;
    totalErrors += passErrors;

    const passElapsed = ((performance.now() - passStart) / 1000).toFixed(1);
    console.log(
      `  Pass complete: ${passFetched} feeds ok, ${passErrors} errors (${passElapsed}s)`,
    );

    if (once) break;

    // Wait before next check
    if (!stopping) {
      await sleep(loopInterval * 1000);
    }
  }

  // ── Summary ────────────────────────────────────────────────────────

  console.log(`\n═══ Ingest Summary ═══`);
  console.log(`  Passes: ${passes}`);
  console.log(`  Total feeds fetched: ${totalFetched}`);
  console.log(`  Total errors: ${totalErrors}`);

  db.close();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
