/**
 * Planner for tile-based crawl architecture (runs 4x/day).
 *
 * Reads the systems catalog + station data from KV, runs box assignment,
 * and writes out:
 *   - tile-meta:{boxId} for each tile (self-contained crawl manifest)
 *   - tile-cohorts (modulo scheduling map)
 *   - tile:box-index (spatial routing index for queries)
 *   - all-system-meta (consolidated SystemMeta blob from tile-cache data)
 *
 * Split-system detection: systems that appear in multiple tiles are flagged
 * shared: true in tile-meta. These use station:{id} KV keys instead of
 * tile-cache for caching (since they need to be readable from multiple tiles).
 *
 * Triggered by the cron (every 6 hours) after catalog refresh,
 * or manually via /planner/run.
 *
 * Also used by /ingest/init for cold-start setup (same logic, but
 * without station data — uses catalog alone for rough grouping).
 */

import {
  assignBoxesFromMeta,
  computeSystemMeta,
  type SystemMeta,
  type MetaBoxAssignment,
} from "../src/lib/box-assign-meta.js";
import { buildBoxIndex } from "../src/lib/geo-tile.js";
import type { BoxAssignment } from "../src/lib/box-assign.js";
import type { StationPoint, SystemStationData } from "../src/types/gbfs.js";
import {
  assignCohorts,
  systemToTileInfo,
  kvTileMetaKey,
  kvStationKey,
  kvTileCacheKey,
  KV_TILE_CACHE_PREFIX,
  type TileMeta,
  type TileSystemInfo,
  type TileCohortMap,
  KV_TILE_COHORTS,
  KV_TILE_META_PREFIX,
  KV_BOX_INDEX,
  KV_SYSTEMS_CATALOG,
} from "../src/lib/tile-scheduling.js";
import type { TileCache } from "./tile-crawl.js";
import type { SystemsCatalog, GbfsSystem } from "../src/types/gbfs.js";
import { getDeadSystems } from "../src/lib/dead-systems.js";

// ── Types ────────────────────────────────────────────────────────────

export interface PlannerEnv {
  GBFS_KV: KVNamespace;
}

export interface PlannerResult {
  total_boxes: number;
  total_systems: number;
  dead_systems_excluded: number;
  tiles_written: number;
}

// ── Planner ──────────────────────────────────────────────────────────

/**
 * Run the full planner: catalog + station data → tile assignments.
 *
 * 1. Load systems catalog from KV
 * 2. Load station data per system to compute metadata (or use catalog
 *    fields for rough grouping if no station data exists yet)
 * 3. Run assignBoxesFromMeta()
 * 4. Write tile-meta:{boxId} for each tile
 * 5. Write tile-cohorts
 * 6. Write tile:box-index
 */
