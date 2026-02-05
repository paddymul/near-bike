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
  // We read in batches to stay within the 1,000 subrequest limit.
  // With ~1,200 systems, we need at most 2 pages of reads.
  const systemIds = catalog.systems.map((s) => s.system_id);
  const BATCH_SIZE = 50;

  for (let i = 0; i < systemIds.length; i += BATCH_SIZE) {
    const batch = systemIds.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      batch.map((id) => kv.get(kvStationKey(id))),
    );

    for (let j = 0; j < batch.length; j++) {
      const raw = results[j];
      const systemId = batch[j]!;
      const sys = systemMap.get(systemId)!;

      if (raw) {
        // Have station data — compute real metadata
        const stationData = JSON.parse(raw) as SystemStationData;
        const meta = computeSystemMeta(stationData);
        if (meta) {
          metas.push(meta);
          continue;
        }
      }

      // No station data or empty — create synthetic metadata from catalog.
      // Uses a single point at (0,0) weighted by 1 so it participates in
      // box assignment but doesn't dominate geography. The daily planner
      // will refine once real station data is available.
      metas.push({
        system_id: systemId,
        point_count: 1,
        station_count: 0,
        bike_count: 0,
        bbox: { minLat: 0, maxLat: 0, minLon: 0, maxLon: 0 },
        centroid: { lat: 0, lon: 0 },
      });
    }
  }

  if (metas.length === 0) {
    return { total_boxes: 0, total_systems: 0, tiles_written: 0 };
  }

  // Step 3: Run box assignment
  const boxes = assignBoxesFromMeta(metas);

  // Step 4: Write tile-meta:{boxId} for each tile
  // Build lookup: system_id → GbfsSystem for creating TileSystemInfo
  let tilesWritten = 0;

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

  // Step 5: Write cohort map
  const boxIds = boxes.map((b) => b.boxId);
  const cohorts = assignCohorts(boxIds);
  await kv.put(KV_TILE_COHORTS, JSON.stringify(cohorts));

  // Step 6: Write box-index (spatial routing tile for queries)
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
    total_boxes: boxes.length,
    total_systems: metas.length,
    tiles_written: tilesWritten,
  };
}
