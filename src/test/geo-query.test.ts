import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { SystemStationData, TileManifest } from "../types/gbfs.js";
import { extractPoints, assignPointsToTiles, buildTile, buildManifest } from "../lib/geo-tile.js";
import { queryNearest } from "../lib/geo-query.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(__dirname, "fixtures");

function loadJsonFixture<T>(name: string): T {
  return JSON.parse(readFileSync(resolve(FIXTURES, name), "utf-8")) as T;
}

const stationData = loadJsonFixture<SystemStationData>("station-data-geo.json");

/**
 * Build a tile map and binary tiles from station data for use in tests.
 */
function buildTestTiles(splitThreshold = 2000) {
  const points = extractPoints(stationData);
  const tileMap = assignPointsToTiles(points, splitThreshold);
  const manifest = buildManifest(tileMap);

  // Build binary tiles
  const tiles = new Map<string, ArrayBuffer>();
  for (const [key, pts] of tileMap.entries()) {
    if (pts.length > 0) {
      tiles.set(key, buildTile(pts));
    }
  }

  return { manifest, tiles, points };
}

/**
 * Create a loadTile function that reads from our in-memory tile map.
 */
function makeLoadTile(tiles: Map<string, ArrayBuffer>) {
  return async (key: string): Promise<ArrayBuffer | null> => {
    return tiles.get(key) ?? null;
  };
}

