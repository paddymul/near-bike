import { describe, it, expect } from "vitest";
import {
  computeSystemMeta,
  assignBoxesFromMeta,
  type SystemMeta,
} from "../lib/box-assign-meta.js";
import type { SystemStationData, GbfsSystem } from "../types/gbfs.js";

function makeMeta(
  systemId: string,
  pointCount: number,
  lat: number,
  lon: number,
  spread = 0.1,
): SystemMeta {
  return {
    system_id: systemId,
    point_count: pointCount,
    station_count: pointCount,
    bike_count: 0,
    bbox: {
      minLat: lat - spread,
      maxLat: lat + spread,
      minLon: lon - spread,
      maxLon: lon + spread,
    },
    centroid: { lat, lon },
  };
}

function makeSystem(id: string): GbfsSystem {
  return {
    country_code: "FR",
    name: id,
    location: "Test",
    system_id: id,
    url: "",
    auto_discovery_url: "",
    supported_versions: [],
    auth_info_url: null,
    auth_type: null,
    auth_param_name: null,
  };
}

describe("computeSystemMeta", () => {
  it("returns null for system with no station data", () => {
    const data: SystemStationData = {
      system: makeSystem("empty"),
      fetched_at: "2026-02-02T00:00:00Z",
      discovery: null,
      station_information: null,
      station_status: null,
      free_bike_status: null,
      errors: [],
    };
    expect(computeSystemMeta(data)).toBeNull();
  });

  it("computes metadata from stations", () => {
    const data: SystemStationData = {
      system: makeSystem("paris"),
      fetched_at: "2026-02-02T00:00:00Z",
      discovery: null,
      station_information: {
        last_updated: 0,
        ttl: 0,
        data: {
          stations: [
            { station_id: "s1", name: "A", lat: 48.85, lon: 2.35 },
            { station_id: "s2", name: "B", lat: 48.87, lon: 2.37 },
            { station_id: "s3", name: "C", lat: 48.83, lon: 2.33 },
          ],
        },
      },
      station_status: null,
      free_bike_status: null,
      errors: [],
    };

    const meta = computeSystemMeta(data);
    expect(meta).toBeDefined();
    expect(meta!.system_id).toBe("paris");
    expect(meta!.point_count).toBe(3);
    expect(meta!.station_count).toBe(3);
    expect(meta!.bike_count).toBe(0);
    expect(meta!.bbox.minLat).toBe(48.83);
    expect(meta!.bbox.maxLat).toBe(48.87);
    expect(meta!.bbox.minLon).toBe(2.33);
    expect(meta!.bbox.maxLon).toBe(2.37);
    expect(meta!.centroid.lat).toBeCloseTo(48.85, 2);
    expect(meta!.centroid.lon).toBeCloseTo(2.35, 2);
  });

  it("includes vehicles in point count", () => {
    const data: SystemStationData = {
      system: makeSystem("scooters"),
      fetched_at: "2026-02-02T00:00:00Z",
      discovery: null,
      station_information: null,
      station_status: null,
      free_bike_status: {
        last_updated: 0,
        ttl: 0,
        data: {
          bikes: [
            { bike_id: "b1", lat: 48.85, lon: 2.35, is_reserved: false, is_disabled: false },
            { bike_id: "b2", lat: 48.86, lon: 2.36, is_reserved: false, is_disabled: false },
          ],
        },
      },
      errors: [],
    };

    const meta = computeSystemMeta(data);
    expect(meta).toBeDefined();
    expect(meta!.point_count).toBe(2);
    expect(meta!.station_count).toBe(0);
    expect(meta!.bike_count).toBe(2);
  });

  it("counts stations and bikes separately for mixed system", () => {
    const data: SystemStationData = {
      system: makeSystem("mixed"),
      fetched_at: "2026-02-02T00:00:00Z",
      discovery: null,
      station_information: {
        last_updated: 0,
        ttl: 0,
        data: {
          stations: [
            { station_id: "s1", name: "A", lat: 48.85, lon: 2.35 },
            { station_id: "s2", name: "B", lat: 48.86, lon: 2.36 },
          ],
        },
      },
      station_status: null,
      free_bike_status: {
        last_updated: 0,
        ttl: 0,
        data: {
          bikes: [
            { bike_id: "b1", lat: 48.87, lon: 2.37, is_reserved: false, is_disabled: false },
          ],
        },
      },
      errors: [],
    };

    const meta = computeSystemMeta(data);
    expect(meta).toBeDefined();
    expect(meta!.point_count).toBe(3);
    expect(meta!.station_count).toBe(2);
    expect(meta!.bike_count).toBe(1);
  });
});

