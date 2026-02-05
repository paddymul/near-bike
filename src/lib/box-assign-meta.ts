/**
 * Metadata-based box assignment for distributed tile building.
 *
 * Replaces the point-level assignPointsToBoxes() with an algorithm
 * that operates on per-system metadata (bbox, centroid, point_count)
 * instead of requiring all 600K+ individual points in memory.
 *
 * This allows box assignment to run on a single Cloudflare Worker
 * invocation (~800 system metadata objects, ~800KB total), then
 * individual tiles can be built independently per box.
 *
 * Algorithm (same 4 phases as box-assign.ts, adapted for metadata):
 *   1. Each system is already a group (no grouping needed)
 *   2. Split large systems by bbox midpoint (approximates median split)
 *   3. Merge small systems by geographic proximity
 *   4. Assign sequential IDs and compute union bboxes
 */

import type { BBox } from "../types/gbfs.js";
import type { SystemStationData } from "../types/gbfs.js";
import { extractPoints } from "./geo-tile.js";
import { haversineKm, computeCentroid, computeBoxBbox, stripOutliers } from "./box-assign.js";

// ── Types ────────────────────────────────────────────────────────────

/** Lightweight per-system metadata sufficient for box assignment. */
export interface SystemMeta {
  system_id: string;
  point_count: number;
  station_count: number;
  bike_count: number;
  bbox: BBox;
  centroid: { lat: number; lon: number };
  /** ISO timestamp of when station data was last fetched. */
  fetched_at?: string;
}

/** Box assignment result — maps a box to its constituent systems. */
export interface MetaBoxAssignment {
  boxId: string;
  system_ids: string[];
  bbox: BBox;
  center: { lat: number; lon: number };
  point_count: number;
}

// ── Compute metadata from station data ───────────────────────────────

/**
 * Compute lightweight metadata from a system's station data.
 *
 * Extracts points once, then computes bbox and centroid.
 * Also counts stations vs free-floating bikes separately for the
 * systems dashboard (without needing to reload full station data).
 * The result is ~150 bytes vs the full station JSON which can be 10-500KB.
 */
export function computeSystemMeta(data: SystemStationData): SystemMeta | null {
  const rawPoints = extractPoints(data);
  if (rawPoints.length === 0) return null;

  // Strip geographic outliers (>500km from system's median) before computing
  // bbox and centroid. This prevents a single bad station (null island,
  // wrong continent, lat/lon swap) from inflating the bbox to span continents.
  const points = stripOutliers(rawPoints);
  if (points.length === 0) return null;

  // Count stations vs bikes from the raw data (extractPoints merges them)
  const stationCount = (data.station_information?.data?.stations ?? []).filter(
    (s) => isFinite(Number(s.lat)) && isFinite(Number(s.lon)),
  ).length;
  const bikeCount = (data.free_bike_status?.data?.bikes ?? []).filter(
    (b) => isFinite(Number(b.lat)) && isFinite(Number(b.lon)),
  ).length;

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let sumLat = 0;
  let sumLon = 0;

  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
    sumLat += p.lat;
    sumLon += p.lon;
  }

  return {
    system_id: data.system.system_id,
    point_count: points.length,
    station_count: stationCount,
    bike_count: bikeCount,
    bbox: { minLat, maxLat, minLon, maxLon },
    centroid: {
      lat: sumLat / points.length,
      lon: sumLon / points.length,
    },
    fetched_at: data.fetched_at,
  };
}

// ── Bbox utilities ───────────────────────────────────────────────────

/** Compute the union of two bounding boxes. */
function unionBbox(a: BBox, b: BBox): BBox {
  return {
    minLat: Math.min(a.minLat, b.minLat),
    maxLat: Math.max(a.maxLat, b.maxLat),
    minLon: Math.min(a.minLon, b.minLon),
    maxLon: Math.max(a.maxLon, b.maxLon),
  };
}

/** Expand a bbox by a fraction on each side (same logic as computeBoxBbox). */
function expandBbox(bbox: BBox, fraction = 0.1): BBox {
  const latSpan = bbox.maxLat - bbox.minLat;
  const lonSpan = bbox.maxLon - bbox.minLon;
  const latPad = Math.max(latSpan * fraction, 0.01);
  const lonPad = Math.max(lonSpan * fraction, 0.01);

  return {
    minLat: Math.max(-90, bbox.minLat - latPad),
    maxLat: Math.min(90, bbox.maxLat + latPad),
    minLon: Math.max(-180, bbox.minLon - lonPad),
    maxLon: Math.min(180, bbox.maxLon + lonPad),
  };
}

/** Compute the center of a bbox. */
function bboxCenter(bbox: BBox): { lat: number; lon: number } {
  return {
    lat: (bbox.minLat + bbox.maxLat) / 2,
    lon: (bbox.minLon + bbox.maxLon) / 2,
  };
}

// ── Split large systems ──────────────────────────────────────────────

/**
 * Split a system's metadata along the longer bbox axis, estimating
 * each half gets roughly half the points.
 *
 * This approximates the median-split in box-assign.ts without needing
 * individual point coordinates. The actual tile build uses real points
 * so any imprecision here only affects which systems share a box.
 */
