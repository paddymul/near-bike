/**
 * Per-tile crawl handler for Cloudflare Workers.
 *
 * Each queue message = one tile to crawl. The handler:
 *   1. Reads tile-meta:{boxId} for the self-contained crawl manifest
 *   2. For each system in the tile:
 *        - Reads cached station data from KV (for incremental fetch)
 *        - Fetches GBFS data (full or availability-only)
 *        - Writes updated station data back to KV
 *   3. Builds a KDBush tile from all fetched station data
 *   4. Writes the binary tile to KV
 *
 * Each tile is fully independent — no shared blobs, no contention.
 *
 * KV ops per tile: (1 + N) reads, (N + 1) writes (N = systems in tile)
 */

import { fetchStationData } from "../src/lib/fetch-station-data.js";
import {
  fetchAvailability,
  stationDataToAvailabilityInput,
} from "../src/lib/fetch-availability.js";
import { extractPoints, buildTile } from "../src/lib/geo-tile.js";
import { computeSystemMeta } from "../src/lib/box-assign-meta.js";
import {
  kvTileMetaKey,
  kvStationKey,
  kvSystemMetaKey,
  kvTileKey,
  type TileMeta,
  type TileSystemInfo,
} from "../src/lib/tile-scheduling.js";
import type {
  SystemStationData,
  StationPoint,
  GbfsSystem,
} from "../src/types/gbfs.js";

// ── Types ────────────────────────────────────────────────────────────

export interface TileCrawlEnv {
  GBFS_KV: KVNamespace;
}

// ── Main handler ─────────────────────────────────────────────────────

/**
 * Crawl one tile: fetch all its systems and rebuild the tile.
 *
 * @returns Summary of what happened for logging
 */
export async function handleTileCrawl(
  boxId: string,
  env: TileCrawlEnv,
): Promise<{
  boxId: string;
  systems_fetched: number;
  systems_failed: number;
  points: number;
}> {
  // Step 1: Read tile metadata (1 KV read)
  const metaRaw = await env.GBFS_KV.get(kvTileMetaKey(boxId));
  if (!metaRaw) {
    return { boxId, systems_fetched: 0, systems_failed: 0, points: 0 };
  }

  const tileMeta = JSON.parse(metaRaw) as TileMeta;

  // Step 2: Fetch each system's station data
  // Cap at 100 systems per invocation to stay within the 1,000 subrequest
  // limit (~6 subrequests per system: 1 KV read + 2-4 HTTP + 1 KV write).
  const MAX_SYSTEMS = 100;
  const systems = tileMeta.systems.slice(0, MAX_SYSTEMS);

  const allPoints: StationPoint[] = [];
  let fetched = 0;
  let failed = 0;

  for (const sys of systems) {
    try {
      const stationData = await fetchSystem(sys, env);
      if (stationData) {
        const points = extractPoints(stationData);
        allPoints.push(...points);
        fetched++;
      } else {
        failed++;
      }
    } catch {
      failed++;
    }
  }

  // Step 3: Build and write tile (even if some systems failed,
  // build from whatever we have)
  if (allPoints.length > 0) {
    const tileBuffer = buildTile(allPoints);
    await env.GBFS_KV.put(kvTileKey(boxId), tileBuffer);
  }

  return { boxId, systems_fetched: fetched, systems_failed: failed, points: allPoints.length };
}

// ── Per-system fetch ─────────────────────────────────────────────────

/**
 * Fetch one system's GBFS data and update the KV cache.
 *
 * Uses incremental fetch if we have cached station data (2 HTTP requests),
 * otherwise does a full fetch (4 HTTP requests).
 *
 * @returns The station data, or null on total failure
 */
async function fetchSystem(
  sys: TileSystemInfo,
  env: TileCrawlEnv,
): Promise<SystemStationData | null> {
  const stationKey = kvStationKey(sys.system_id);

  // Read cached station data (1 KV read)
  const cachedRaw = await env.GBFS_KV.get(stationKey);

  // Build a minimal GbfsSystem for the fetch functions
  const gbfsSystem: GbfsSystem = {
    system_id: sys.system_id,
    auto_discovery_url: sys.auto_discovery_url,
    name: sys.name,
    location: sys.location,
    country_code: sys.country_code,
    url: "",
    supported_versions: [],
    auth_info_url: null,
    auth_type: null,
    auth_param_name: null,
  };

  let stationData: SystemStationData;

  if (!cachedRaw) {
    // First fetch: full station data pull (4 HTTP requests)
    stationData = await fetchStationData(gbfsSystem);
  } else {
    // Incremental: re-fetch availability only (2 HTTP requests)
    const cached = JSON.parse(cachedRaw) as SystemStationData;
    const input = stationDataToAvailabilityInput(cached);
    const avail = await fetchAvailability(input);

    stationData = {
      ...cached,
      fetched_at: avail.fetched_at,
      station_status: avail.station_status ?? cached.station_status,
      free_bike_status: avail.free_bike_status ?? cached.free_bike_status,
      errors: avail.errors,
    };
  }

  // Check for total failure (all feeds failed)
  if (
    stationData.errors.length > 0 &&
    !stationData.station_information &&
    !stationData.free_bike_status
  ) {
    return null;
  }

  // Write station data to KV (24h TTL as safety net) — 1 KV write
  await env.GBFS_KV.put(stationKey, JSON.stringify(stationData), {
    expirationTtl: 86400,
  });

  // Write lightweight system-meta for the planner (1 KV write, ~200 bytes)
  // This avoids the planner needing to read full station data for all systems.
  const meta = computeSystemMeta(stationData);
  if (meta) {
    await env.GBFS_KV.put(kvSystemMetaKey(sys.system_id), JSON.stringify(meta), {
      expirationTtl: 86400,
    });
  }

  return stationData;
}