describe("assignBoxesFromMeta", () => {
  it("returns empty array for no systems", () => {
    expect(assignBoxesFromMeta([])).toHaveLength(0);
  });

  it("assigns a single small system to one box", () => {
    const metas = [makeMeta("paris", 100, 48.8566, 2.3522)];
    const boxes = assignBoxesFromMeta(metas, 5000);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]!.system_ids).toEqual(["paris"]);
    expect(boxes[0]!.boxId).toBe("box-001");
    expect(boxes[0]!.point_count).toBe(100);
  });

  it("merges small nearby systems", () => {
    const metas = [
      makeMeta("system_a", 50, 48.856, 2.352),
      makeMeta("system_b", 80, 48.860, 2.355),
    ];
    const boxes = assignBoxesFromMeta(metas, 5000);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]!.system_ids).toContain("system_a");
    expect(boxes[0]!.system_ids).toContain("system_b");
    expect(boxes[0]!.point_count).toBe(130);
  });

  it("does not merge geographically distant systems", () => {
    const metas = [
      makeMeta("paris", 50, 48.8566, 2.3522),
      makeMeta("tokyo", 50, 35.6762, 139.6503),
    ];
    const boxes = assignBoxesFromMeta(metas, 5000);
    expect(boxes).toHaveLength(2);
  });

  it("splits large systems into multiple boxes", () => {
    // System with 200 points, target 50
    const meta = makeMeta("big_system", 200, 48.8566, 2.3522, 1.0);
    const boxes = assignBoxesFromMeta([meta], 50);
    expect(boxes.length).toBeGreaterThan(1);

    // Total point count should be preserved
    const totalPts = boxes.reduce((sum, b) => sum + b.point_count, 0);
    expect(totalPts).toBe(200);

    // All boxes should reference the same system
    for (const box of boxes) {
      expect(box.system_ids).toEqual(["big_system"]);
    }
  });

  it("produces valid bboxes for all boxes", () => {
    const metas = [
      makeMeta("paris", 1000, 48.8566, 2.3522),
      makeMeta("nyc", 2000, 40.7128, -74.006),
      makeMeta("tokyo", 1500, 35.6762, 139.6503),
    ];
    const boxes = assignBoxesFromMeta(metas, 5000);
    for (const box of boxes) {
      expect(box.bbox.minLat).toBeLessThanOrEqual(box.bbox.maxLat);
      expect(box.bbox.minLon).toBeLessThanOrEqual(box.bbox.maxLon);
    }
  });

  it("assigns sequential box IDs", () => {
    const metas = [
      makeMeta("paris", 100, 48.8566, 2.3522),
      makeMeta("tokyo", 100, 35.6762, 139.6503),
      makeMeta("nyc", 100, 40.7128, -74.006),
    ];
    const boxes = assignBoxesFromMeta(metas, 5000);
    const ids = boxes.map((b) => b.boxId).sort();
    expect(ids[0]).toBe("box-001");
    if (ids.length > 1) expect(ids[1]).toBe("box-002");
    if (ids.length > 2) expect(ids[2]).toBe("box-003");
  });

  it("does not exceed max box size when merging", () => {
    const maxSize = Math.ceil(100 * 1.3); // 130
    const metas = [
      makeMeta("a", 90, 48.856, 2.352),
      makeMeta("b", 90, 48.857, 2.353), // too big to merge: 90+90=180 > 130
    ];
    const boxes = assignBoxesFromMeta(metas, 100);
    // Each should be its own box since combined exceeds maxSize
    for (const box of boxes) {
      expect(box.point_count).toBeLessThanOrEqual(maxSize);
    }
  });

  it("computes union bbox for merged systems", () => {
    const metas = [
      makeMeta("a", 50, 48.0, 2.0, 0.5),  // bbox: 47.5-48.5, 1.5-2.5
      makeMeta("b", 50, 49.0, 3.0, 0.5),  // bbox: 48.5-49.5, 2.5-3.5
    ];
    const boxes = assignBoxesFromMeta(metas, 5000);
    expect(boxes).toHaveLength(1);
    // Union bbox should cover both (with expansion)
    expect(boxes[0]!.bbox.minLat).toBeLessThan(47.5);
    expect(boxes[0]!.bbox.maxLat).toBeGreaterThan(49.5);
    expect(boxes[0]!.bbox.minLon).toBeLessThan(1.5);
    expect(boxes[0]!.bbox.maxLon).toBeGreaterThan(3.5);
  });
});
