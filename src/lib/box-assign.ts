/**
 * Bounding-box assignment for spatial indexing.
 *
 * Replaces geohash-based tiling with explicit bounding boxes that:
 * - Target ~5000 points per box
 * - Keep GBFS systems together when possible
 * - Use overlapping boxes for dense cities
 * - Route queries via bbox containment + closest-center tiebreaking
 *
 * Algorithm:
 *   1. Group points by system_id
 *   2. Split large systems (>targetSize) via recursive median subdivision
 *   3. Merge small systems into shared boxes by geographic proximity
 *   4. Assign sequential IDs and compute bbox with expansion margin
 */

import type { StationPoint, BBox } from "../types/gbfs.js";

/** A box assignment produced by the algorithm. */
export interface BoxAssignment {
  boxId: string;
  points: StationPoint[];
  bbox: BBox;
  center: { lat: number; lon: number };
  systems: string[];
}

/**
 * Haversine distance between two points in km.
 */
export function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Compute the centroid of a set of points.
 */
export function computeCentroid(
  points: ReadonlyArray<{ lat: number; lon: number }>,
): { lat: number; lon: number } {
  if (points.length === 0) return { lat: 0, lon: 0 };
  let sumLat = 0;
  let sumLon = 0;
  for (const p of points) {
    sumLat += p.lat;
    sumLon += p.lon;
  }
  return { lat: sumLat / points.length, lon: sumLon / points.length };
}

/**
 * Compute a bounding box from points with fractional expansion on each side.
 *
 * @param points Array of lat/lon points
 * @param expandFraction Fraction of width/height to add on each side (default 0.10)
 */
export function computeBoxBbox(
  points: ReadonlyArray<{ lat: number; lon: number }>,
  expandFraction = 0.1,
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

  const latSpan = maxLat - minLat;
  const lonSpan = maxLon - minLon;
  // Ensure a minimum expansion even for single-point boxes
  const latPad = Math.max(latSpan * expandFraction, 0.01);
  const lonPad = Math.max(lonSpan * expandFraction, 0.01);

  return {
    minLat: Math.max(-90, minLat - latPad),
    maxLat: Math.min(90, maxLat + latPad),
    minLon: Math.max(-180, minLon - lonPad),
    maxLon: Math.min(180, maxLon + lonPad),
  };
}

/**
 * Recursively split a group of points by median lat/lon until each
 * sub-group is within the target size.
 */
function splitLargeGroup(
  points: StationPoint[],
  maxSize: number,
  splitByLat = true,
): StationPoint[][] {
  if (points.length <= maxSize) return [points];

  // Sort by the split axis
  const sorted = [...points].sort((a, b) =>
    splitByLat ? a.lat - b.lat : a.lon - b.lon,
  );
  const mid = Math.floor(sorted.length / 2);
  const left = sorted.slice(0, mid);
  const right = sorted.slice(mid);

  // Recurse, alternating the split axis
  return [
    ...splitLargeGroup(left, maxSize, !splitByLat),
    ...splitLargeGroup(right, maxSize, !splitByLat),
  ];
}

/**
 * Remove geographic outliers from a system's points.
 *
 * Computes the median lat/lon of the system, then removes any points
 * farther than `maxDistKm` from the median. Uses median (not mean) to
 * be robust against outliers pulling the center.
 *
 * Common causes of outliers in GBFS data:
 * - Null island (0,0): test or broken stations
 * - Lat/lon swaps: (2.9, 42.7) instead of (42.7, 2.9)
 * - Wrong continent: e.g. Montreal station in a Swiss system
 * - Serialization bugs: "[object Object]" stations at garbage coords
 */
export function stripOutliers(
  points: StationPoint[],
  maxDistKm = 500,
): StationPoint[] {
  if (points.length <= 2) return points;

  // Compute median lat/lon
  const lats = points.map((p) => p.lat).sort((a, b) => a - b);
  const lons = points.map((p) => p.lon).sort((a, b) => a - b);
  const medianLat = lats[Math.floor(lats.length / 2)]!;
  const medianLon = lons[Math.floor(lons.length / 2)]!;

  return points.filter(
    (p) => haversineKm(p.lat, p.lon, medianLat, medianLon) <= maxDistKm,
  );
}

