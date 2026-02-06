/**
 * Tile-based scheduling types and cohort assignment.
 *
 * The tile is the only unit of work. Each tile has a self-contained
 * crawl manifest (TileMeta) with pre-baked system URLs — no catalog
 * lookup needed at crawl time.
 *
 * Modulo scheduling: tiles are divided into cohorts. The cron runs
 * every minute and enqueues cohort = minute % NUM_COHORTS. This is
 * purely deterministic — zero KV reads per cron tick (cohort map
 * is cached in module scope after first cold-start read).
 */

import type { BBox, GbfsSystem } from "../types/gbfs.js";

// ── Types ────────────────────────────────────────────────────────────

/** System info baked into each tile's crawl manifest. */
export interface TileSystemInfo {
  system_id: string;
  auto_discovery_url: string;
  name: string;
  location: string;
  country_code: string;
  /** Consecutive complete-failure count. Omitted (or 0) when healthy. */
  fails?: number;
  /** System appears in multiple tiles (split system). Uses station:{id} cache instead of tile-cache. */
  shared?: boolean;
}

/** Self-contained crawl manifest for one tile, stored at tile-meta:{boxId}. */
export interface TileMeta {
  boxId: string;
  bbox: BBox;
  center: { lat: number; lon: number };
  systems: TileSystemInfo[];
}

/**
 * Cohort map: cohort number → list of boxIds.
 * Stored at `tile-cohorts` KV key, read once on cold start.
 */
export type TileCohortMap = Record<number, string[]>;

/** Queue message: crawl one tile. */
export interface TileCrawlMessage {
  boxId: string;
}

// ── KV key conventions ───────────────────────────────────────────────

export const KV_TILE_META_PREFIX = "tile-meta:";
export const KV_TILE_COHORTS = "tile-cohorts";
export const KV_TILE_PREFIX = "tile:";
export const KV_BOX_INDEX = "tile:box-index";
export const KV_SYSTEMS_CATALOG = "systems:catalog";

export function kvTileMetaKey(boxId: string): string {
  return `${KV_TILE_META_PREFIX}${boxId}`;
}

export function kvStationKey(systemId: string): string {
  return `station:${systemId}`;
}

export function kvSystemMetaKey(systemId: string): string {
  return `system-meta:${systemId}`;
}

export function kvTileKey(boxId: string): string {
  return `${KV_TILE_PREFIX}${boxId}`;
}

export const KV_TILE_CACHE_PREFIX = "tile-cache:";

export function kvTileCacheKey(boxId: string): string {
  return `${KV_TILE_CACHE_PREFIX}${boxId}`;
}

// ── Cohort assignment ────────────────────────────────────────────────

/** Default number of cohorts (tiles cycle every 15 minutes). */
export const DEFAULT_NUM_COHORTS = 15;

/**
 * Assign tiles to cohorts using round-robin.
 *
 * Distributes tiles evenly across cohorts so each minute's batch
 * is roughly the same size (~30 tiles for 149 tiles / 5 cohorts).
 */
export function assignCohorts(
  boxIds: string[],
  numCohorts = DEFAULT_NUM_COHORTS,
): TileCohortMap {
  const map: TileCohortMap = {};
  for (let c = 0; c < numCohorts; c++) {
    map[c] = [];
  }
  for (let i = 0; i < boxIds.length; i++) {
    const cohort = i % numCohorts;
    map[cohort]!.push(boxIds[i]!);
  }
  return map;
}

/**
 * Get the cohort to enqueue for the current minute.
 */
export function getCohortForMinute(
  minute: number,
  numCohorts = DEFAULT_NUM_COHORTS,
): number {
  return ((minute % numCohorts) + numCohorts) % numCohorts;
}

// ── Catalog → TileSystemInfo ─────────────────────────────────────────

/** Extract the fields needed for a crawl manifest from a catalog system. */
export function systemToTileInfo(system: GbfsSystem): TileSystemInfo {
  return {
    system_id: system.system_id,
    auto_discovery_url: system.auto_discovery_url,
    name: system.name,
    location: system.location,
    country_code: system.country_code,
  };
}
