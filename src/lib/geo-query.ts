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

  // Step 1: Determine which tiles to load
  const tileKeys = resolveTileKeys(lat, lon, manifest);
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
 * Determine which tile keys to load for a query at (lat, lon).
 *
 * Strategy:
 * 1. Compute the query point's geohash-4 cell
 * 2. If the cell is split → compute geohash-5, use that + its neighbors
 * 3. If the cell exists as-is → use it + its geohash-4 neighbors
 * 4. Filter to only keys that exist in the manifest
 */
function resolveTileKeys(
  lat: number,
  lon: number,
  manifest: TileManifest,
): string[] {
  const gh4 = encodeGeohash(lat, lon, 4);
  const gh4Entry = manifest.tiles[gh4];

  const keys = new Set<string>();

  if (gh4Entry?.split) {
    // This gh4 cell was split to gh5 — use the more precise key
    const gh5 = encodeGeohash(lat, lon, 5);
    keys.add(gh5);
    // Add gh5-level neighbors
    for (const neighbor of geohashNeighbors(gh5)) {
      keys.add(neighbor);
    }
  } else {
    // Use gh4 directly
    keys.add(gh4);
    // Add gh4-level neighbors
    for (const neighbor of geohashNeighbors(gh4)) {
      // A neighbor might itself be split — if so, we need its gh5 children
      const neighborEntry = manifest.tiles[neighbor];
      if (neighborEntry?.split) {
        // For a split neighbor, we'd ideally load only the closest sub-tile.
        // As a simplification, load all gh5 children of this neighbor that exist.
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
