/**
 * Per-tile crawl handler for Cloudflare Workers.
 *
 * Each queue message = one tile to crawl. The handler:
 *   1. Reads tile-meta:{boxId} for the self-contained crawl manifest
 *   2. Reads tile-cache:{boxId} — a single blob of all cached SystemStationData
 *   3. For shared systems only: reads station:{systemId} individually
 *   4. Fetches GBFS data for each system (full or availability-only)
 *      - Shared systems with recent data (<5 min) are skipped (freshness skip)
 *   5. Writes tile-cache:{boxId} — one KV write for all non-shared systems
 *   6. For shared systems: writes station:{systemId} individually
 *   7. Builds a KDBush tile from all fetched station data
 *   8. Writes the binary tile to KV
 *   9. Updates tile-meta to track per-system failure counts.
 *      Systems that fail DEAD_THRESHOLD consecutive times are stripped
 *      from the manifest and recorded in the dead-systems KV set.
 *
 * Each tile is fully independent — no shared blobs, no contention.
 *
 * KV ops per tile: ~4 (constant) + 2S for shared systems (S typically 0-2)
 *   tile-meta read + tile-cache read + tile-cache write + tile write = 4
 *   + S station reads + S station writes (shared systems only)
 *   + 1 tile-meta write when fail counts change
 *   + 1 dead-systems read/write when a system crosses the threshold (rare)
 */

import { fetchStationData } from "../src/lib/fetch-station-data.js";
import {
  fetchAvailability,
  stationDataToAvailabilityInput,
} from "../src/lib/fetch-availability.js";
import { extractPoints, buildTile } from "../src/lib/geo-tile.js";
import {
  kvTileMetaKey,
  kvStationKey,
  kvTileKey,
  kvTileCacheKey,
  type TileMeta,
  type TileSystemInfo,
} from "../src/lib/tile-scheduling.js";
import {
  DEAD_THRESHOLD,
  getDeadSystems,
  putDeadSystems,
} from "../src/lib/dead-systems.js";
import type {
  SystemStationData,
  StationPoint,
  GbfsSystem,
} from "../src/types/gbfs.js";

// ── Types ────────────────────────────────────────────────────────────

export interface TileCrawlEnv {
  GBFS_KV: KVNamespace;
}

/** Bundled cache of all non-shared system data for a tile. */
export type TileCache = Record<string, SystemStationData>;