export async function runPlanner(env: PlannerEnv): Promise<PlannerResult> {
  const kv = env.GBFS_KV;

  // Step 1: Load catalog
  const catalogRaw = await kv.get(KV_SYSTEMS_CATALOG);
  if (!catalogRaw) {
    return { total_boxes: 0, total_systems: 0, dead_systems_excluded: 0, tiles_written: 0 };
  }
  const catalog = JSON.parse(catalogRaw) as SystemsCatalog;

  // Load dead-systems set — these are excluded from tile manifests so they
  // cost zero during normal crawl cycles. The daily probe tests them and
  // removes recovered systems before the planner runs.
  const deadSystemIds = new Set(Object.keys(await getDeadSystems(kv)));

  // Step 2: Build system metadata from station data where available
  const metas: SystemMeta[] = [];
  const systemMap = new Map<string, GbfsSystem>();
  for (const sys of catalog.systems) {
    systemMap.set(sys.system_id, sys);
  }

  // Read station data for systems that have been crawled.
  // On cold start, skip station reads entirely (saves 1,200+ subrequests)
  // since no station data exists yet — all metas will be synthetic.
  // We detect cold start by checking if any tile-meta keys exist.
  const systemIds = catalog.systems.map((s) => s.system_id);
  const BATCH_SIZE = 50;

  const tileMetaList = await kv.list({ prefix: "tile-meta:" });
  const isColdStart = tileMetaList.keys.length === 0;

  // Track uncrawled systems separately - they'll be chunked into small tiles
  // instead of going through geographic box assignment (which would lump them
  // all into one mega-tile at 0,0).
  let uncrawledSystemIds: string[] = [];

  if (!isColdStart) {
    // Read all system-meta from a single consolidated blob.
    // This is updated incrementally by tile-crawl.
    // Single read = 1 subrequest instead of 1000+.
    const allMetaRaw = await kv.get("all-system-meta");
    if (allMetaRaw) {
      try {
        const allMeta = JSON.parse(allMetaRaw) as Record<string, SystemMeta>;
        const crawledIds = new Set(Object.keys(allMeta));

        // Identify uncrawled systems
        uncrawledSystemIds = systemIds.filter((id) => !crawledIds.has(id));

        // Collect all metas
        for (const meta of Object.values(allMeta)) {
          metas.push(meta);
        }
      } catch {
        // Fallback: treat all as uncrawled if blob is invalid
        uncrawledSystemIds = systemIds;
      }
    } else {
      // No consolidated meta yet - fall back to listing system-meta keys
      // This is a one-time migration path
      const metaKeys: string[] = [];
      let cursor: string | undefined;
      do {
        const metaList = await kv.list({ prefix: "system-meta:", cursor });
        for (const key of metaList.keys) {
          metaKeys.push(key.name);
        }
        cursor = metaList.list_complete ? undefined : metaList.cursor;
      } while (cursor);

      const crawledIds = new Set<string>();
      for (const key of metaKeys) {
        crawledIds.add(key.replace("system-meta:", ""));
      }

      uncrawledSystemIds = systemIds.filter((id) => !crawledIds.has(id));

      // Read system-meta values in batches
      for (let i = 0; i < metaKeys.length; i += BATCH_SIZE) {
        const batch = metaKeys.slice(i, i + BATCH_SIZE);
        const results = await Promise.all(batch.map((key) => kv.get(key)));

        for (let j = 0; j < batch.length; j++) {
          const raw = results[j];
          if (raw) {
            try {
              const meta = JSON.parse(raw) as SystemMeta;
              metas.push(meta);
            } catch {
              // Invalid meta
            }
          }
        }
      }
    }
  } else {
    // Cold start: all systems are uncrawled
    uncrawledSystemIds = systemIds;
  }

  if (metas.length === 0 && uncrawledSystemIds.length === 0) {
    return { total_boxes: 0, total_systems: 0, dead_systems_excluded: 0, tiles_written: 0 };
  }

  // Step 3: Run box assignment (or chunk evenly for cold start)
  let tilesWritten = 0;

  if (isColdStart) {
    // Cold start: skip geographic box assignment (all centroids are 0,0).
    // Instead, chunk systems into small tiles (~8 systems each) so the
    // queue consumer stays well under the 1,000 subrequest limit per tile.
    const SYSTEMS_PER_TILE = 25;
    const chunks: GbfsSystem[][] = [];
    for (let i = 0; i < catalog.systems.length; i += SYSTEMS_PER_TILE) {
      chunks.push(catalog.systems.slice(i, i + SYSTEMS_PER_TILE));
    }

    const boxIds: string[] = [];
    for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
      const batch = chunks.slice(i, i + BATCH_SIZE);
      await Promise.all(
        batch.map((chunk, batchIdx) => {
          const boxId = `init-${String(i + batchIdx).padStart(4, "0")}`;
          boxIds.push(boxId);
          const tileMeta: TileMeta = {
            boxId,
            bbox: { minLat: -90, maxLat: 90, minLon: -180, maxLon: 180 },
            center: { lat: 0, lon: 0 },
            systems: chunk.map(systemToTileInfo),
          };
          tilesWritten++;
          return kv.put(kvTileMetaKey(boxId), JSON.stringify(tileMeta));
        }),
      );
    }

    // Write cohort map and placeholder box-index
    const cohorts = assignCohorts(boxIds);
    await kv.put(KV_TILE_COHORTS, JSON.stringify(cohorts));
    await kv.put(KV_BOX_INDEX, buildBoxIndex([]));

    return {
      total_boxes: boxIds.length,
      total_systems: catalog.systems.length,
      dead_systems_excluded: 0,
      tiles_written: tilesWritten,
    };
  }

  // Normal (non-cold-start) path: geographic box assignment for crawled systems
  const boxes = metas.length > 0 ? assignBoxesFromMeta(metas) : [];
  const allBoxIds: string[] = boxes.map((b) => b.boxId);

  // Detect split systems: count how many boxes each system_id appears in.
  // Systems in >1 box get shared: true so tile-crawl uses station:{id} KV keys.
  const systemBoxCount = new Map<string, number>();
  for (const box of boxes) {
    for (const id of box.system_ids) {
      systemBoxCount.set(id, (systemBoxCount.get(id) ?? 0) + 1);
    }
  }
  const sharedSystemIds = new Set<string>();
  for (const [id, count] of systemBoxCount) {
    if (count > 1) sharedSystemIds.add(id);
  }

  // Step 4a: Write tile-meta for geographic boxes (crawled systems)
  for (let i = 0; i < boxes.length; i += BATCH_SIZE) {
    const batch = boxes.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map((box) => {
        const systems: TileSystemInfo[] = box.system_ids
          .filter((id) => !deadSystemIds.has(id))
          .map((id) => {
            const sys = systemMap.get(id);
            if (!sys) return null;
            const info = systemToTileInfo(sys);
            if (sharedSystemIds.has(id)) {
              info.shared = true;
            }
            return info;
          })
          .filter((s): s is NonNullable<typeof s> => s !== null);

        const tileMeta: TileMeta = {
          boxId: box.boxId,
          bbox: box.bbox,
          center: box.center,
          systems,
        };
        tilesWritten++;
        return kv.put(kvTileMetaKey(box.boxId), JSON.stringify(tileMeta));
      }),
    );
  }

  // Step 4b: Chunk uncrawled systems into small tiles (avoid mega-tile at 0,0)
  // Exclude dead systems — they've already been probed today.
  const SYSTEMS_PER_UNCRAWLED_TILE = 25;
  const liveUncrawledIds = uncrawledSystemIds.filter((id) => !deadSystemIds.has(id));
  if (liveUncrawledIds.length > 0) {
    const uncrawledChunks: string[][] = [];
    for (let i = 0; i < liveUncrawledIds.length; i += SYSTEMS_PER_UNCRAWLED_TILE) {
      uncrawledChunks.push(liveUncrawledIds.slice(i, i + SYSTEMS_PER_UNCRAWLED_TILE));
    }

    for (let i = 0; i < uncrawledChunks.length; i += BATCH_SIZE) {
      const batch = uncrawledChunks.slice(i, i + BATCH_SIZE);
      await Promise.all(
        batch.map((chunk, batchIdx) => {
          const boxId = `uncrawled-${String(i + batchIdx).padStart(4, "0")}`;
          allBoxIds.push(boxId);
          const tileMeta: TileMeta = {
            boxId,
            bbox: { minLat: -90, maxLat: 90, minLon: -180, maxLon: 180 },
            center: { lat: 0, lon: 0 },
            systems: chunk
              .map((id) => systemMap.get(id))
              .filter((s): s is GbfsSystem => s !== undefined)
              .map(systemToTileInfo),
          };
          tilesWritten++;
          return kv.put(kvTileMetaKey(boxId), JSON.stringify(tileMeta));
        }),
      );
    }
  }

  // Step 5: Delete stale tile-meta keys from previous plan
  const newBoxIdSet = new Set(allBoxIds);
  const staleKeys = tileMetaList.keys
    .map((k) => k.name)
    .filter((name) => !newBoxIdSet.has(name.replace(KV_TILE_META_PREFIX, "")));
  for (let i = 0; i < staleKeys.length; i += BATCH_SIZE) {
    const batch = staleKeys.slice(i, i + BATCH_SIZE);
    await Promise.all(batch.map((k) => kv.delete(k)));
  }

  // Step 6: Write cohort map (includes both geographic and uncrawled tiles)
  const cohorts = assignCohorts(allBoxIds);
  await kv.put(KV_TILE_COHORTS, JSON.stringify(cohorts));

  // Step 7: Write box-index (spatial routing tile for queries)
  // Only include geographic boxes - uncrawled tiles don't have real coordinates
  const boxAssignments: BoxAssignment[] = boxes.map((meta) => ({
    boxId: meta.boxId,
    center: meta.center,
    bbox: meta.bbox,
    systems: meta.system_ids,
    points: new Array(meta.point_count) as StationPoint[],
  }));
  const indexBuffer = buildBoxIndex(boxAssignments);
  await kv.put(KV_BOX_INDEX, indexBuffer);

  // Step 8: Compute all-system-meta from tile-cache + shared station keys.
  // This replaces per-crawl system-meta writes — the planner is the single
  // writer of the all-system-meta blob.
  //
  // Optimization: if we already have a recent all-system-meta blob, reuse
  // it and only scan uncrawled tiles for new entries. This avoids reading
  // ALL tile-cache blobs (which can exceed CPU time limits at scale).
  const existingMeta = metas.length > 0
    ? Object.fromEntries(metas.map((m) => [m.system_id, m]))
    : null;
  await computeAndWriteAllSystemMeta(kv, allBoxIds, sharedSystemIds, existingMeta);

  return {
    total_boxes: allBoxIds.length,
    total_systems: metas.length + uncrawledSystemIds.length,
    dead_systems_excluded: deadSystemIds.size,
    tiles_written: tilesWritten,
  };
}