describe("queryNearest", () => {
  describe("basic queries", () => {
    it("finds the nearest point to a query location", async () => {
      const { manifest, tiles } = buildTestTiles();
      // Query near Hôtel de Ville (48.8566, 2.3522) — should find it as closest
      const results = await queryNearest(48.8566, 2.3522, 1, manifest, makeLoadTile(tiles));
      expect(results).toHaveLength(1);
      expect(results[0]!.distance_km).toBeCloseTo(0, 0);
      // Should be Hôtel de Ville or very close point
      expect(results[0]!.point.system_id).toBe("test_paris");
    });

    it("finds k=5 nearest points", async () => {
      const { manifest, tiles } = buildTestTiles();
      const results = await queryNearest(48.8566, 2.3522, 5, manifest, makeLoadTile(tiles));
      expect(results).toHaveLength(5);
      // Results should be sorted by distance
      for (let i = 1; i < results.length; i++) {
        expect(results[i]!.distance_km).toBeGreaterThanOrEqual(
          results[i - 1]!.distance_km,
        );
      }
    });

    it("returns all 9 points when k=9", async () => {
      const { manifest, tiles } = buildTestTiles();
      const results = await queryNearest(48.8566, 2.3522, 9, manifest, makeLoadTile(tiles));
      expect(results).toHaveLength(9);
    });

    it("returns all available points when k exceeds total", async () => {
      const { manifest, tiles } = buildTestTiles();
      const results = await queryNearest(48.8566, 2.3522, 100, manifest, makeLoadTile(tiles));
      // Should return all 9 points, not error
      expect(results).toHaveLength(9);
    });

    it("returns results sorted by distance", async () => {
      const { manifest, tiles } = buildTestTiles();
      const results = await queryNearest(48.8566, 2.3522, 9, manifest, makeLoadTile(tiles));
      for (let i = 1; i < results.length; i++) {
        expect(results[i]!.distance_km).toBeGreaterThanOrEqual(
          results[i - 1]!.distance_km,
        );
      }
    });
  });

  describe("result content", () => {
    it("includes point metadata in results", async () => {
      const { manifest, tiles } = buildTestTiles();
      const results = await queryNearest(48.8566, 2.3522, 9, manifest, makeLoadTile(tiles));
      // Find a specific station in results
      const chatelet = results.find((r) => r.point.id === "paris-001");
      expect(chatelet).toBeDefined();
      expect(chatelet!.point.name).toBe("Châtelet");
      expect(chatelet!.point.system_id).toBe("test_paris");
      expect(chatelet!.point.type).toBe("station");
    });

    it("includes both stations and vehicles in results", async () => {
      const { manifest, tiles } = buildTestTiles();
      const results = await queryNearest(48.8566, 2.3522, 9, manifest, makeLoadTile(tiles));
      const types = new Set(results.map((r) => r.point.type));
      expect(types.has("station")).toBe(true);
      expect(types.has("vehicle")).toBe(true);
    });

    it("includes tile_key in each result", async () => {
      const { manifest, tiles } = buildTestTiles();
      const results = await queryNearest(48.8566, 2.3522, 3, manifest, makeLoadTile(tiles));
      for (const r of results) {
        expect(r.tile_key).toBeTruthy();
        expect(typeof r.tile_key).toBe("string");
      }
    });

    it("reports distances in kilometers", async () => {
      const { manifest, tiles } = buildTestTiles();
      // Query from exact location of Hôtel de Ville
      const results = await queryNearest(48.8566, 2.3522, 1, manifest, makeLoadTile(tiles));
      // Closest should be very near (within 0.1 km)
      expect(results[0]!.distance_km).toBeLessThan(0.1);
    });

    it("reports reasonable distances for nearby points", async () => {
      const { manifest, tiles } = buildTestTiles();
      const results = await queryNearest(48.8566, 2.3522, 9, manifest, makeLoadTile(tiles));
      // All Paris points are within ~3km of each other
      for (const r of results) {
        expect(r.distance_km).toBeLessThan(3);
      }
    });
  });

  describe("edge cases", () => {
    it("handles query at null island (0, 0) far from all data", async () => {
      const { manifest, tiles } = buildTestTiles();
      const results = await queryNearest(0, 0, 5, manifest, makeLoadTile(tiles));
      // May return empty or far-away results depending on neighbor tile existence
      // All results should be very far away (Paris is ~5500km from null island)
      for (const r of results) {
        expect(r.distance_km).toBeGreaterThan(1000);
      }
    });

    it("returns empty array when no tiles exist for the query area", async () => {
      // Build with only Paris data but query from middle of Pacific
      const { manifest, tiles } = buildTestTiles();
      const results = await queryNearest(0, -170, 5, manifest, makeLoadTile(tiles));
      // Should return empty since no tiles exist anywhere near there and
      // neighbor tiles won't have data either
      expect(results).toHaveLength(0);
    });

    it("handles k=0 gracefully", async () => {
      const { manifest, tiles } = buildTestTiles();
      const results = await queryNearest(48.8566, 2.3522, 0, manifest, makeLoadTile(tiles));
      expect(results).toHaveLength(0);
    });

    it("handles loadTile returning null (tile not found)", async () => {
      const { manifest } = buildTestTiles();
      // loadTile always returns null
      const loadTile = async (): Promise<ArrayBuffer | null> => null;
      const results = await queryNearest(48.8566, 2.3522, 5, manifest, loadTile);
      expect(results).toHaveLength(0);
    });

    it("works with split tiles (geohash-5 precision)", async () => {
      // Force split with low threshold
      const { manifest, tiles } = buildTestTiles(3);
      const results = await queryNearest(48.8566, 2.3522, 5, manifest, makeLoadTile(tiles));
      // Should still find points despite tile splitting
      expect(results.length).toBeGreaterThan(0);
      expect(results.length).toBeLessThanOrEqual(9);
    });
  });

  describe("multi-tile queries", () => {
    it("merges results from multiple tiles correctly", async () => {
      // Build tiles with points in different geohash cells
      const parisPoint = { lat: 48.8566, lon: 2.3522, id: "p1", system_id: "sys_a", name: "Paris", type: "station" as const, capacity: 10 };
      const nycPoint = { lat: 40.7128, lon: -74.006, id: "n1", system_id: "sys_b", name: "NYC", type: "station" as const, capacity: 20 };
      const dublinPoint = { lat: 53.3498, lon: -6.2603, id: "d1", system_id: "sys_c", name: "Dublin", type: "station" as const, capacity: 15 };

      const points = [parisPoint, nycPoint, dublinPoint];
      const tileMap = assignPointsToTiles(points);
      const manifest = buildManifest(tileMap);
      const tiles = new Map<string, ArrayBuffer>();
      for (const [key, pts] of tileMap.entries()) {
        tiles.set(key, buildTile(pts));
      }

      // Query from Paris — should find Paris first, then others may or may not appear
      // depending on neighbor tile logic
      const results = await queryNearest(48.8566, 2.3522, 3, manifest, makeLoadTile(tiles));
      expect(results.length).toBeGreaterThan(0);
      expect(results[0]!.point.id).toBe("p1");
      expect(results[0]!.distance_km).toBeLessThan(0.01);
    });

    it("tracks which tile each result came from", async () => {
      const { manifest, tiles } = buildTestTiles(3); // force split
      const results = await queryNearest(48.8566, 2.3522, 9, manifest, makeLoadTile(tiles));
      for (const r of results) {
        // tile_key should be a valid key in the manifest
        const entry = manifest.tiles[r.tile_key];
        expect(entry).toBeDefined();
      }
    });
  });

  describe("city zone queries", () => {
    /**
     * Build a v2 manifest with a city zone containing all Paris test points,
     * plus a separate geohash tile for a NYC point.
     */
    function buildCityZoneTiles() {
      const points = extractPoints(stationData);
      // Build one city tile with all Paris points
      const cityTileBuffer = buildTile(points);
      const tiles = new Map<string, ArrayBuffer>();
      tiles.set("city:paris", cityTileBuffer);

      // Also build a regular geohash tile with a NYC point
      const nycPoint = {
        lat: 40.7128,
        lon: -74.006,
        id: "nyc-1",
        system_id: "nyc_bikes",
        name: "Times Square",
        type: "station" as const,
        capacity: 50,
      };
      tiles.set("dr5r", buildTile([nycPoint]));

      const manifest: TileManifest = {
        version: 2,
        built_at: "2026-02-02T00:00:00.000Z",
        total_points: 10,
        total_tiles: 2,
        cities: {
          "city:paris": {
            label: "Paris",
            bbox: { minLat: 48.84, maxLat: 48.88, minLon: 2.33, maxLon: 2.38 },
            count: 9,
            gh4Cells: ["u09t", "u09w"],
          },
        },
        tiles: {
          dr5r: { count: 1 },
        },
      };

      return { manifest, tiles };
    }

    it("finds results from a city zone tile", async () => {
      const { manifest, tiles } = buildCityZoneTiles();
      const results = await queryNearest(
        48.8566, 2.3522, 5,
        manifest, makeLoadTile(tiles),
      );
      expect(results.length).toBeGreaterThan(0);
      expect(results[0]!.tile_key).toBe("city:paris");
      expect(results[0]!.point.system_id).toBe("test_paris");
    });

    it("returns all city zone points when k is large", async () => {
      const { manifest, tiles } = buildCityZoneTiles();
      const results = await queryNearest(
        48.8566, 2.3522, 9,
        manifest, makeLoadTile(tiles),
      );
      expect(results).toHaveLength(9);
      // All should come from the city tile
      for (const r of results) {
        expect(r.tile_key).toBe("city:paris");
      }
    });

    it("falls back to geohash tiles when outside all cities", async () => {
      const { manifest, tiles } = buildCityZoneTiles();
      // Query from NYC
      const results = await queryNearest(
        40.7128, -74.006, 1,
        manifest, makeLoadTile(tiles),
      );
      expect(results.length).toBeGreaterThan(0);
      expect(results[0]!.tile_key).toBe("dr5r");
      expect(results[0]!.point.id).toBe("nyc-1");
    });

    it("works with a v1 manifest (no cities field)", async () => {
      const { manifest, tiles } = buildTestTiles();
      // v1 manifests don't have cities — should work as before
      expect(manifest.version).toBe(1);
      expect(manifest.cities).toBeUndefined();
      const results = await queryNearest(
        48.8566, 2.3522, 5,
        manifest, makeLoadTile(tiles),
      );
      expect(results.length).toBeGreaterThan(0);
    });
  });
});
