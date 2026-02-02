/**
 * Geo-query: nearest-neighbor search across geohash tiles.
 *
 * Given a lat/lon, resolves which tiles to load using the manifest,
 * loads them via a callback (abstracts disk vs KV I/O), runs kdbush
 * kNN queries, and merges results across tiles sorted by distance.
 */

import { around, distance } from "geokdbush";
import { encodeGeohash, geohashNeighbors } from "./geohash.js";
import { parseTile } from "./geo-tile.js";
import { findCityZone, distanceToBboxEdge } from "./city-zones.js";
import type {
  TileManifest,
  StationPoint,
  NearestResult,
} from "../types/gbfs.js";

/**
 * Find the k nearest bike stations/vehicles to a given location.
 *
 * @param lat Query latitude
 * @param lon Query longitude
 * @param k Number of results to return
 * @param manifest Tile manifest (maps tile keys to metadata)
 * @param loadTile Callback to load a tile's binary data by key.
 *   Returns null if the tile doesn't exist or can't be loaded.
 *   CLI: reads from disk. Worker: reads from KV.
 * @returns Array of NearestResult sorted by distance (ascending)
 */
export async function queryNearest(
  lat: number,
  lon: number,
  k: number,
  manifest: TileManifest,
  loadTile: (key: string) => Promise<ArrayBuffer | null>,
): Promise<NearestResult[]> {
  if (k <= 0) return [];

  // Step 1: Check city zones first (v2 manifests)
  const cityKey = findCityZone(lat, lon, manifest);
  let tileKeys: string[];

  if (cityKey) {
    tileKeys = [cityKey];
    // Boundary expansion: if near the edge of the city bbox, also load
    // the underlying geohash tile(s) for points just outside the city
    const cityEntry = manifest.cities?.[cityKey];
    if (cityEntry) {
      const edgeDist = distanceToBboxEdge(lat, lon, cityEntry.bbox);
      if (edgeDist < 2) {
        // Within 2km of city bbox edge — also load geohash neighbors
        const geohashKeys = resolveGeohashTileKeys(lat, lon, manifest);
        for (const gk of geohashKeys) {
          tileKeys.push(gk);
        }
      }
    }
  } else {
    // Step 1b: Fall back to geohash tile routing
    tileKeys = resolveGeohashTileKeys(lat, lon, manifest);
  }

  if (tileKeys.length === 0) return [];

  // Step 2: Load tiles in parallel
  const tileEntries = await Promise.all(
    tileKeys.map(async (key) => {
      const buffer = await loadTile(key);
      return { key, buffer };
    }),
  );

  // Step 3: Query each tile and collect candidates
  const candidates: NearestResult[] = [];

  for (const { key, buffer } of tileEntries) {
    if (!buffer) continue;

    try {
      const { index, metadata } = parseTile(buffer);

      // geokdbush.around returns indices sorted by distance
      // Request more than k per tile since we merge across tiles
      const indices = around(index, lon, lat, k);

      for (const idx of indices) {
        const meta = metadata[idx];
        if (!meta) continue;

        // Compute haversine distance in km
        // geokdbush coords are stored as (lon, lat) = (x, y)
        const pointLon = index.coords[2 * idx]!;
        const pointLat = index.coords[2 * idx + 1]!;
        const dist = distance(lon, lat, pointLon, pointLat);

        candidates.push({
          point: {
            lat: pointLat,
            lon: pointLon,
            id: meta.id,
            system_id: meta.sys,
            name: meta.name,
            type: meta.type,
            capacity: meta.cap,
          },
          distance_km: dist,
          tile_key: key,
        });
      }
    } catch {
      // Skip malformed tiles
      continue;
    }
  }

  // Step 4: Sort by distance and take top k
  candidates.sort((a, b) => a.distance_km - b.distance_km);
  return candidates.slice(0, k);
}

/**
 * Determine which geohash tile keys to load for a query at (lat, lon).
 *
 * Strategy:
 * 1. Compute the query point's geohash-4 cell
 * 2. If the cell has children (v2) or split (v1) → drill to geohash-5
 * 3. If the cell exists as-is → use it + its geohash-4 neighbors
 * 4. Skip any gh4 cells absorbed by city zones
 * 5. Filter to only keys that exist in the manifest
 */
function resolveGeohashTileKeys(
  lat: number,
  lon: number,
  manifest: TileManifest,
): string[] {
  const gh4 = encodeGeohash(lat, lon, 4);
  const gh4Entry = manifest.tiles[gh4];

  // Build a set of gh4 cells absorbed by city zones (skip these)
  const cityAbsorbedGh4s = new Set<string>();
  if (manifest.cities) {
    for (const city of Object.values(manifest.cities)) {
      for (const cell of city.gh4Cells) {
        cityAbsorbedGh4s.add(cell);
      }
    }
  }

  const keys = new Set<string>();

  // Check if this gh4 cell was split (v2: children array; v1: split marker)
  const isSplit = gh4Entry?.children || gh4Entry?.split;

  if (isSplit) {
    // This gh4 cell was split to gh5 — use the more precise key
    const gh5 = encodeGeohash(lat, lon, 5);
    keys.add(gh5);
    // Add gh5-level neighbors
    for (const neighbor of geohashNeighbors(gh5)) {
      keys.add(neighbor);
    }
  } else if (!cityAbsorbedGh4s.has(gh4)) {
    // Use gh4 directly (unless it was absorbed by a city zone)
    keys.add(gh4);
    // Add gh4-level neighbors
    for (const neighbor of geohashNeighbors(gh4)) {
      // Skip city-absorbed neighbors
      if (cityAbsorbedGh4s.has(neighbor)) continue;

      const neighborEntry = manifest.tiles[neighbor];

      // v2: use children array directly (O(1) instead of O(n) scan)
      if (neighborEntry?.children) {
        for (const child of neighborEntry.children) {
          keys.add(child);
        }
      } else if (neighborEntry?.split) {
        // v1 fallback: scan for gh5 children (legacy O(n) behavior)
        for (const tileKey of Object.keys(manifest.tiles)) {
          if (tileKey.startsWith(neighbor) && tileKey.length === 5) {
            keys.add(tileKey);
          }
        }
      } else {
        keys.add(neighbor);
      }
    }
  }

  // Filter to only keys that exist in the manifest with actual data (count > 0)
  return [...keys].filter((key) => {
    const entry = manifest.tiles[key];
    return entry && entry.count !== undefined && entry.count > 0;
  });
}
