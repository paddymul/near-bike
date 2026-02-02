import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { SystemStationData } from "../types/gbfs.js";
import {
  extractPoints,
  assignPointsToTiles,
  buildTile,
  parseTile,
  buildManifest,
} from "../lib/geo-tile.js";
import { encodeGeohash } from "../lib/geohash.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(__dirname, "fixtures");

function loadJsonFixture<T>(name: string): T {
  return JSON.parse(readFileSync(resolve(FIXTURES, name), "utf-8")) as T;
}

const stationData = loadJsonFixture<SystemStationData>("station-data-geo.json");

describe("extractPoints", () => {
  it("extracts stations as points with type 'station'", () => {
    const points = extractPoints(stationData);
    const stations = points.filter((p) => p.type === "station");
    expect(stations).toHaveLength(6);
    expect(stations[0]!.id).toBe("paris-001");
    expect(stations[0]!.system_id).toBe("test_paris");
    expect(stations[0]!.name).toBe("Châtelet");
    expect(stations[0]!.lat).toBe(48.8584);
    expect(stations[0]!.lon).toBe(2.3478);
    expect(stations[0]!.capacity).toBe(34);
    expect(stations[0]!.type).toBe("station");
  });

  it("extracts free bikes as points with type 'vehicle'", () => {
    const points = extractPoints(stationData);
    const vehicles = points.filter((p) => p.type === "vehicle");
    expect(vehicles).toHaveLength(3);
    expect(vehicles[0]!.id).toBe("scooter-x1");
    expect(vehicles[0]!.system_id).toBe("test_paris");
    expect(vehicles[0]!.name).toBe("scooter-x1");
    expect(vehicles[0]!.lat).toBe(48.857);
    expect(vehicles[0]!.lon).toBe(2.351);
    expect(vehicles[0]!.type).toBe("vehicle");
    expect(vehicles[0]!.capacity).toBeUndefined();
  });

  it("returns total of 9 points (6 stations + 3 vehicles)", () => {
    const points = extractPoints(stationData);
    expect(points).toHaveLength(9);
  });

  it("returns empty array when station_information is null", () => {
    const noData: SystemStationData = {
      ...stationData,
      station_information: null,
      free_bike_status: null,
    };
    const points = extractPoints(noData);
    expect(points).toHaveLength(0);
  });

  it("handles station data with only stations (no free bikes)", () => {
    const stationsOnly: SystemStationData = {
      ...stationData,
      free_bike_status: null,
    };
    const points = extractPoints(stationsOnly);
    expect(points).toHaveLength(6);
    expect(points.every((p) => p.type === "station")).toBe(true);
  });

  it("handles station data with only free bikes (no stations)", () => {
    const bikesOnly: SystemStationData = {
      ...stationData,
      station_information: null,
    };
    const points = extractPoints(bikesOnly);
    expect(points).toHaveLength(3);
    expect(points.every((p) => p.type === "vehicle")).toBe(true);
  });
});

