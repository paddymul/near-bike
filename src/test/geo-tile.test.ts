import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { SystemStationData } from "../types/gbfs.js";
import {
  extractPoints,
  buildTile,
  parseTile,
  buildBoxIndex,
  parseBoxIndex,
} from "../lib/geo-tile.js";
import { assignPointsToBoxes } from "../lib/box-assign.js";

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

describe("buildTile / parseTile", () => {
  it("round-trips: build → parse preserves point count", () => {
    const points = extractPoints(stationData);
    const buffer = buildTile(points);
    const { metadata } = parseTile(buffer);
    expect(metadata.points).toHaveLength(9);
  });

  it("round-trips: build → parse preserves metadata fields via string tables", () => {
    const points = extractPoints(stationData);
    const buffer = buildTile(points);
    const { metadata } = parseTile(buffer);
    const { systems, types, points: pts } = metadata;

    // String tables
    expect(systems).toContain("test_paris");
    expect(types).toContain("station");
    expect(types).toContain("vehicle");

    // First station (index 0) — Châtelet
    const chatelet = pts[0]!;
    expect(chatelet.i).toBe(0);
    expect(systems[chatelet.s]).toBe("test_paris");
    expect(chatelet.name).toBe("Châtelet");
    expect(chatelet.cap).toBe(34);

    // A vehicle should not have capacity
    const vehicles = pts.filter((m) => types[m.t] === "vehicle");
    expect(vehicles.length).toBeGreaterThan(0);
    expect(vehicles[0]!.cap).toBeUndefined();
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
    expect(metadata.points).toHaveLength(1);
    expect(metadata.points[0]!.i).toBe(0);
    expect(metadata.systems[metadata.points[0]!.s]).toBe("sys");
    expect(metadata.points[0]!.name).toBe("Lonely");
  });

  it("deduplicates system_id strings in the systems table", () => {
    const points = extractPoints(stationData);
    const buffer = buildTile(points);
    const { metadata } = parseTile(buffer);
    // All 9 points are from "test_paris" — should be a single entry
    expect(metadata.systems).toHaveLength(1);
    expect(metadata.systems[0]).toBe("test_paris");
    // Every point references index 0
    for (const p of metadata.points) {
      expect(p.s).toBe(0);
    }
  });

  it("produces a buffer of reasonable size", () => {
    const points = extractPoints(stationData);
    const buffer = buildTile(points);
    // 12 bytes header + kdbush (~20 bytes/point) + metadata JSON
    // For 9 points: ~12 + ~180 + ~400 = ~600 bytes
    expect(buffer.byteLength).toBeGreaterThan(100);
    expect(buffer.byteLength).toBeLessThan(5000);
  });
});

describe("buildBoxIndex / parseBoxIndex", () => {
  it("round-trips: buildBoxIndex → parseBoxIndex preserves box count", () => {
    const points = extractPoints(stationData);
    const boxes = assignPointsToBoxes(points, 5000);
    const buffer = buildBoxIndex(boxes);
    const { metadata } = parseBoxIndex(buffer);
    expect(metadata).toHaveLength(boxes.length);
  });

  it("preserves box metadata fields", () => {
    const points = extractPoints(stationData);
    const boxes = assignPointsToBoxes(points, 5000);
    const buffer = buildBoxIndex(boxes);
    const { metadata } = parseBoxIndex(buffer);
    const entry = metadata[0]!;
    expect(entry.box).toMatch(/^box-\d{3}$/);
    expect(entry.n).toBeGreaterThan(0);
    expect(entry.bbox).toHaveProperty("minLat");
    expect(entry.bbox).toHaveProperty("maxLat");
    expect(entry.bbox).toHaveProperty("minLon");
    expect(entry.bbox).toHaveProperty("maxLon");
  });

  it("creates a working KDBush index of box centers", () => {
    const points = extractPoints(stationData);
    const boxes = assignPointsToBoxes(points, 5000);
    const buffer = buildBoxIndex(boxes);
    const { index } = parseBoxIndex(buffer);
    expect(index.numItems).toBe(boxes.length);
  });

  it("handles empty boxes array", () => {
    const buffer = buildBoxIndex([]);
    const { index, metadata } = parseBoxIndex(buffer);
    expect(index.numItems).toBe(0);
    expect(metadata).toHaveLength(0);
  });

  it("builds box-index for multiple distant boxes", () => {
    const points = [
      { lat: 48.8566, lon: 2.3522, id: "p1", system_id: "paris", name: "P1", type: "station" as const },
      { lat: 35.6762, lon: 139.6503, id: "t1", system_id: "tokyo", name: "T1", type: "station" as const },
    ];
    const boxes = assignPointsToBoxes(points, 5000);
    const buffer = buildBoxIndex(boxes);
    const { index, metadata } = parseBoxIndex(buffer);
    expect(index.numItems).toBe(boxes.length);
    // Each box should have n=1
    for (const m of metadata) {
      expect(m.n).toBe(1);
    }
  });

  it("uses the same binary format as data tiles (same magic/version)", () => {
    const points = extractPoints(stationData);
    const boxes = assignPointsToBoxes(points, 5000);
    const buffer = buildBoxIndex(boxes);
    const view = new DataView(buffer);
    expect(view.getUint16(0)).toBe(0x4742); // "GB"
    expect(view.getUint16(2)).toBe(1); // version
  });
});