// ── System-meta computation ─────────────────────────────────────────

/**
 * Read tile-cache keys and shared station keys, compute SystemMeta
 * for each system, and write a consolidated all-system-meta blob.
 *
 * This runs 4x/day as part of the planner — no per-crawl meta writes needed.
 *
 * Optimization: if existingMeta is provided (from a previous all-system-meta
 * blob), reuse it and only scan uncrawled tiles for new entries. This avoids
 * reading ALL tile-cache blobs which can exceed CPU time limits at scale.
 */
async function computeAndWriteAllSystemMeta(
  kv: KVNamespace,
  allBoxIds: string[],
  sharedSystemIds: Set<string>,
  existingMeta: Record<string, SystemMeta> | null,
): Promise<void> {
  const BATCH = 50;
  const allMeta: Record<string, SystemMeta> = existingMeta
    ? { ...existingMeta }
    : {};
  const seen = new Set<string>(Object.keys(allMeta));

  // If we already have meta, only scan uncrawled tiles for new entries.
  // Otherwise scan all tiles (cold-start / migration path).
  const tilesToScan = existingMeta
    ? allBoxIds.filter((id) => id.startsWith("uncrawled-") || id.startsWith("init-"))
    : allBoxIds;

  // Read tile-cache keys in batches and extract SystemStationData for each system
  for (let i = 0; i < tilesToScan.length; i += BATCH) {
    const batch = tilesToScan.slice(i, i + BATCH);
    const results = await Promise.all(
      batch.map((boxId) => kv.get(kvTileCacheKey(boxId))),
    );

    for (const raw of results) {
      if (!raw) continue;
      try {
        const cache = JSON.parse(raw) as TileCache;
        for (const [systemId, stationData] of Object.entries(cache)) {
          if (seen.has(systemId)) continue;
          seen.add(systemId);
          const meta = computeSystemMeta(stationData);
          if (meta) {
            allMeta[systemId] = meta;
          }
        }
      } catch {
        // Invalid tile-cache — skip
      }
    }
  }

  // Read shared systems from station:{id} keys
  const sharedIds = [...sharedSystemIds].filter((id) => !seen.has(id));
  for (let i = 0; i < sharedIds.length; i += BATCH) {
    const batch = sharedIds.slice(i, i + BATCH);
    const results = await Promise.all(
      batch.map((id) => kv.get(kvStationKey(id))),
    );

    for (let j = 0; j < batch.length; j++) {
      const raw = results[j];
      const systemId = batch[j]!;
      if (!raw) continue;
      try {
        const stationData = JSON.parse(raw) as SystemStationData;
        const meta = computeSystemMeta(stationData);
        if (meta) {
          allMeta[systemId] = meta;
        }
      } catch {
        // Invalid — skip
      }
    }
  }

  // Write consolidated blob
  if (Object.keys(allMeta).length > 0) {
    await kv.put("all-system-meta", JSON.stringify(allMeta));
  }
}
