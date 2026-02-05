/**
 * Geo-query: two-tier KDBush nearest-neighbor search.
 *
 * Tier 1: Routes the query to the right box by scanning all box
 *         metadata for bbox containment, picking the containing box
 *         with the closest center.  Falls back to the nearest box
 *         center if the point is outside all bboxes.
 *
 * Tier 2: The selected box's KDBush (~5000 points) runs the actual kNN
 *         via `around(tileIndex, lon, lat, k)`.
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
 * Find the k nearest bike stations/vehicles to a given location.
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

  const boxKey = resolveBoxKey(lat, lon, boxIndex);
  if (!boxKey) return [];

  const buffer = await loadTile(boxKey);
  if (!buffer) return [];

  try {
    const { index, metadata } = parseTile(buffer);
    const { systems, types, points } = metadata;

    // Build inverse map: original insertion ID → spatial position in coords[].
    // KDBush.finish() reorders points spatially; ids[spatialPos] = originalId.
    // around() returns original insertion IDs, but coords[] is in spatial order.
    const idToPos = new Uint32Array(index.ids.length);
    for (let p = 0; p < index.ids.length; p++) {
      idToPos[index.ids[p]] = p;
    }

    // geokdbush.around returns original insertion IDs sorted by distance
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
        tile_key: boxKey,
      });
    }

    return results;
  } catch {
    return [];
  }
}