/** Max age (ms) for freshness skip on shared systems. */
const FRESHNESS_SKIP_MS = 5 * 60 * 1000; // 5 minutes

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
  systems_dead: number;
  systems_skipped: number;
  points: number;
}> {
  // Step 1: Read tile metadata + tile cache in parallel
  const [metaRaw, tileCacheRaw] = await Promise.all([
    env.GBFS_KV.get(kvTileMetaKey(boxId)),
    env.GBFS_KV.get(kvTileCacheKey(boxId)),
  ]);

  if (!metaRaw) {
    return { boxId, systems_fetched: 0, systems_failed: 0, systems_dead: 0, systems_skipped: 0, points: 0 };
  }

  const tileMeta = JSON.parse(metaRaw) as TileMeta;

  // Parse tile cache (bundled SystemStationData for non-shared systems)
  let tileCache: TileCache = {};
  if (tileCacheRaw) {
    try {
      tileCache = JSON.parse(tileCacheRaw) as TileCache;
    } catch {
      // Invalid cache — start fresh
    }
  }

  // Step 2: Identify shared vs local systems
  const MAX_SYSTEMS = 100;
  const systems = tileMeta.systems.slice(0, MAX_SYSTEMS);
  const sharedSystems = systems.filter((s) => s.shared);
  const localSystems = systems.filter((s) => !s.shared);

  // Step 3: Read shared systems' station data from individual KV keys
  const sharedCache = new Map<string, SystemStationData>();
  if (sharedSystems.length > 0) {
    const sharedResults = await Promise.all(
      sharedSystems.map((s) => env.GBFS_KV.get(kvStationKey(s.system_id))),
    );
    for (let i = 0; i < sharedSystems.length; i++) {
      if (sharedResults[i]) {
        try {
          sharedCache.set(
            sharedSystems[i]!.system_id,
            JSON.parse(sharedResults[i]!) as SystemStationData,
          );
        } catch {
          // Invalid — treat as uncached
        }
      }
    }
  }

  // Step 4: Fetch each system's data
  const allPoints: StationPoint[] = [];
  let fetched = 0;
  let failed = 0;
  let skipped = 0;
  const outcomes = new Map<string, "success" | "fail">();
  const updatedTileCache: TileCache = {};
  const sharedToWrite: { systemId: string; data: SystemStationData }[] = [];

  for (const sys of systems) {
    const isShared = sys.shared === true;
    const cached = isShared
      ? sharedCache.get(sys.system_id) ?? null
      : tileCache[sys.system_id] ?? null;

    try {
      // Freshness skip for shared systems: if data is <5 min old, reuse as-is
      if (isShared && cached && isFresh(cached.fetched_at)) {
        const points = extractPoints(cached);
        allPoints.push(...points);
        skipped++;
        outcomes.set(sys.system_id, "success");
        // Don't update the cache — it's already fresh
        continue;
      }

      const stationData = await fetchSystemData(sys, cached);
      if (stationData) {
        const points = extractPoints(stationData);
        allPoints.push(...points);
        fetched++;
        outcomes.set(sys.system_id, "success");

        if (isShared) {
          sharedToWrite.push({ systemId: sys.system_id, data: stationData });
        } else {
          updatedTileCache[sys.system_id] = stationData;
        }
      } else {
        failed++;
        outcomes.set(sys.system_id, "fail");
        // Preserve old cached data in tile-cache for failed local systems
        if (!isShared && cached) {
          updatedTileCache[sys.system_id] = cached;
        }
      }
    } catch {
      failed++;
      outcomes.set(sys.system_id, "fail");
      if (!isShared && cached) {
        updatedTileCache[sys.system_id] = cached;
      }
    }
  }

  // Step 5: Write tile-cache (one KV write for all local systems)
  if (Object.keys(updatedTileCache).length > 0 || localSystems.length > 0) {
    await env.GBFS_KV.put(
      kvTileCacheKey(boxId),
      JSON.stringify(updatedTileCache),
      { expirationTtl: 86400 },
    );
  }

  // Step 6: Write shared systems' station data individually
  if (sharedToWrite.length > 0) {
    await Promise.all(
      sharedToWrite.map(({ systemId, data }) =>
        env.GBFS_KV.put(kvStationKey(systemId), JSON.stringify(data), {
          expirationTtl: 86400,
        }),
      ),
    );
  }

  // Step 7: Build and write query tile
  if (allPoints.length > 0) {
    const tileBuffer = buildTile(allPoints);
    await env.GBFS_KV.put(kvTileKey(boxId), tileBuffer);
  }

  // Step 8: Update tile-meta with fail counts — strip dead systems
  const { updatedSystems, deadSystemIds } = updateFailCounts(systems, outcomes);

  const metaChanged =
    updatedSystems.length !== systems.length ||
    updatedSystems.some((s, i) => s.fails !== systems[i]!.fails);

  if (metaChanged) {
    const updatedMeta: TileMeta = {
      ...tileMeta,
      systems: updatedSystems,
    };
    await env.GBFS_KV.put(kvTileMetaKey(boxId), JSON.stringify(updatedMeta));
  }

  // Step 9: Record newly-dead systems in the dead-systems KV set.
  if (deadSystemIds.length > 0) {
    const deadMap = await getDeadSystems(env.GBFS_KV);
    const now = new Date().toISOString();
    for (const id of deadSystemIds) {
      if (!deadMap[id]) {
        deadMap[id] = { since: now, last_checked: now };
      }
    }
    await putDeadSystems(env.GBFS_KV, deadMap);
  }

  return {
    boxId,
    systems_fetched: fetched,
    systems_failed: failed,
    systems_dead: deadSystemIds.length,
    systems_skipped: skipped,
    points: allPoints.length,
  };
}

// ── Freshness check ─────────────────────────────────────────────────

/** Returns true if fetched_at is less than FRESHNESS_SKIP_MS old. */
function isFresh(fetchedAt: string): boolean {
  const age = Date.now() - new Date(fetchedAt).getTime();
  return age < FRESHNESS_SKIP_MS;
}

// ── Fail-count bookkeeping ───────────────────────────────────────────

/**
 * Update per-system fail counts based on crawl outcomes.
 *
 * - Successful systems: reset fails to 0 (field omitted).
 * - Failed systems: increment fails.
 * - Systems reaching DEAD_THRESHOLD: stripped from the returned array
 *   and their IDs collected in deadSystemIds.
 */
export function updateFailCounts(
  systems: TileSystemInfo[],
  outcomes: Map<string, "success" | "fail">,
): { updatedSystems: TileSystemInfo[]; deadSystemIds: string[] } {
  const updatedSystems: TileSystemInfo[] = [];
  const deadSystemIds: string[] = [];

  for (const sys of systems) {
    const outcome = outcomes.get(sys.system_id);

    if (outcome === "success") {
      // Clear fail count on success
      const { fails: _, ...rest } = sys;
      updatedSystems.push(rest);
    } else {
      const newFails = (sys.fails ?? 0) + 1;
      if (newFails >= DEAD_THRESHOLD) {
        // Dead — strip from manifest
        deadSystemIds.push(sys.system_id);
      } else {
        updatedSystems.push({ ...sys, fails: newFails });
      }
    }
  }

  return { updatedSystems, deadSystemIds };
}

// ── Per-system fetch ─────────────────────────────────────────────────

/**
 * Fetch one system's GBFS data.
 *
 * Uses incremental fetch if we have cached station data (2 HTTP requests),
 * otherwise does a full fetch (4 HTTP requests).
 *
 * No KV reads or writes — caller manages caching.
 *
 * @returns The station data, or null on total failure
 */
async function fetchSystemData(
  sys: TileSystemInfo,
  cached: SystemStationData | null,
): Promise<SystemStationData | null> {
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

  if (!cached) {
    // First fetch: full station data pull (4 HTTP requests)
    stationData = await fetchStationData(gbfsSystem);
  } else {
    // Incremental: re-fetch availability only (2 HTTP requests)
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

  return stationData;
}
