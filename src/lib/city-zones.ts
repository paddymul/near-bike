/**
 * City zone detection and lookup for the hybrid tiling strategy.
 *
 * Dense cities (Paris, Milan, Zurich, etc.) get a single kdbush tile each
 * instead of being split across many geohash-5 sub-tiles. This module handles:
 *
 * - Build time: auto-detecting which gh4 cells should form city zones
 * - Query time: checking if a lat/lon falls inside a city bounding box
 */

import { geohashNeighbors } from "./geohash.js";
import type {
  BBox,
  CityManifestEntry,
  StationPoint,
  TileManifest,
} from "../types/gbfs.js";

/** Seed definition for a known city zone. */
export interface CityZoneSeed {
  key: string;   // e.g., "city:paris"
  label: string; // e.g., "Paris"
  gh4Cells: string[]; // which gh4 cells to absorb, e.g., ["u09t", "u09w"]
}

/** Detected city zone with computed bounding box and points. */
export interface DetectedCityZone {
  key: string;
  label: string;
  gh4Cells: string[];
  bbox: BBox;
  count: number;
}

/**
 * Well-known dense cities and their gh4 cells.
 * Derived from analysis of 598K points across 980 GBFS systems.
 * Any oversized gh4 cell not listed here will be auto-detected.
 */
export const CITY_ZONE_SEEDS: CityZoneSeed[] = [
  { key: "city:paris", label: "Paris", gh4Cells: ["u09t", "u09w"] },
  { key: "city:milan", label: "Milan", gh4Cells: ["u0nd"] },
  { key: "city:zurich", label: "Zurich", gh4Cells: ["u0qj"] },
  { key: "city:copenhagen", label: "Copenhagen", gh4Cells: ["u3bu"] },
  { key: "city:brussels", label: "Brussels", gh4Cells: ["u151"] },
  { key: "city:berlin", label: "Berlin", gh4Cells: ["u33d"] },
  { key: "city:tel-aviv", label: "Tel Aviv", gh4Cells: ["sv8w"] },
  { key: "city:bordeaux", label: "Bordeaux", gh4Cells: ["ezzx"] },
  { key: "city:seattle", label: "Seattle", gh4Cells: ["c23n"] },
  { key: "city:rome", label: "Rome", gh4Cells: ["sr2y"] },
  { key: "city:denver", label: "Denver", gh4Cells: ["9xj6"] },
  { key: "city:marseille", label: "Marseille", gh4Cells: ["spey"] },
  { key: "city:barcelona", label: "Barcelona", gh4Cells: ["sp3e"] },
  { key: "city:los-angeles", label: "Los Angeles", gh4Cells: ["9q5c"] },
  { key: "city:frankfurt", label: "Frankfurt", gh4Cells: ["u0yj"] },
  { key: "city:hamburg", label: "Hamburg", gh4Cells: ["u1x0"] },
  { key: "city:lyon", label: "Lyon", gh4Cells: ["u05k"] },
  { key: "city:cologne", label: "Cologne", gh4Cells: ["u1j0"] },
  { key: "city:dc", label: "Washington DC", gh4Cells: ["dqcj"] },
  { key: "city:lisbon", label: "Lisbon", gh4Cells: ["eyck"] },
  { key: "city:munich", label: "Munich", gh4Cells: ["u281"] },
  { key: "city:turin", label: "Turin", gh4Cells: ["u0j2"] },
];

/**
 * Compute a padded bounding box from a set of points.
 *
 * @param points Array of points (must have lat/lon)
 * @param padding Degrees of padding to add on each side (default 0.01 ~ 1km)
 * @returns Padded BBox
 */
export function computeCityBbox(
  points: ReadonlyArray<{ lat: number; lon: number }>,
  padding = 0.01,
): BBox {
  if (points.length === 0) {
    return { minLat: 0, maxLat: 0, minLon: 0, maxLon: 0 };
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }

  return {
    minLat: Math.max(-90, minLat - padding),
    maxLat: Math.min(90, maxLat + padding),
    minLon: Math.max(-180, minLon - padding),
    maxLon: Math.min(180, maxLon + padding),
  };
}

/**
 * Detect city zones from gh4 bucket data.
 *
 * 1. Checks all known city seeds against the buckets
 * 2. Auto-detects any remaining oversized gh4 cells as anonymous city zones
 * 3. Merges adjacent oversized gh4 cells that are geohash neighbors
 *
 * @param gh4Buckets Map of gh4 key → points in that cell
 * @param threshold Minimum point count to qualify as a city zone (default 2000)
 * @returns Array of detected city zones with bounding boxes
 */