describe("assignPointsToTiles", () => {
  it("assigns all points to geohash-4 tiles by default", () => {
    const points = extractPoints(stationData);
    const tileMap = assignPointsToTiles(points);
    // All 9 points are in Paris, likely same geohash-4 cell
    let totalPoints = 0;
    for (const pts of tileMap.values()) {
      totalPoints += pts.length;
    }
    expect(totalPoints).toBe(9);
    // All should be in a u09t* tile
    for (const key of tileMap.keys()) {
      expect(key.startsWith("u09")).toBe(true);
    }
  });

  it("splits tiles that exceed the threshold into geohash-5", () => {
    const points = extractPoints(stationData);
    // Set threshold to 5 so the u09t cell (8 points) gets split to gh5.
    // paris-006 is in u09w (1 point) and stays at gh4.
    const tileMap = assignPointsToTiles(points, 5);
    // The dense cell u09t should be split — its points appear at gh5 keys
    const hasGh5 = [...tileMap.keys()].some((k) => k.length === 5);
    expect(hasGh5).toBe(true);
    // u09t itself should NOT be in the map (it was split)
    expect(tileMap.has("u09t")).toBe(false);
    // u09w (1 point) should still be at gh4
    expect(tileMap.has("u09w")).toBe(true);
    expect(tileMap.get("u09w")).toHaveLength(1);
    // Total points should still be 9
    let totalPoints = 0;
    for (const pts of tileMap.values()) {
      totalPoints += pts.length;
    }
    expect(totalPoints).toBe(9);
  });

  it("keeps tiles under threshold at geohash-4 precision", () => {
    const points = extractPoints(stationData);
    // Set threshold high so nothing splits
    const tileMap = assignPointsToTiles(points, 10000);
    for (const key of tileMap.keys()) {
      expect(key.length).toBe(4);
    }
  });

  it("handles empty points array", () => {
    const tileMap = assignPointsToTiles([]);
    expect(tileMap.size).toBe(0);
  });

  it("handles points from different geohash-4 cells", () => {
    const points = [
      // Paris
      { lat: 48.8566, lon: 2.3522, id: "p1", system_id: "sys", name: "Paris", type: "station" as const },
      // New York
      { lat: 40.7128, lon: -74.006, id: "n1", system_id: "sys", name: "NYC", type: "station" as const },
      // Tokyo
      { lat: 35.6762, lon: 139.6503, id: "t1", system_id: "sys", name: "Tokyo", type: "station" as const },
    ];
    const tileMap = assignPointsToTiles(points);
    // Should produce 3 separate tiles (different gh4 cells)
    expect(tileMap.size).toBe(3);
    expect(tileMap.has("u09t")).toBe(true);
    expect(tileMap.has("dr5r")).toBe(true);
    expect(tileMap.has("xn76")).toBe(true);
  });
});

describe("buildTile / parseTile", () => {
  it("round-trips: build → parse preserves point count", () => {
    const points = extractPoints(stationData);
    const buffer = buildTile(points);
    const { metadata } = parseTile(buffer);
    expect(metadata).toHaveLength(9);
  });

  it("round-trips: build → parse preserves metadata fields", () => {
    const points = extractPoints(stationData);
    const buffer = buildTile(points);
    const { metadata } = parseTile(buffer);
    // First station
    const chatelet = metadata.find((m) => m.id === "paris-001");
    expect(chatelet).toBeDefined();
    expect(chatelet!.sys).toBe("test_paris");
    expect(chatelet!.name).toBe("Châtelet");
    expect(chatelet!.cap).toBe(34);
    // A vehicle should not have capacity
    const scooter = metadata.find((m) => m.id === "scooter-x1");
    expect(scooter).toBeDefined();
    expect(scooter!.sys).toBe("test_paris");
    expect(scooter!.cap).toBeUndefined();
  });

  it("round-trips: build → parse creates a working kdbush index", () => {
    const points = extractPoints(stationData);
    const buffer = buildTile(points);
    const { index } = parseTile(buffer);
    expect(index.numItems).toBe(9);
    // Use range query to verify points are indexed
    // All Paris points are within lat 48.85-48.87, lon 2.33-2.37
    const results = index.range(2.33, 48.84, 2.38, 48.88);
    expect(results.length).toBeGreaterThan(0);
    expect(results.length).toBeLessThanOrEqual(9);
  });

  it("header has correct magic bytes and version", () => {
    const points = extractPoints(stationData);
    const buffer = buildTile(points);
    const view = new DataView(buffer);
    expect(view.getUint16(0)).toBe(0x4742); // "GB"
    expect(view.getUint16(2)).toBe(1); // version
    expect(view.getUint32(4)).toBe(9); // point_count
  });

  it("builds a tile from a single point", () => {
    const points = [
      { lat: 0, lon: 0, id: "solo", system_id: "sys", name: "Lonely", type: "station" as const },
    ];
    const buffer = buildTile(points);
    const { index, metadata } = parseTile(buffer);
    expect(index.numItems).toBe(1);
    expect(metadata).toHaveLength(1);
    expect(metadata[0]!.id).toBe("solo");
  });

  it("produces a buffer of reasonable size", () => {
    const points = extractPoints(stationData);
    const buffer = buildTile(points);
    // 12 bytes header + kdbush (~20 bytes/point) + metadata JSON
    // For 9 points: ~12 + ~180 + ~500 = ~700 bytes
    expect(buffer.byteLength).toBeGreaterThan(100);
    expect(buffer.byteLength).toBeLessThan(5000);
  });
});

