/**
 * Geo-query: two-tier KDBush nearest-neighbor search with multi-tile support.
 *
 * Tier 1: Routes the query to the best box by scanning all box
 *         metadata for bbox containment, picking the containing box
 *         with the closest center.  Falls back to the nearest box
 *         center if the point is outside all bboxes.
 *
 * Tier 2: Queries the primary tile's KDBush for kNN, then checks if any
 *         nearby tiles could contain closer results (by comparing the
 *         k-th result distance against each tile's bbox distance).
 *         Queries additional tiles as needed and merges results.
 *
 * Both tiers use the same binary tile format and geokdbush library.
 */

import KDBush from "kdbush";
import { around, distance } from "geokdbush";
import { parseTile } from "./geo-tile.js";
import { haversineKm } from "./box-assign.js";
import type {
  BoxIndexMeta,
  BBox,
  NearestResult,
} from "../types/gbfs.js";

/** Parsed box-index: a KDBush of box centers + metadata per entry. */
export interface BoxIndex {
  index: KDBush;
  metadata: BoxIndexMeta[];
}

/**
 * Check if a point falls inside a bounding box.
 */
function pointInBbox(lat: number, lon: number, bbox: BBox): boolean {
  return (
    lat >= bbox.minLat &&
    lat <= bbox.maxLat &&
    lon >= bbox.minLon &&
    lon <= bbox.maxLon
  );
}

// Maximum bbox span (degrees) for a box to be considered "sensible" for containment routing.
// Boxes with spans larger than this are likely corrupted by outlier points and should be
// treated as if they don't contain the query. This triggers nearest-centroid fallback.
const MAX_SENSIBLE_BBOX_SPAN = 40;

/**
 * Check if a bbox is "sensible" (not corrupted by outlier points).
 * Bboxes larger than MAX_SENSIBLE_BBOX_SPAN degrees in either dimension
 * are considered outlier-inflated and should not be used for containment routing.
 */
function isSensibleBbox(bbox: BBox): boolean {
  const latSpan = bbox.maxLat - bbox.minLat;
  const lonSpan = bbox.maxLon - bbox.minLon;
  return latSpan <= MAX_SENSIBLE_BBOX_SPAN && lonSpan <= MAX_SENSIBLE_BBOX_SPAN;
}

/**
 * Compute the minimum haversine distance from a point to a bounding box.
 * Returns 0 if the point is inside the bbox.
 */
export function bboxMinDistanceKm(
  lat: number,
  lon: number,
  bbox: BBox,
): number {
  const closestLat = Math.max(bbox.minLat, Math.min(bbox.maxLat, lat));
  const closestLon = Math.max(bbox.minLon, Math.min(bbox.maxLon, lon));
  if (closestLat === lat && closestLon === lon) return 0;
  return haversineKm(lat, lon, closestLat, closestLon);
}

/**
 * Resolve which box key to load for a query at (lat, lon).
 *
 * Algorithm:
 * 1. Find all boxes whose SENSIBLE bbox contains the query point.
 *    (Bboxes >40° span are treated as outlier-inflated and ignored for containment.)
 * 2. Pick the containing box with the closest TRUE CENTROID to the query.
 * 3. If no sensible box contains the query, fall back to nearest centroid overall.
 *
 * This handles the outlier problem where one bad point (e.g., Montreal station
 * in a Swiss bike-share) inflates the bbox to span continents. Without this fix,
 * queries anywhere in the inflated bbox would route to the wrong tile.
 */
function resolveBoxKey(
  lat: number,
  lon: number,
  boxIndex: BoxIndex,
): string | null {
  if (boxIndex.metadata.length === 0) return null;

  // Build inverse map: original insertion ID → spatial position in coords[].
  // KDBush.finish() reorders points spatially; ids[spatialPos] = originalId.
  const idToPos = new Uint32Array(boxIndex.index.ids.length);
  for (let p = 0; p < boxIndex.index.ids.length; p++) {
    idToPos[boxIndex.index.ids[p]] = p;
  }

  // Linear scan: check every box's bbox for containment.
  // Only consider "sensible" bboxes (<=40° span) to avoid outlier-inflated boxes.
  // Tiebreak by distance to the TRUE CENTROID (from KDBush coords).
  let bestKey: string | null = null;
  let bestDist = Infinity;

  for (let i = 0; i < boxIndex.metadata.length; i++) {
    const meta = boxIndex.metadata[i]!;
    // Skip outlier-inflated boxes — they shouldn't win containment routing
    if (!isSensibleBbox(meta.bbox)) continue;

    if (pointInBbox(lat, lon, meta.bbox)) {
      // Look up the true centroid from KDBush coords.
      // The center was stored at index i during buildBoxIndex().
      const pos = idToPos[i]!;
      const centerLon = boxIndex.index.coords[2 * pos]!;
      const centerLat = boxIndex.index.coords[2 * pos + 1]!;
      const dist = haversineKm(lat, lon, centerLat, centerLon);
      if (dist < bestDist) {
        bestDist = dist;
        bestKey = meta.box;
      }
    }
  }

  // Fallback: query is outside all sensible bboxes — use nearest center
  // This also handles the case where the query is inside giant outlier boxes
  // but not inside any sensible boxes.
  if (!bestKey) {
    const nearest = around(boxIndex.index, lon, lat, 1);
    if (nearest.length > 0) {
      bestKey = boxIndex.metadata[nearest[0]!]!.box;
    }
  }

  return bestKey;
}