export function detectCityZones(
  gh4Buckets: Map<string, StationPoint[]>,
  threshold = 2000,
): DetectedCityZone[] {
  const zones: DetectedCityZone[] = [];
  const claimedGh4s = new Set<string>();

  // Phase 1: Match known city seeds
  for (const seed of CITY_ZONE_SEEDS) {
    const allPoints: StationPoint[] = [];
    const matchedCells: string[] = [];

    for (const gh4 of seed.gh4Cells) {
      const points = gh4Buckets.get(gh4);
      if (points && points.length > 0) {
        allPoints.push(...points);
        matchedCells.push(gh4);
        claimedGh4s.add(gh4);
      }
    }

    // Also check if any neighbor of the seed cells is oversized and should merge
    for (const gh4 of seed.gh4Cells) {
      for (const neighbor of geohashNeighbors(gh4)) {
        if (claimedGh4s.has(neighbor)) continue;
        const points = gh4Buckets.get(neighbor);
        if (points && points.length > threshold) {
          allPoints.push(...points);
          matchedCells.push(neighbor);
          claimedGh4s.add(neighbor);
        }
      }
    }

    if (allPoints.length > 0) {
      zones.push({
        key: seed.key,
        label: seed.label,
        gh4Cells: matchedCells,
        bbox: computeCityBbox(allPoints),
        count: allPoints.length,
      });
    }
  }

  // Phase 2: Auto-detect remaining oversized gh4 cells
  for (const [gh4, points] of gh4Buckets) {
    if (claimedGh4s.has(gh4) || points.length <= threshold) continue;

    // Check if any neighbor is also oversized — merge them
    const mergedCells = [gh4];
    const mergedPoints = [...points];
    claimedGh4s.add(gh4);

    for (const neighbor of geohashNeighbors(gh4)) {
      if (claimedGh4s.has(neighbor)) continue;
      const neighborPoints = gh4Buckets.get(neighbor);
      if (neighborPoints && neighborPoints.length > threshold) {
        mergedCells.push(neighbor);
        mergedPoints.push(...neighborPoints);
        claimedGh4s.add(neighbor);
      }
    }

    zones.push({
      key: `city:auto:${mergedCells.join("+")}`,
      label: `Auto-detected (${mergedCells.join(", ")})`,
      gh4Cells: mergedCells,
      bbox: computeCityBbox(mergedPoints),
      count: mergedPoints.length,
    });
  }

  return zones;
}

/**
 * Check if a point falls inside a bounding box.
 */
export function pointInBbox(lat: number, lon: number, bbox: BBox): boolean {
  return (
    lat >= bbox.minLat &&
    lat <= bbox.maxLat &&
    lon >= bbox.minLon &&
    lon <= bbox.maxLon
  );
}

/**
 * Find which city zone (if any) contains the given lat/lon.
 *
 * @param lat Query latitude
 * @param lon Query longitude
 * @param manifest Tile manifest with cities section
 * @returns City key (e.g., "city:paris") or null if not in any city zone
 */
export function findCityZone(
  lat: number,
  lon: number,
  manifest: TileManifest,
): string | null {
  if (!manifest.cities) return null;

  for (const [key, entry] of Object.entries(manifest.cities)) {
    if (pointInBbox(lat, lon, entry.bbox)) {
      return key;
    }
  }

  return null;
}

/**
 * Approximate distance from a point to the nearest edge of a bounding box.
 * Returns 0 if the point is outside the box.
 *
 * Used to decide whether a city-zone query needs boundary expansion
 * (loading adjacent geohash tiles for points just outside the city bbox).
 *
 * @param lat Query latitude
 * @param lon Query longitude
 * @param bbox Bounding box
 * @returns Distance in km to nearest bbox edge (0 if outside)
 */
export function distanceToBboxEdge(
  lat: number,
  lon: number,
  bbox: BBox,
): number {
  if (!pointInBbox(lat, lon, bbox)) return 0;

  // Distance to each edge in degrees
  const dNorth = bbox.maxLat - lat;
  const dSouth = lat - bbox.minLat;
  const dEast = bbox.maxLon - lon;
  const dWest = lon - bbox.minLon;

  // Minimum distance in degrees
  const minDegrees = Math.min(dNorth, dSouth, dEast, dWest);

  // Rough km conversion: 1 degree latitude ~ 111km
  // Longitude varies with latitude: 1 degree ~ 111 * cos(lat) km
  // Use the smaller of the two for a conservative estimate
  const latKm = 111;
  const lonKm = 111 * Math.cos((lat * Math.PI) / 180);

  // If nearest edge is N/S, use lat conversion; if E/W, use lon conversion
  if (minDegrees === dNorth || minDegrees === dSouth) {
    return minDegrees * latKm;
  }
  return minDegrees * lonKm;
}
