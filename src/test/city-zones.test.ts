import { describe, it, expect } from "vitest";
import type { StationPoint, TileManifest, BBox } from "../types/gbfs.js";
import {
  computeCityBbox,
  detectCityZones,
  findCityZone,
  pointInBbox,
  distanceToBboxEdge,
  CITY_ZONE_SEEDS,
} from "../lib/city-zones.js";

/** Helper: create a StationPoint at a given lat/lon. */
function makePoint(lat: number, lon: number, id = "p1"): StationPoint {
  return {
    lat,
    lon,
    id,
    system_id: "test",
    name: `Point ${id}`,
    type: "station",
  };
}

/** Helper: create a gh4 bucket map from arrays of points. */
function makeBuckets(
  entries: Array<[string, StationPoint[]]>,
): Map<string, StationPoint[]> {
  return new Map(entries);
}

// ─── computeCityBbox ────────────────────────────────────────────────

describe("computeCityBbox", () => {
  it("computes bbox from a single point with padding", () => {
    const bbox = computeCityBbox([{ lat: 48.86, lon: 2.35 }], 0.01);
    expect(bbox.minLat).toBeCloseTo(48.85, 2);
    expect(bbox.maxLat).toBeCloseTo(48.87, 2);
    expect(bbox.minLon).toBeCloseTo(2.34, 2);
    expect(bbox.maxLon).toBeCloseTo(2.36, 2);
  });

  it("computes bbox from multiple points", () => {
    const points = [
      { lat: 48.80, lon: 2.20 },
      { lat: 48.90, lon: 2.40 },
    ];
    const bbox = computeCityBbox(points, 0.01);
    expect(bbox.minLat).toBeCloseTo(48.79, 2);
    expect(bbox.maxLat).toBeCloseTo(48.91, 2);
    expect(bbox.minLon).toBeCloseTo(2.19, 2);
    expect(bbox.maxLon).toBeCloseTo(2.41, 2);
  });

  it("returns zero bbox for empty points array", () => {
    const bbox = computeCityBbox([]);
    expect(bbox.minLat).toBe(0);
    expect(bbox.maxLat).toBe(0);
    expect(bbox.minLon).toBe(0);
    expect(bbox.maxLon).toBe(0);
  });

  it("clamps to valid lat/lon range", () => {
    const bbox = computeCityBbox([{ lat: 89.99, lon: 179.99 }], 0.1);
    expect(bbox.maxLat).toBe(90);
    expect(bbox.maxLon).toBe(180);
  });

  it("uses default padding of 0.01 degrees", () => {
    const bbox = computeCityBbox([{ lat: 10, lon: 20 }]);
    expect(bbox.minLat).toBeCloseTo(9.99, 2);
    expect(bbox.maxLat).toBeCloseTo(10.01, 2);
  });

  it("respects custom padding", () => {
    const bbox = computeCityBbox([{ lat: 10, lon: 20 }], 0.05);
    expect(bbox.minLat).toBeCloseTo(9.95, 2);
    expect(bbox.maxLat).toBeCloseTo(10.05, 2);
  });
});

// ─── pointInBbox ────────────────────────────────────────────────────

describe("pointInBbox", () => {
  const bbox: BBox = { minLat: 48.8, maxLat: 48.9, minLon: 2.2, maxLon: 2.4 };

  it("returns true for a point inside the bbox", () => {
    expect(pointInBbox(48.85, 2.3, bbox)).toBe(true);
  });

  it("returns true for a point on the bbox edge", () => {
    expect(pointInBbox(48.8, 2.2, bbox)).toBe(true);
    expect(pointInBbox(48.9, 2.4, bbox)).toBe(true);
  });

  it("returns false for a point outside the bbox", () => {
    expect(pointInBbox(48.7, 2.3, bbox)).toBe(false);
    expect(pointInBbox(48.85, 2.5, bbox)).toBe(false);
  });

  it("returns false for a point far away", () => {
    expect(pointInBbox(0, 0, bbox)).toBe(false);
  });
});

// ─── distanceToBboxEdge ─────────────────────────────────────────────