function splitLargeMeta(
  meta: SystemMeta,
  maxSize: number,
): SystemMeta[] {
  if (meta.point_count <= maxSize) return [meta];

  const latSpan = meta.bbox.maxLat - meta.bbox.minLat;
  const lonSpan = meta.bbox.maxLon - meta.bbox.minLon;
  const splitByLat = latSpan >= lonSpan;

  const halfCount = Math.ceil(meta.point_count / 2);

  let a: SystemMeta;
  let b: SystemMeta;

  if (splitByLat) {
    const midLat = (meta.bbox.minLat + meta.bbox.maxLat) / 2;
    a = {
      system_id: meta.system_id,
      point_count: halfCount,
      station_count: 0, bike_count: 0, // splits are ephemeral, counts live on the original meta
      bbox: { ...meta.bbox, maxLat: midLat },
      centroid: { lat: (meta.bbox.minLat + midLat) / 2, lon: meta.centroid.lon },
    };
    b = {
      system_id: meta.system_id,
      point_count: meta.point_count - halfCount,
      station_count: 0, bike_count: 0,
      bbox: { ...meta.bbox, minLat: midLat },
      centroid: { lat: (midLat + meta.bbox.maxLat) / 2, lon: meta.centroid.lon },
    };
  } else {
    const midLon = (meta.bbox.minLon + meta.bbox.maxLon) / 2;
    a = {
      system_id: meta.system_id,
      point_count: halfCount,
      station_count: 0, bike_count: 0,
      bbox: { ...meta.bbox, maxLon: midLon },
      centroid: { lat: meta.centroid.lat, lon: (meta.bbox.minLon + midLon) / 2 },
    };
    b = {
      system_id: meta.system_id,
      point_count: meta.point_count - halfCount,
      station_count: 0, bike_count: 0,
      bbox: { ...meta.bbox, minLon: midLon },
      centroid: { lat: meta.centroid.lat, lon: (midLon + meta.bbox.maxLon) / 2 },
    };
  }

  // Recurse in case halves are still too large
  return [...splitLargeMeta(a, maxSize), ...splitLargeMeta(b, maxSize)];
}

// ── Main assignment algorithm ────────────────────────────────────────

/**
 * Candidate group during the merge phase.
 * A candidate is either a single system (or sub-split) or a merged group.
 */
interface CandidateMeta {
  system_ids: Set<string>;
  point_count: number;
  centroid: { lat: number; lon: number };
  bbox: BBox;
}

/**
 * Assign systems to bounding boxes using only system-level metadata.
 *
 * Same 4-phase algorithm as assignPointsToBoxes(), but operates on
 * SystemMeta[] instead of StationPoint[]. This makes it feasible to
 * run on a Cloudflare Worker (~800 metadata objects, ~800KB).
 *
 * @param metas Metadata for each system (from computeSystemMeta)
 * @param targetSize Target points per box (default 5000)
 * @returns Array of box assignments with system_id lists
 */
export function assignBoxesFromMeta(
  metas: SystemMeta[],
  targetSize = 5000,
  mergeDistanceCapKm = 150,
): MetaBoxAssignment[] {
  if (metas.length === 0) return [];

  const maxSize = Math.ceil(targetSize * 1.3);
  const MAX_BBOX_SPAN_DEG = 20;

  // Phase 1: Already grouped — each SystemMeta IS a system group

  // Phase 2: Split large systems into sub-groups
  const candidates: CandidateMeta[] = [];

  for (const meta of metas) {
    if (meta.point_count > maxSize) {
      const splits = splitLargeMeta(meta, maxSize);
      for (const split of splits) {
        candidates.push({
          system_ids: new Set([split.system_id]),
          point_count: split.point_count,
          centroid: split.centroid,
          bbox: split.bbox,
        });
      }
    } else {
      candidates.push({
        system_ids: new Set([meta.system_id]),
        point_count: meta.point_count,
        centroid: meta.centroid,
        bbox: meta.bbox,
      });
    }
  }

  // Phase 3: Merge small groups by geographic proximity
  // Sort largest first for better bin-packing
  candidates.sort((a, b) => b.point_count - a.point_count);

  const boxes: CandidateMeta[] = [];
  const merged = new Set<number>();

  for (let i = 0; i < candidates.length; i++) {
    if (merged.has(i)) continue;

    const current = candidates[i]!;

    if (current.point_count >= targetSize) {
      boxes.push(current);
      merged.add(i);
      continue;
    }

    // Try to merge smaller groups into this one
    for (let j = i + 1; j < candidates.length; j++) {
      if (merged.has(j)) continue;

      const other = candidates[j]!;
      if (current.point_count + other.point_count > maxSize) continue;

      const dist = haversineKm(
        current.centroid.lat,
        current.centroid.lon,
        other.centroid.lat,
        other.centroid.lon,
      );
      if (dist > mergeDistanceCapKm) continue;

      // Reject merge if resulting bbox would be too large
      const candidateBbox = unionBbox(current.bbox, other.bbox);
      if (
        (candidateBbox.maxLat - candidateBbox.minLat) > MAX_BBOX_SPAN_DEG ||
        (candidateBbox.maxLon - candidateBbox.minLon) > MAX_BBOX_SPAN_DEG
      ) continue;

      // Merge
      current.point_count += other.point_count;
      for (const sys of other.system_ids) {
        current.system_ids.add(sys);
      }
      current.bbox = unionBbox(current.bbox, other.bbox);
      // Recompute centroid as weighted average by point count
      const totalPts = current.point_count;
      const otherPts = other.point_count;
      const currentPts = totalPts - otherPts;
      current.centroid = {
        lat:
          (current.centroid.lat * currentPts + other.centroid.lat * otherPts) /
          totalPts,
        lon:
          (current.centroid.lon * currentPts + other.centroid.lon * otherPts) /
          totalPts,
      };
      merged.add(j);
    }

    boxes.push(current);
    merged.add(i);
  }

  // Phase 4: Assign sequential IDs and finalize metadata
  return boxes.map((box, idx) => {
    const id = `box-${String(idx + 1).padStart(3, "0")}`;
    return {
      boxId: id,
      system_ids: [...box.system_ids].sort(),
      bbox: expandBbox(box.bbox),
      center: box.centroid,
      point_count: box.point_count,
    };
  });
}
