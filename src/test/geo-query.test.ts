import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { SystemStationData } from "../types/gbfs.js";
import {
  extractPoints,
  buildTile,
  buildBoxIndex,
  parseBoxIndex,
} from "../lib/geo-tile.js";
import { assignPointsToBoxes, computeBoxBbox, computeCentroid } from "../lib/box-assign.js";
import { queryNearest } from "../lib/geo-query.js";
import type { BoxIndex } from "../lib/geo-query.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(__dirname, "fixtures");

function loadJsonFixture<T>(name: string): T {
  return JSON.parse(readFileSync(resolve(FIXTURES, name), "utf-8")) as T;
}

const stationData = loadJsonFixture<SystemStationData>("station-data-geo.json");

/**
 * Build boxes, binary tiles, and a box-index from station data for tests.
 */
function buildTestEnv(targetSize = 5000) {
  const points = extractPoints(stationData);
  const boxes = assignPointsToBoxes(points, targetSize);

  const tiles = new Map<string, ArrayBuffer>();
  for (const box of boxes) {
    if (box.points.length > 0) {
      tiles.set(box.boxId, buildTile(box.points));
    }
  }

  const boxIndexBuf = buildBoxIndex(boxes);
  const boxIndex = parseBoxIndex(boxIndexBuf);

  return { boxIndex, tiles, points, boxes };
}

/**
 * Create a loadTile function that reads from an in-memory tile map.
 */
function makeLoadTile(tiles: Map<string, ArrayBuffer>) {
  return async (key: string): Promise<ArrayBuffer | null> => {
    return tiles.get(key) ?? null;
  };
}