describe("buildManifest", () => {
  it("builds a manifest from a tile map", () => {
    const points = extractPoints(stationData);
    const tileMap = assignPointsToTiles(points);
    const manifest = buildManifest(tileMap);
    expect(manifest.version).toBe(1);
    expect(manifest.total_points).toBe(9);
    expect(manifest.total_tiles).toBeGreaterThan(0);
    expect(manifest.built_at).toBeTruthy();
  });

  it("records tile counts correctly", () => {
    const points = [
      { lat: 48.8566, lon: 2.3522, id: "p1", system_id: "sys", name: "P1", type: "station" as const },
      { lat: 48.8570, lon: 2.3530, id: "p2", system_id: "sys", name: "P2", type: "station" as const },
      { lat: 40.7128, lon: -74.006, id: "n1", system_id: "sys", name: "N1", type: "station" as const },
    ];
    const tileMap = assignPointsToTiles(points);
    const manifest = buildManifest(tileMap);
    // Paris tile should have 2, NYC tile should have 1
    const parisTile = manifest.tiles["u09t"];
    expect(parisTile).toBeDefined();
    expect(parisTile!.count).toBe(2);
    const nycTile = manifest.tiles["dr5r"];
    expect(nycTile).toBeDefined();
    expect(nycTile!.count).toBe(1);
  });

  it("marks split tiles in the manifest", () => {
    const points = extractPoints(stationData);
    // Force split with threshold = 5
    const tileMap = assignPointsToTiles(points, 5);
    const manifest = buildManifest(tileMap);
    // The parent geohash-4 cell should be marked as split
    const parentKey = encodeGeohash(48.8566, 2.3522, 4);
    const parentEntry = manifest.tiles[parentKey];
    expect(parentEntry).toBeDefined();
    expect(parentEntry!.split).toBe(true);
    // Child tiles should have counts, not split markers
    for (const [key, entry] of Object.entries(manifest.tiles)) {
      if (key.length === 5) {
        expect(entry.count).toBeDefined();
        expect(entry.count).toBeGreaterThan(0);
      }
    }
  });

  it("builds empty manifest from empty tile map", () => {
    const manifest = buildManifest(new Map());
    expect(manifest.total_points).toBe(0);
    expect(manifest.total_tiles).toBe(0);
    expect(Object.keys(manifest.tiles)).toHaveLength(0);
  });
});

describe("buildManifest v2 (with city zones)", () => {
  it("produces a v2 manifest with cities section when city zones are provided", () => {
    const points = extractPoints(stationData);
    const tileMap = assignPointsToTiles(points);
    const cityZones = [
      {
        key: "city:paris",
        label: "Paris",
        gh4Cells: ["u09t", "u09w"],
        bbox: { minLat: 48.8, maxLat: 48.9, minLon: 2.2, maxLon: 2.4 },
        count: 9,
      },
    ];
    const manifest = buildManifest(tileMap, cityZones);
    expect(manifest.version).toBe(2);
    expect(manifest.cities).toBeDefined();
    expect(manifest.cities!["city:paris"]).toBeDefined();
    expect(manifest.cities!["city:paris"]!.label).toBe("Paris");
    expect(manifest.cities!["city:paris"]!.count).toBe(9);
    expect(manifest.cities!["city:paris"]!.gh4Cells).toEqual(["u09t", "u09w"]);
  });

  it("produces a v1 manifest when no city zones are provided", () => {
    const points = extractPoints(stationData);
    const tileMap = assignPointsToTiles(points);
    const manifest = buildManifest(tileMap);
    expect(manifest.version).toBe(1);
    expect(manifest.cities).toBeUndefined();
  });

  it("adds children arrays for remaining split tiles in v2", () => {
    const points = extractPoints(stationData);
    // Low threshold to force gh5 splitting
    const tileMap = assignPointsToTiles(points, 5);
    const manifest = buildManifest(tileMap, []);
    // u09t should have children (it was split)
    const u09tEntry = manifest.tiles["u09t"];
    expect(u09tEntry).toBeDefined();
    if (u09tEntry?.children) {
      expect(Array.isArray(u09tEntry.children)).toBe(true);
      expect(u09tEntry.children.length).toBeGreaterThan(0);
      // All children should be gh5 keys starting with u09t
      for (const child of u09tEntry.children) {
        expect(child.startsWith("u09t")).toBe(true);
        expect(child.length).toBe(5);
      }
    }
  });
});
