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

/**
 * Resolve which box key to load for a query at (lat, lon).
 *
 * Scans all box metadata for bbox containment and picks the containing
 * box whose center is closest to the query point.  With ~150 boxes this
 * is a trivial linear scan (~150 bbox checks + a few haversine calls).
 *
 * Falls back to the overall nearest center (via the KDBush index) if
 * the query point is outside every box's bbox.
 */
function resolveBoxKey(
  lat: number,
  lon: number,
  boxIndex: BoxIndex,
): string | null {
  if (boxIndex.metadata.length === 0) return null;

  // Linear scan: check every box's bbox for containment
  let bestKey: string | null = null;
  let bestDist = Infinity;

  for (let i = 0; i < boxIndex.metadata.length; i++) {
    const meta = boxIndex.metadata[i]!;
    if (pointInBbox(lat, lon, meta.bbox)) {
      const centerLon = boxIndex.index.coords[2 * i]!;
      const centerLat = boxIndex.index.coords[2 * i + 1]!;
      const dist = haversineKm(lat, lon, centerLat, centerLon);
      if (dist < bestDist) {
        bestDist = dist;
        bestKey = meta.box;
      }
    }
  }

  // Fallback: query is outside all bboxes — use nearest center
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

    // geokdbush.around returns indices sorted by distance
    const indices = around(index, lon, lat, k);

    const results: NearestResult[] = [];
    for (const idx of indices) {
      const meta = points[idx];
      if (!meta) continue;

      const pointLon = index.coords[2 * idx]!;
      const pointLat = index.coords[2 * idx + 1]!;
      const dist = distance(lon, lat, pointLon, pointLat);

      results.push({
        lat: pointLat,
        lon: pointLon,
        id: meta.i,
        system_id: systems[meta.s]!,
        name: meta.name,
        type: types[meta.t]!,
        capacity: meta.cap,
        distance_km: dist,
        tile_key: boxKey,
      });
    }

    return results;
  } catch {
    return [];
  }
}
