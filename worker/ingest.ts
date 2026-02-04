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
 */

import { fetchStationData } from "../src/lib/fetch-station-data.js";
import {
  fetchAvailability,
  stationDataToAvailabilityInput,
} from "../src/lib/fetch-availability.js";
import { computeSystemMeta } from "../src/lib/box-assign-meta.js";
import {
  getScheduleEntry,
  recordSuccess,
  recordFailure,
  type KVStore,
} from "../src/lib/kv-scheduling.js";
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

// ── KV key conventions ───────────────────────────────────────────────

const kvStationKey = (id: string) => `station:${id}`;
const META_ALL = "meta:all";
const PLAN_DIRTY = "plan:dirty";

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
 */
export async function handleIngestMessage(
  msg: IngestMessage,
  env: IngestEnv,
): Promise<void> {
  const kv = env.GBFS_KV as unknown as KVStore;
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
      await recordFailure(kv, systemId, now);
      return;
    }

    // Write station data to KV (24h TTL as safety net)
    await env.GBFS_KV.put(
      kvStationKey(systemId),
      JSON.stringify(stationData),
      { expirationTtl: 86400 },
    );

    // Compute and store system metadata for box assignment (read-modify-write meta:all)
    const meta = computeSystemMeta(stationData);
    if (meta) {
      const metaRaw = await env.GBFS_KV.get(META_ALL);
      const metaMap: Record<string, typeof meta> = metaRaw ? JSON.parse(metaRaw) : {};
      metaMap[systemId] = meta;
      await env.GBFS_KV.put(META_ALL, JSON.stringify(metaMap));
    }

    // Content-hash change detection on station_information
    // (station geometry changes require tile rebuilds)
    const schedule = await getScheduleEntry(kv, systemId);
    let contentHash: string | undefined;

    if (stationData.station_information) {
      const infoJson = JSON.stringify(stationData.station_information);
      contentHash = await sha256(infoJson);

      // If station info changed, flag plan as dirty
      if (schedule && contentHash !== schedule.last_content_hash) {
        await env.GBFS_KV.put(PLAN_DIRTY, "1");
      }
    }

    // Record success
    await recordSuccess(kv, systemId, now, contentHash);
  } catch (err: unknown) {
    // Record failure for scheduling backoff
    await recordFailure(kv, systemId, now);
    throw err; // Re-throw so Queue retries the message
  }
}
