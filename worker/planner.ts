/**
 * Daily planner for tile-based crawl architecture.
 *
 * Reads the systems catalog + station data from KV, runs box assignment,
 * and writes out:
 *   - tile-meta:{boxId} for each tile (self-contained crawl manifest)
 *   - tile-cohorts (modulo scheduling map)
 *   - tile:box-index (spatial routing index for queries)
 *
 * Triggered by the daily cron (0 3 * * *) after catalog refresh,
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
  type TileMeta,
  type TileCohortMap,
  KV_TILE_COHORTS,
  KV_TILE_META_PREFIX,
  KV_BOX_INDEX,
  KV_SYSTEMS_CATALOG,
} from "../src/lib/tile-scheduling.js";
import type { SystemsCatalog, GbfsSystem } from "../src/types/gbfs.js";

// ── Types ────────────────────────────────────────────────────────────

export interface PlannerEnv {
  GBFS_KV: KVNamespace;
}

export interface PlannerResult {
  total_boxes: number;
  total_systems: number;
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
    return { total_boxes: 0, total_systems: 0, tiles_written: 0 };
  }
  const catalog = JSON.parse(catalogRaw) as SystemsCatalog;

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
    // List station keys to know which systems have data, avoiding
    // blind reads of all 1,200+ systems (which would exceed the
    // 1,000 subrequest limit). Paginate to get all keys.
    const crawledIds = new Set<string>();
    let cursor: string | undefined;
    do {
      const stationList = await kv.list({ prefix: "station:", cursor });
      for (const key of stationList.keys) {
        crawledIds.add(key.name.replace("station:", ""));
      }
      cursor = stationList.list_complete ? undefined : stationList.cursor;
    } while (cursor);

    // Read only crawled systems' station data
    const crawledSystemIds = systemIds.filter((id) => crawledIds.has(id));
    uncrawledSystemIds = systemIds.filter((id) => !crawledIds.has(id));

    for (let i = 0; i < crawledSystemIds.length; i += BATCH_SIZE) {
      const batch = crawledSystemIds.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(
        batch.map((id) => kv.get(kvStationKey(id))),
      );

      for (let j = 0; j < batch.length; j++) {
        const raw = results[j];
        const systemId = batch[j]!;

        if (raw) {
          const stationData = JSON.parse(raw) as SystemStationData;
          const meta = computeSystemMeta(stationData);
          if (meta) {
            metas.push(meta);
            continue;
          }
        }

        // Station key existed but data was empty/invalid - treat as uncrawled
        uncrawledSystemIds.push(systemId);
      }
    }
  } else {
    // Cold start: all systems are uncrawled
    uncrawledSystemIds = systemIds;
  }

  if (metas.length === 0 && uncrawledSystemIds.length === 0) {
    return { total_boxes: 0, total_systems: 0, tiles_written: 0 };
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
      tiles_written: tilesWritten,
    };
  }

  // Normal (non-cold-start) path: geographic box assignment for crawled systems
  const boxes = metas.length > 0 ? assignBoxesFromMeta(metas) : [];
  const allBoxIds: string[] = boxes.map((b) => b.boxId);

  // Step 4a: Write tile-meta for geographic boxes (crawled systems)
  for (let i = 0; i < boxes.length; i += BATCH_SIZE) {
    const batch = boxes.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map((box) => {
        const tileMeta: TileMeta = {
          boxId: box.boxId,
          bbox: box.bbox,
          center: box.center,
          systems: box.system_ids
            .map((id) => {
              const sys = systemMap.get(id);
              return sys ? systemToTileInfo(sys) : null;
            })
            .filter((s): s is NonNullable<typeof s> => s !== null),
        };
        tilesWritten++;
        return kv.put(kvTileMetaKey(box.boxId), JSON.stringify(tileMeta));
      }),
    );
  }

  // Step 4b: Chunk uncrawled systems into small tiles (avoid mega-tile at 0,0)
  const SYSTEMS_PER_UNCRAWLED_TILE = 25;
  if (uncrawledSystemIds.length > 0) {
    const uncrawledChunks: string[][] = [];
    for (let i = 0; i < uncrawledSystemIds.length; i += SYSTEMS_PER_UNCRAWLED_TILE) {
      uncrawledChunks.push(uncrawledSystemIds.slice(i, i + SYSTEMS_PER_UNCRAWLED_TILE));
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

  return {
    total_boxes: allBoxIds.length,
    total_systems: metas.length + uncrawledSystemIds.length,
    tiles_written: tilesWritten,
  };
}