describe("queryNearest", () => {
  describe("basic queries", () => {
    it("finds the nearest point to a query location", async () => {
      const { boxIndex, tiles } = buildTestEnv();
      const results = await queryNearest(48.8566, 2.3522, 1, boxIndex, makeLoadTile(tiles));
      expect(results).toHaveLength(1);
      expect(results[0]!.distance_km).toBeCloseTo(0, 0);
      expect(results[0]!.system_id).toBe("test_paris");
    });

    it("finds k=5 nearest points", async () => {
      const { boxIndex, tiles } = buildTestEnv();
      const results = await queryNearest(48.8566, 2.3522, 5, boxIndex, makeLoadTile(tiles));
      expect(results).toHaveLength(5);
      for (let i = 1; i < results.length; i++) {
        expect(results[i]!.distance_km).toBeGreaterThanOrEqual(
          results[i - 1]!.distance_km,
        );
      }
    });

    it("returns all 9 points when k=9", async () => {
      const { boxIndex, tiles } = buildTestEnv();
      const results = await queryNearest(48.8566, 2.3522, 9, boxIndex, makeLoadTile(tiles));
      expect(results).toHaveLength(9);
    });

    it("returns all available points when k exceeds total", async () => {
      const { boxIndex, tiles } = buildTestEnv();
      const results = await queryNearest(48.8566, 2.3522, 100, boxIndex, makeLoadTile(tiles));
      expect(results).toHaveLength(9);
    });

    it("returns results sorted by distance", async () => {
      const { boxIndex, tiles } = buildTestEnv();
      const results = await queryNearest(48.8566, 2.3522, 9, boxIndex, makeLoadTile(tiles));
      for (let i = 1; i < results.length; i++) {
        expect(results[i]!.distance_km).toBeGreaterThanOrEqual(
          results[i - 1]!.distance_km,
        );
      }
    });
  });

  describe("result content", () => {
    it("includes point metadata in results", async () => {
      const { boxIndex, tiles } = buildTestEnv();
      const results = await queryNearest(48.8566, 2.3522, 9, boxIndex, makeLoadTile(tiles));
      const chatelet = results.find((r) => r.name === "Châtelet");
      expect(chatelet).toBeDefined();
      expect(chatelet!.system_id).toBe("test_paris");
      expect(chatelet!.type).toBe("station");
      expect(typeof chatelet!.id).toBe("number");
    });

    it("includes both stations and vehicles in results", async () => {
      const { boxIndex, tiles } = buildTestEnv();
      const results = await queryNearest(48.8566, 2.3522, 9, boxIndex, makeLoadTile(tiles));
      const types = new Set(results.map((r) => r.type));
      expect(types.has("station")).toBe(true);
      expect(types.has("vehicle")).toBe(true);
    });

    it("includes tile_key in each result", async () => {
      const { boxIndex, tiles } = buildTestEnv();
      const results = await queryNearest(48.8566, 2.3522, 3, boxIndex, makeLoadTile(tiles));
      for (const r of results) {
        expect(r.tile_key).toBeTruthy();
        expect(typeof r.tile_key).toBe("string");
        expect(r.tile_key.startsWith("box-")).toBe(true);
      }
    });

    it("reports distances in kilometers", async () => {
      const { boxIndex, tiles } = buildTestEnv();
      const results = await queryNearest(48.8566, 2.3522, 1, boxIndex, makeLoadTile(tiles));
      expect(results[0]!.distance_km).toBeLessThan(0.1);
    });

    it("reports reasonable distances for nearby points", async () => {
      const { boxIndex, tiles } = buildTestEnv();
      const results = await queryNearest(48.8566, 2.3522, 9, boxIndex, makeLoadTile(tiles));
      for (const r of results) {
        expect(r.distance_km).toBeLessThan(3);
      }
    });
  });

  describe("edge cases", () => {
    it("returns results when querying far from all data (closest-center fallback)", async () => {
      const { boxIndex, tiles } = buildTestEnv();
      const results = await queryNearest(0, 0, 5, boxIndex, makeLoadTile(tiles));
      expect(results.length).toBeGreaterThan(0);
      for (const r of results) {
        expect(r.distance_km).toBeGreaterThan(1000);
      }
    });

    it("handles k=0 gracefully", async () => {
      const { boxIndex, tiles } = buildTestEnv();
      const results = await queryNearest(48.8566, 2.3522, 0, boxIndex, makeLoadTile(tiles));
      expect(results).toHaveLength(0);
    });

    it("handles loadTile returning null (tile not found)", async () => {
      const { boxIndex } = buildTestEnv();
      const loadTile = async (): Promise<ArrayBuffer | null> => null;
      const results = await queryNearest(48.8566, 2.3522, 5, boxIndex, loadTile);
      expect(results).toHaveLength(0);
    });

    it("handles empty box-index", async () => {
      const emptyBuf = buildBoxIndex([]);
      const emptyIndex = parseBoxIndex(emptyBuf);
      const results = await queryNearest(
        48.8566, 2.3522, 5,
        emptyIndex,
        async () => null,
      );
      expect(results).toHaveLength(0);
    });
  });

  describe("bbox containment and overlap routing", () => {
    it("resolves to the correct box when query is inside bbox", async () => {
      const parisPoint = { lat: 48.8566, lon: 2.3522, id: "p1", system_id: "paris", name: "Paris", type: "station" as const, capacity: 10 };
      const nycPoint = { lat: 40.7128, lon: -74.006, id: "n1", system_id: "nyc", name: "NYC", type: "station" as const, capacity: 20 };

      const boxes = assignPointsToBoxes([parisPoint, nycPoint], 5000);
      const tiles = new Map<string, ArrayBuffer>();
      for (const box of boxes) {
        tiles.set(box.boxId, buildTile(box.points));
      }
      const boxIndex = parseBoxIndex(buildBoxIndex(boxes));

      const results = await queryNearest(48.8566, 2.3522, 1, boxIndex, makeLoadTile(tiles));
      expect(results).toHaveLength(1);
      expect(results[0]!.name).toBe("Paris");
      expect(results[0]!.distance_km).toBeLessThan(0.01);

      const nycResults = await queryNearest(40.7128, -74.006, 1, boxIndex, makeLoadTile(tiles));
      expect(nycResults).toHaveLength(1);
      expect(nycResults[0]!.name).toBe("NYC");
    });

    it("picks closest-center box when query is in overlapping bboxes", async () => {
      const pointsA = [
        { lat: 48.85, lon: 2.35, id: "a1", system_id: "sys_a", name: "A1", type: "station" as const },
        { lat: 48.86, lon: 2.36, id: "a2", system_id: "sys_a", name: "A2", type: "station" as const },
      ];
      const pointsB = [
        { lat: 48.87, lon: 2.37, id: "b1", system_id: "sys_b", name: "B1", type: "station" as const },
        { lat: 48.88, lon: 2.38, id: "b2", system_id: "sys_b", name: "B2", type: "station" as const },
      ];

      // Build box assignments manually with overlapping bboxes
      const boxesInput = [
        {
          boxId: "box-001",
          points: pointsA,
          bbox: { minLat: 48.84, maxLat: 48.87, minLon: 2.34, maxLon: 2.37 },
          center: computeCentroid(pointsA),
          systems: ["sys_a"],
        },
        {
          boxId: "box-002",
          points: pointsB,
          bbox: { minLat: 48.86, maxLat: 48.89, minLon: 2.36, maxLon: 2.39 },
          center: computeCentroid(pointsB),
          systems: ["sys_b"],
        },
      ];

      const tiles = new Map<string, ArrayBuffer>();
      tiles.set("box-001", buildTile(pointsA));
      tiles.set("box-002", buildTile(pointsB));
      const boxIndex = parseBoxIndex(buildBoxIndex(boxesInput));

      // Query closer to box-001's center
      const results = await queryNearest(48.855, 2.355, 1, boxIndex, makeLoadTile(tiles));
      expect(results[0]!.tile_key).toBe("box-001");

      // Query closer to box-002's center
      const results2 = await queryNearest(48.875, 2.375, 1, boxIndex, makeLoadTile(tiles));
      expect(results2[0]!.tile_key).toBe("box-002");
    });

    it("falls back to closest-center when outside all boxes", async () => {
      const { boxIndex, tiles } = buildTestEnv();
      const results = await queryNearest(0, -170, 5, boxIndex, makeLoadTile(tiles));
      expect(results.length).toBeGreaterThan(0);
    });
  });

  describe("KDBush reordering (many-point tiles)", () => {
    /**
     * KDBush.finish() spatially reorders points — coords[] positions no
     * longer match insertion indices.  around() returns original insertion
     * IDs, so reading coords[2*id] gives the wrong point unless we map
     * through the ids[] array.  These tests use enough points (200+) to
     * trigger the reordering and verify coordinates and metadata stay
     * aligned.
     */
    function buildLargeTestEnv() {
      // Generate 200 points clustered around 4 cities
      const cities = [
        { system: "sys_nyc",   baseLat: 40.71, baseLon: -74.01 },
        { system: "sys_paris", baseLat: 48.86, baseLon:   2.35 },
        { system: "sys_tokyo", baseLat: 35.68, baseLon: 139.69 },
        { system: "sys_syd",   baseLat: -33.87, baseLon: 151.21 },
      ];
      const allPoints: typeof import("../lib/geo-tile.js").extractPoints extends
        (...args: any[]) => infer R ? R[number][] : never = [];

      for (const city of cities) {
        for (let i = 0; i < 50; i++) {
          allPoints.push({
            lat: city.baseLat + (i % 10) * 0.002 - 0.01,
            lon: city.baseLon + Math.floor(i / 10) * 0.002 - 0.005,
            id: `${city.system}_${i}`,
            system_id: city.system,
            name: `${city.system} Station ${i}`,
            type: "station" as const,
            capacity: 20,
          });
        }
      }

      const boxes = assignPointsToBoxes(allPoints, 5000);
      const tiles = new Map<string, ArrayBuffer>();
      for (const box of boxes) {
        if (box.points.length > 0) {
          tiles.set(box.boxId, buildTile(box.points));
        }
      }
      const boxIndex = parseBoxIndex(buildBoxIndex(boxes));
      return { boxIndex, tiles, allPoints, boxes };
    }

    it("returns correct coordinates for the nearest point (not spatially shifted)", async () => {
      const { boxIndex, tiles, allPoints } = buildLargeTestEnv();

      // Query right on top of the first NYC point
      const target = allPoints[0]!;
      const results = await queryNearest(
        target.lat, target.lon, 1, boxIndex, makeLoadTile(tiles),
      );

      expect(results).toHaveLength(1);
      // The returned lat/lon must match the actual point, not some other
      // point that KDBush sorted to the same index position.
      expect(results[0]!.lat).toBeCloseTo(target.lat, 4);
      expect(results[0]!.lon).toBeCloseTo(target.lon, 4);
      expect(results[0]!.distance_km).toBeLessThan(0.01);
    });

    it("returns correct system_id and name aligned with coordinates", async () => {
      const { boxIndex, tiles } = buildLargeTestEnv();

      // Query in Paris
      const results = await queryNearest(48.86, 2.35, 5, boxIndex, makeLoadTile(tiles));
      expect(results.length).toBeGreaterThan(0);

      for (const r of results) {
        expect(r.system_id).toBe("sys_paris");
        // Verify the coordinates are actually near Paris, not some
        // other city's points that got spatially remapped.
        expect(r.lat).toBeGreaterThan(48.0);
        expect(r.lat).toBeLessThan(49.0);
        expect(r.lon).toBeGreaterThan(2.0);
        expect(r.lon).toBeLessThan(3.0);
        expect(r.distance_km).toBeLessThan(5);
      }
    });

    it("returns correct coordinates for every city", async () => {
      const { boxIndex, tiles } = buildLargeTestEnv();

      const queries = [
        { lat: 40.71, lon: -74.01, system: "sys_nyc" },
        { lat: 48.86, lon: 2.35,   system: "sys_paris" },
        { lat: 35.68, lon: 139.69, system: "sys_tokyo" },
        { lat: -33.87, lon: 151.21, system: "sys_syd" },
      ];

      for (const q of queries) {
        const results = await queryNearest(
          q.lat, q.lon, 3, boxIndex, makeLoadTile(tiles),
        );
        expect(results.length).toBeGreaterThan(0);
        expect(results[0]!.system_id).toBe(q.system);
        expect(results[0]!.distance_km).toBeLessThan(5);
        // Coordinates should be near the query point
        expect(Math.abs(results[0]!.lat - q.lat)).toBeLessThan(0.05);
        expect(Math.abs(results[0]!.lon - q.lon)).toBeLessThan(0.05);
      }
    });

    it("distances are consistent with returned coordinates", async () => {
      const { boxIndex, tiles } = buildLargeTestEnv();

      const results = await queryNearest(48.86, 2.35, 10, boxIndex, makeLoadTile(tiles));
      for (const r of results) {
        // Recompute distance from query to returned coords
        // They should be consistent (not mixing up different points)
        const dlat = (48.86 - r.lat) * 111.32;
        const dlon = (2.35 - r.lon) * 111.32 * Math.cos(48.86 * Math.PI / 180);
        const approxKm = Math.sqrt(dlat * dlat + dlon * dlon);
        // Allow some tolerance for haversine vs euclidean approximation
        expect(Math.abs(r.distance_km - approxKm)).toBeLessThan(0.5);
      }
    });
  });

  describe("outlier-inflated bbox handling", () => {
    /**
     * When a system has an outlier point (e.g., one Montreal station in a
     * Swiss bike-share), the bbox becomes enormous. The routing should:
     * 1. Ignore giant bboxes (>40° span) for containment routing
     * 2. Fall back to nearest centroid, finding the right local box
     *
     * This tests the Portsmouth NH bug where queries were routing to
     * Seattle/Doha instead of Boston due to outlier-inflated bboxes.
     */
    function buildOutlierTestEnv() {
      // Box A: Boston area (sensible, small bbox)
      const bostonPoints = [
        { lat: 42.36, lon: -71.06, id: "b1", system_id: "bluebikes", name: "Boston Central", type: "station" as const },
        { lat: 42.37, lon: -71.05, id: "b2", system_id: "bluebikes", name: "Boston North", type: "station" as const },
      ];

      // Box B: Swiss system with one outlier in Montreal (creates giant bbox)
      // Main cluster in Switzerland, one point in Montreal
      const swissPoints = [
        { lat: 46.95, lon: 7.45, id: "s1", system_id: "swiss_bikes", name: "Bern Station", type: "station" as const },
        { lat: 47.05, lon: 7.55, id: "s2", system_id: "swiss_bikes", name: "Bern North", type: "station" as const },
        // Outlier: one "car" listed in Montreal (real bug from sharedmobility.ch)
        { lat: 45.39, lon: -73.55, id: "s3", system_id: "swiss_bikes", name: "Montreal Outlier", type: "station" as const },
      ];

      // Manually construct boxes to simulate outlier-inflated bbox
      const boxesInput = [
        {
          boxId: "box-boston",
          points: bostonPoints,
          bbox: { minLat: 42.35, maxLat: 42.40, minLon: -71.10, maxLon: -71.00 },
          center: computeCentroid(bostonPoints),
          systems: ["bluebikes"],
        },
        {
          boxId: "box-swiss-outlier",
          points: swissPoints,
          // Giant bbox spanning from Montreal (-73.55) to Switzerland (7.55) = 81° lon span
          bbox: { minLat: 45.0, maxLat: 48.0, minLon: -74.0, maxLon: 8.0 },
          // Centroid is still near Switzerland (weighted by 2 Swiss + 1 Montreal)
          center: computeCentroid(swissPoints),
          systems: ["swiss_bikes"],
        },
      ];

      const tiles = new Map<string, ArrayBuffer>();
      tiles.set("box-boston", buildTile(bostonPoints));
      tiles.set("box-swiss-outlier", buildTile(swissPoints));
      const boxIndex = parseBoxIndex(buildBoxIndex(boxesInput));

      return { boxIndex, tiles, bostonPoints, swissPoints };
    }

    it("routes to nearest centroid when query is only inside outlier-inflated box", async () => {
      const { boxIndex, tiles } = buildOutlierTestEnv();

      // Portsmouth NH: 43.36, -71.07
      // - Outside box-boston bbox (maxLat 42.40)
      // - Inside box-swiss-outlier bbox (giant, spans -74 to +8 lon)
      // Should fall back to nearest centroid = box-boston
      const results = await queryNearest(43.36, -71.07, 1, boxIndex, makeLoadTile(tiles));

      expect(results).toHaveLength(1);
      expect(results[0]!.system_id).toBe("bluebikes");
      expect(results[0]!.distance_km).toBeLessThan(200); // ~100km, not 5000km to Switzerland
    });

    it("still routes correctly when query is inside a sensible bbox", async () => {
      const { boxIndex, tiles } = buildOutlierTestEnv();

      // Query right in Boston (inside box-boston bbox)
      const results = await queryNearest(42.36, -71.06, 1, boxIndex, makeLoadTile(tiles));

      expect(results).toHaveLength(1);
      expect(results[0]!.system_id).toBe("bluebikes");
      expect(results[0]!.distance_km).toBeLessThan(1);
    });

    it("finds the Swiss system when querying near Switzerland", async () => {
      const { boxIndex, tiles } = buildOutlierTestEnv();

      // Query near Bern, Switzerland
      const results = await queryNearest(47.0, 7.5, 2, boxIndex, makeLoadTile(tiles));

      expect(results.length).toBeGreaterThan(0);
      expect(results[0]!.system_id).toBe("swiss_bikes");
      expect(results[0]!.distance_km).toBeLessThan(20);
    });
  });
});
