/**
 * Ingest queue consumer for Cloudflare Workers.
 *
 * Handles messages from the INGEST_QUEUE. Each message represents
 * one GBFS system to fetch. The consumer:
 *   1. Fetches station data (full or incremental)
 *   2. Writes station data to KV
 *   3. Computes and writes system metadata for box assignment
 *   4. Detects content changes and flags dirty plan if station info changed
 *   5. Updates scheduling state (success/failure)
 *
 * To minimize KV reads/writes, the queue handler in index.ts pre-loads
 * shared state (schedule:all, meta:all, plan:dirty) once per batch and
 * passes the in-memory maps here. Each message mutates the maps; the
 * caller writes them back once after the batch completes.
 */

import { fetchStationData } from "../src/lib/fetch-station-data.js";
import {
  fetchAvailability,
  stationDataToAvailabilityInput,
} from "../src/lib/fetch-availability.js";
import { computeSystemMeta, type SystemMeta } from "../src/lib/box-assign-meta.js";
import type { ScheduleMap } from "../src/lib/kv-scheduling.js";
import type {
  GbfsSystem,
  SystemStationData,
} from "../src/types/gbfs.js";

// ── Types ────────────────────────────────────────────────────────────

export interface IngestMessage {
  system_id: string;
  auto_discovery_url: string;
  /** Full GbfsSystem object for first-time fetches. */
  system: GbfsSystem;
}

export interface IngestEnv {
  GBFS_KV: KVNamespace;
  TILE_QUEUE: Queue;
}

/**
 * Pre-loaded shared state passed into each message handler.
 * Mutated in-place; the caller writes back to KV once per batch.
 */
export interface BatchContext {
  scheduleMap: ScheduleMap;
  metaMap: Record<string, SystemMeta>;
  planDirty: boolean;
}

// ── KV key conventions ───────────────────────────────────────────────

const kvStationKey = (id: string) => `station:${id}`;

// ── Content hashing (Workers-compatible, no node:crypto) ─────────────

async function sha256(content: string): Promise<string> {
  const data = new TextEncoder().encode(content);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ── Main handler ─────────────────────────────────────────────────────

/**
 * Process a single ingest message: fetch one system's GBFS data.
 *
 * Reads/writes station data to KV directly (per-system, can't batch).
 * Mutates ctx.scheduleMap, ctx.metaMap, ctx.planDirty in-place — caller
 * is responsible for writing these back to KV after the batch.
 */
export async function handleIngestMessage(
  msg: IngestMessage,
  env: IngestEnv,
  ctx: BatchContext,
): Promise<void> {
  const systemId = msg.system_id;
  const now = new Date().toISOString();

  try {
    // Check for existing cached station data (for incremental fetch)
    const cachedRaw = await env.GBFS_KV.get(kvStationKey(systemId));

    let stationData: SystemStationData;

    if (!cachedRaw) {
      // First fetch: full station data pull (4 HTTP requests)
      stationData = await fetchStationData(msg.system);
    } else {
      // Incremental: re-fetch availability only (2 HTTP requests)
      const cached = JSON.parse(cachedRaw) as SystemStationData;
      const input = stationDataToAvailabilityInput(cached);
      const avail = await fetchAvailability(input);

      // Merge availability into cached station data
      stationData = {
        ...cached,
        fetched_at: avail.fetched_at,
        station_status: avail.station_status ?? cached.station_status,
        free_bike_status: avail.free_bike_status ?? cached.free_bike_status,
        errors: avail.errors,
      };
    }

    // Check for fetch errors (all feeds failed)
    if (stationData.errors.length > 0 && !stationData.station_information && !stationData.free_bike_status) {
      // Record failure in-memory
      const entry = ctx.scheduleMap[systemId];
      if (entry) {
        entry.last_failure_at = now;
        entry.consecutive_fails += 1;
      }
      return;
    }

    // Write station data to KV (24h TTL as safety net)
    await env.GBFS_KV.put(
      kvStationKey(systemId),
      JSON.stringify(stationData),
      { expirationTtl: 86400 },
    );

    // Compute and store system metadata in-memory (no KV read/write)
    const meta = computeSystemMeta(stationData);
    if (meta) {
      ctx.metaMap[systemId] = meta;
    }

    // Content-hash change detection on station_information
    // (station geometry changes require tile rebuilds)
    const schedule = ctx.scheduleMap[systemId];
    let contentHash: string | undefined;

    if (stationData.station_information) {
      const infoJson = JSON.stringify(stationData.station_information);
      contentHash = await sha256(infoJson);

      // If station info changed, flag plan as dirty (in-memory)
      if (schedule && contentHash !== schedule.last_content_hash) {
        ctx.planDirty = true;
      }
    }

    // Record success in-memory
    if (schedule) {
      schedule.last_success_at = now;
      schedule.consecutive_fails = 0;
      if (contentHash !== undefined) {
        schedule.last_content_hash = contentHash;
      }
    }
  } catch (err: unknown) {
    // Record failure in-memory
    const entry = ctx.scheduleMap[systemId];
    if (entry) {
      entry.last_failure_at = now;
      entry.consecutive_fails += 1;
    }
    throw err; // Re-throw so Queue retries the message
  }
}