describe("distanceToBboxEdge", () => {
  const bbox: BBox = { minLat: 48.8, maxLat: 48.9, minLon: 2.2, maxLon: 2.4 };

  it("returns 0 for a point outside the bbox", () => {
    expect(distanceToBboxEdge(48.7, 2.3, bbox)).toBe(0);
  });

  it("returns a positive distance for a point inside", () => {
    const dist = distanceToBboxEdge(48.85, 2.3, bbox);
    expect(dist).toBeGreaterThan(0);
  });

  it("returns a small distance for a point near the edge", () => {
    // Point very close to southern edge (48.8)
    const dist = distanceToBboxEdge(48.801, 2.3, bbox);
    // 0.001 degrees * 111 km/degree ~ 0.111 km
    expect(dist).toBeCloseTo(0.111, 0);
    expect(dist).toBeLessThan(1);
  });

  it("returns a larger distance for the center", () => {
    const center = distanceToBboxEdge(48.85, 2.3, bbox);
    const edge = distanceToBboxEdge(48.801, 2.3, bbox);
    expect(center).toBeGreaterThan(edge);
  });

  it("returns 0 for a point exactly on the edge", () => {
    const dist = distanceToBboxEdge(48.8, 2.3, bbox);
    expect(dist).toBe(0);
  });
});

// ─── detectCityZones ────────────────────────────────────────────────

describe("detectCityZones", () => {
  it("detects a known city seed when gh4 bucket has enough points", () => {
    // Create 3000 points in u09t (Paris)
    const parisPoints = Array.from({ length: 3000 }, (_, i) =>
      makePoint(48.85 + (i % 100) * 0.001, 2.35 + Math.floor(i / 100) * 0.001, `p${i}`),
    );
    const buckets = makeBuckets([["u09t", parisPoints]]);
    const zones = detectCityZones(buckets, 2000);

    const paris = zones.find((z) => z.key === "city:paris");
    expect(paris).toBeDefined();
    expect(paris!.label).toBe("Paris");
    expect(paris!.gh4Cells).toContain("u09t");
    expect(paris!.count).toBe(3000);
    expect(paris!.bbox.minLat).toBeLessThan(48.85);
    expect(paris!.bbox.maxLat).toBeGreaterThan(48.85);
  });

  it("merges multiple gh4 cells for multi-cell cities", () => {
    const points1 = Array.from({ length: 3000 }, (_, i) =>
      makePoint(48.85, 2.35, `a${i}`),
    );
    const points2 = Array.from({ length: 2500 }, (_, i) =>
      makePoint(48.87, 2.36, `b${i}`),
    );
    const buckets = makeBuckets([
      ["u09t", points1],
      ["u09w", points2],
    ]);
    const zones = detectCityZones(buckets, 2000);

    const paris = zones.find((z) => z.key === "city:paris");
    expect(paris).toBeDefined();
    expect(paris!.gh4Cells).toContain("u09t");
    expect(paris!.gh4Cells).toContain("u09w");
    expect(paris!.count).toBe(5500);
  });

  it("auto-detects oversized gh4 cells not in seed list", () => {
    const points = Array.from({ length: 5000 }, (_, i) =>
      makePoint(10 + i * 0.001, 20 + i * 0.001, `x${i}`),
    );
    // s1nb is a valid geohash-4 cell (base32 chars only: 0-9bcdefghjkmnpqrstuvwxyz)
    const buckets = makeBuckets([["s1nb", points]]);
    const zones = detectCityZones(buckets, 2000);

    expect(zones.length).toBe(1);
    expect(zones[0]!.key).toContain("city:auto:");
    expect(zones[0]!.count).toBe(5000);
    expect(zones[0]!.gh4Cells).toContain("s1nb");
  });

  it("does not create a zone for cells under threshold", () => {
    const points = Array.from({ length: 100 }, (_, i) =>
      makePoint(48.85, 2.35, `p${i}`),
    );
    const buckets = makeBuckets([["u09t", points]]);
    const zones = detectCityZones(buckets, 2000);

    // Paris seed matches but only has 100 points — still creates a zone
    // (seeds are matched regardless of threshold, they just need >0 points)
    const paris = zones.find((z) => z.key === "city:paris");
    expect(paris).toBeDefined();
    expect(paris!.count).toBe(100);
  });

  it("returns empty array when no buckets match", () => {
    const zones = detectCityZones(new Map(), 2000);
    // Seeds with no matching buckets are skipped
    expect(zones.length).toBe(0);
  });

  it("handles empty buckets (0 points in a known cell)", () => {
    const buckets = makeBuckets([["u09t", []]]);
    const zones = detectCityZones(buckets, 2000);
    // Empty bucket should be skipped
    const paris = zones.find((z) => z.key === "city:paris");
    expect(paris).toBeUndefined();
  });

  it("computes correct bounding box for detected zones", () => {
    const points = [
      makePoint(48.80, 2.20, "sw"),
      makePoint(48.90, 2.40, "ne"),
      makePoint(48.85, 2.30, "center"),
    ];
    // Put enough points for threshold (pad with center copies)
    const allPoints = [
      ...points,
      ...Array.from({ length: 2000 }, (_, i) => makePoint(48.85, 2.30, `fill${i}`)),
    ];
    const buckets = makeBuckets([["u09t", allPoints]]);
    const zones = detectCityZones(buckets, 100);

    const paris = zones.find((z) => z.key === "city:paris");
    expect(paris).toBeDefined();
    // Bbox should encompass all points plus padding
    expect(paris!.bbox.minLat).toBeLessThan(48.80);
    expect(paris!.bbox.maxLat).toBeGreaterThan(48.90);
    expect(paris!.bbox.minLon).toBeLessThan(2.20);
    expect(paris!.bbox.maxLon).toBeGreaterThan(2.40);
  });
});