/**
 * Query a single tile for the k nearest results.
 * Extracted so it can be called per-tile in the multi-tile flow.
 */
async function queryOneTile(
  tileKey: string,
  lat: number,
  lon: number,
  k: number,
  loadTile: (key: string) => Promise<ArrayBuffer | null>,
): Promise<NearestResult[]> {
  const buffer = await loadTile(tileKey);
  if (!buffer) return [];

  try {
    const { index, metadata } = parseTile(buffer);
    const { systems, types, points } = metadata;

    // Build inverse map: original insertion ID → spatial position in coords[].
    const idToPos = new Uint32Array(index.ids.length);
    for (let p = 0; p < index.ids.length; p++) {
      idToPos[index.ids[p]] = p;
    }

    const indices = around(index, lon, lat, k);

    const results: NearestResult[] = [];
    for (const idx of indices) {
      const meta = points[idx];
      if (!meta) continue;

      const pos = idToPos[idx]!;
      const pointLon = index.coords[2 * pos]!;
      const pointLat = index.coords[2 * pos + 1]!;
      const dist = distance(lon, lat, pointLon, pointLat);

      results.push({
        lat: pointLat,
        lon: pointLon,
        id: meta.i,
        system_id: systems[meta.s]!,
        name: meta.name,
        type: types[meta.t]!,
        capacity: meta.cap,
        bikes: meta.bk,
        distance_km: dist,
        tile_key: tileKey,
      });
    }

    return results;
  } catch {
    return [];
  }
}

/**
 * Merge two sorted-by-distance result arrays, keeping the top k.
 */
function mergeResults(
  a: NearestResult[],
  b: NearestResult[],
  k: number,
): NearestResult[] {
  const combined = [...a, ...b];
  combined.sort((x, y) => x.distance_km - y.distance_km);
  return combined.slice(0, k);
}

/**
 * Find the k nearest bike stations/vehicles to a given location.
 *
 * Uses multi-tile search: queries the primary tile first, then checks
 * if any nearby tiles could contain closer results. This handles the
 * case where the nearest station is in an adjacent tile.
 *
 * @param lat Query latitude
 * @param lon Query longitude
 * @param k Number of results to return
 * @param boxIndex Parsed box-index (KDBush of box centers + metadata)
 * @param loadTile Callback to load a box tile's binary data by key.
 *   Returns null if the tile doesn't exist or can't be loaded.
 *   CLI: reads from disk. Worker: reads from KV.
 * @returns Array of NearestResult sorted by distance (ascending)
 */
export async function queryNearest(
  lat: number,
  lon: number,
  k: number,
  boxIndex: BoxIndex,
  loadTile: (key: string) => Promise<ArrayBuffer | null>,
): Promise<NearestResult[]> {
  if (k <= 0) return [];

  // Step 1: Find the primary box
  const primaryKey = resolveBoxKey(lat, lon, boxIndex);
  if (!primaryKey) return [];

  // Step 2: Query the primary tile
  let results = await queryOneTile(primaryKey, lat, lon, k, loadTile);

  // Step 3: Determine search radius — the k-th result distance
  // If we got fewer than k results, any other tile could have closer results
  let searchRadius = results.length >= k
    ? results[results.length - 1]!.distance_km
    : Infinity;

  // Step 4: Check all other boxes that could contain closer results.
  // For sensible boxes (bbox ≤40° span): use bbox distance (tight lower bound).
  // For insensible boxes (outlier-inflated bbox): use centroid distance instead,
  // since their bbox is meaningless but they still contain real stations.
  // Without this, insensible tiles become completely invisible to queries.
  const queried = new Set<string>([primaryKey]);

  // Build inverse map once for centroid lookups on insensible boxes
  const idToPos = new Uint32Array(boxIndex.index.ids.length);
  for (let p = 0; p < boxIndex.index.ids.length; p++) {
    idToPos[boxIndex.index.ids[p]] = p;
  }

  for (let i = 0; i < boxIndex.metadata.length; i++) {
    const meta = boxIndex.metadata[i]!;
    if (queried.has(meta.box)) continue;

    let minDist: number;
    if (isSensibleBbox(meta.bbox)) {
      // Tight lower bound: distance from query to nearest bbox edge
      minDist = bboxMinDistanceKm(lat, lon, meta.bbox);
    } else {
      // Insensible bbox — use centroid distance as a rough lower bound.
      // This is less tight but avoids treating a globe-spanning bbox as "0 km away".
      const pos = idToPos[i]!;
      const centerLon = boxIndex.index.coords[2 * pos]!;
      const centerLat = boxIndex.index.coords[2 * pos + 1]!;
      minDist = haversineKm(lat, lon, centerLat, centerLon);
    }

    if (minDist < searchRadius) {
      queried.add(meta.box);
      const additional = await queryOneTile(meta.box, lat, lon, k, loadTile);
      if (additional.length > 0) {
        results = mergeResults(results, additional, k);
        // Tighten the search radius after merging
        if (results.length >= k) {
          searchRadius = results[results.length - 1]!.distance_km;
        }
      }
    }
  }

  return results;
}