/**
 * Assign all points to bounding boxes.
 *
 * Keeps GBFS systems together when possible. Large systems are split
 * via recursive median subdivision. Small systems are merged by
 * geographic proximity.
 *
 * @param points All indexable geographic points
 * @param targetSize Target points per box (default 5000)
 * @returns Array of box assignments
 */
export function assignPointsToBoxes(
  points: StationPoint[],
  targetSize = 5000,
  mergeDistanceCapKm = 150,
): BoxAssignment[] {
  if (points.length === 0) return [];

  const maxSize = Math.ceil(targetSize * 1.3);
  const MAX_BBOX_SPAN_DEG = 20;

  // Phase 1: Group by system_id
  const systemGroups = new Map<string, StationPoint[]>();
  for (const p of points) {
    let group = systemGroups.get(p.system_id);
    if (!group) {
      group = [];
      systemGroups.set(p.system_id, group);
    }
    group.push(p);
  }

  // Phase 1b: Strip geographic outliers per system.
  // Removes stations >500km from the system's median location.
  // This prevents a single bad station (e.g., null island, wrong continent)
  // from inflating a tile's bbox to span continents.
  for (const [systemId, group] of systemGroups) {
    const cleaned = stripOutliers(group);
    if (cleaned.length > 0) {
      systemGroups.set(systemId, cleaned);
    }
  }

  // Phase 2: Split large systems, collect candidate groups
  interface CandidateGroup {
    points: StationPoint[];
    centroid: { lat: number; lon: number };
    systems: Set<string>;
  }

  const candidates: CandidateGroup[] = [];

  for (const [systemId, group] of systemGroups) {
    if (group.length > maxSize) {
      // Split into sub-groups
      const subGroups = splitLargeGroup(group, maxSize);
      for (const sub of subGroups) {
        candidates.push({
          points: sub,
          centroid: computeCentroid(sub),
          systems: new Set([systemId]),
        });
      }
    } else {
      candidates.push({
        points: group,
        centroid: computeCentroid(group),
        systems: new Set([systemId]),
      });
    }
  }

  // Phase 3: Merge small groups by geographic proximity
  // Sort largest first for better bin-packing
  candidates.sort((a, b) => b.points.length - a.points.length);

  const boxes: CandidateGroup[] = [];
  const merged = new Set<number>();

  for (let i = 0; i < candidates.length; i++) {
    if (merged.has(i)) continue;

    const current = candidates[i]!;

    // If this group is already at or near target size, it becomes its own box
    if (current.points.length >= targetSize) {
      boxes.push(current);
      merged.add(i);
      continue;
    }

    // Try to merge smaller groups into this one
    for (let j = i + 1; j < candidates.length; j++) {
      if (merged.has(j)) continue;

      const other = candidates[j]!;
      if (current.points.length + other.points.length > maxSize) continue;

      const dist = haversineKm(
        current.centroid.lat,
        current.centroid.lon,
        other.centroid.lat,
        other.centroid.lon,
      );
      if (dist > mergeDistanceCapKm) continue;

      // Reject merge if resulting bbox would be too large
      const candidateBbox = computeBoxBbox([...current.points, ...other.points], 0);
      if (
        (candidateBbox.maxLat - candidateBbox.minLat) > MAX_BBOX_SPAN_DEG ||
        (candidateBbox.maxLon - candidateBbox.minLon) > MAX_BBOX_SPAN_DEG
      ) continue;

      // Merge
      current.points.push(...other.points);
      for (const sys of other.systems) {
        current.systems.add(sys);
      }
      current.centroid = computeCentroid(current.points);
      merged.add(j);
    }

    boxes.push(current);
    merged.add(i);
  }

  // Phase 4: Assign sequential IDs and compute final metadata
  return boxes.map((box, idx) => {
    const id = `box-${String(idx + 1).padStart(3, "0")}`;
    return {
      boxId: id,
      points: box.points,
      bbox: computeBoxBbox(box.points),
      center: computeCentroid(box.points),
      systems: [...box.systems].sort(),
    };
  });
}