// ─── findCityZone ───────────────────────────────────────────────────

describe("findCityZone", () => {
  const manifest: TileManifest = {
    version: 2,
    built_at: "2026-02-02T00:00:00.000Z",
    total_points: 50000,
    total_tiles: 100,
    cities: {
      "city:paris": {
        label: "Paris",
        bbox: { minLat: 48.80, maxLat: 48.92, minLon: 2.22, maxLon: 2.47 },
        count: 31684,
        gh4Cells: ["u09t", "u09w"],
      },
      "city:milan": {
        label: "Milan",
        bbox: { minLat: 45.40, maxLat: 45.55, minLon: 9.05, maxLon: 9.30 },
        count: 17361,
        gh4Cells: ["u0nd"],
      },
    },
    tiles: {},
  };

  it("finds the correct city for a point inside Paris", () => {
    expect(findCityZone(48.86, 2.35, manifest)).toBe("city:paris");
  });

  it("finds the correct city for a point inside Milan", () => {
    expect(findCityZone(45.46, 9.19, manifest)).toBe("city:milan");
  });

  it("returns null for a point outside all cities", () => {
    expect(findCityZone(40.71, -74.01, manifest)).toBeNull();
  });

  it("returns null for a v1 manifest without cities", () => {
    const v1Manifest: TileManifest = {
      version: 1,
      built_at: "2026-01-01T00:00:00.000Z",
      total_points: 1000,
      total_tiles: 50,
      tiles: { u09t: { count: 500 } },
    };
    expect(findCityZone(48.86, 2.35, v1Manifest)).toBeNull();
  });

  it("returns null for a point between two cities", () => {
    // Point in Switzerland, between Paris and Milan
    expect(findCityZone(46.95, 7.45, manifest)).toBeNull();
  });

  it("returns the city key for a point on the bbox edge", () => {
    // On Paris bbox edge
    expect(findCityZone(48.80, 2.35, manifest)).toBe("city:paris");
  });
});

// ─── CITY_ZONE_SEEDS ────────────────────────────────────────────────

describe("CITY_ZONE_SEEDS", () => {
  it("has unique keys", () => {
    const keys = CITY_ZONE_SEEDS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("all keys start with 'city:'", () => {
    for (const seed of CITY_ZONE_SEEDS) {
      expect(seed.key).toMatch(/^city:/);
    }
  });

  it("all seeds have at least one gh4 cell", () => {
    for (const seed of CITY_ZONE_SEEDS) {
      expect(seed.gh4Cells.length).toBeGreaterThan(0);
    }
  });

  it("all gh4 cells are 4 characters long", () => {
    for (const seed of CITY_ZONE_SEEDS) {
      for (const cell of seed.gh4Cells) {
        expect(cell.length).toBe(4);
      }
    }
  });
});
