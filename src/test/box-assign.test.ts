import { describe, it, expect } from "vitest";
import {
  assignPointsToBoxes,
  computeBoxBbox,
  computeCentroid,
  haversineKm,
} from "../lib/box-assign.js";
import type { StationPoint } from "../types/gbfs.js";

function makePoint(
  lat: number,
  lon: number,
  id: string,
  systemId: string,
): StationPoint {
  return { lat, lon, id, system_id: systemId, name: id, type: "station" };
}

describe("haversineKm", () => {
  it("returns 0 for the same point", () => {
    expect(haversineKm(48.8566, 2.3522, 48.8566, 2.3522)).toBe(0);
  });

  it("returns correct distance for Paris to London (~340km)", () => {
    const dist = haversineKm(48.8566, 2.3522, 51.5074, -0.1278);
    expect(dist).toBeGreaterThan(330);
    expect(dist).toBeLessThan(350);
  });

  it("returns correct distance for short distances (~1km)", () => {
    // ~1km north of a point is ~0.009 degrees latitude
    const dist = haversineKm(48.8566, 2.3522, 48.8656, 2.3522);
    expect(dist).toBeGreaterThan(0.9);
    expect(dist).toBeLessThan(1.1);
  });
});

describe("computeCentroid", () => {
  it("returns 0,0 for empty array", () => {
    const c = computeCentroid([]);
    expect(c.lat).toBe(0);
    expect(c.lon).toBe(0);
  });

  it("returns the point itself for single point", () => {
    const c = computeCentroid([{ lat: 48.8566, lon: 2.3522 }]);
    expect(c.lat).toBe(48.8566);
    expect(c.lon).toBe(2.3522);
  });

  it("computes the average for multiple points", () => {
    const c = computeCentroid([
      { lat: 0, lon: 0 },
      { lat: 10, lon: 10 },
    ]);
    expect(c.lat).toBe(5);
    expect(c.lon).toBe(5);
  });
});

describe("computeBoxBbox", () => {
  it("returns zeros for empty array", () => {
    const bbox = computeBoxBbox([]);
    expect(bbox.minLat).toBe(0);
    expect(bbox.maxLat).toBe(0);
  });

  it("expands around a single point with minimum padding", () => {
    const bbox = computeBoxBbox([{ lat: 48.8566, lon: 2.3522 }]);
    // Single point: span is 0, so minimum pad of 0.01 is used
    expect(bbox.minLat).toBeLessThan(48.8566);
    expect(bbox.maxLat).toBeGreaterThan(48.8566);
    expect(bbox.minLon).toBeLessThan(2.3522);
    expect(bbox.maxLon).toBeGreaterThan(2.3522);
  });

  it("applies fractional expansion to spread-out points", () => {
    const bbox = computeBoxBbox([
      { lat: 40, lon: -74 },
      { lat: 50, lon: -64 },
    ], 0.1);
    // lat span = 10, expand = 1 on each side
    expect(bbox.minLat).toBeCloseTo(39, 0);
    expect(bbox.maxLat).toBeCloseTo(51, 0);
    // lon span = 10, expand = 1 on each side
    expect(bbox.minLon).toBeCloseTo(-75, 0);
    expect(bbox.maxLon).toBeCloseTo(-63, 0);
  });

  it("clamps to valid lat/lon range", () => {
    const bbox = computeBoxBbox([
      { lat: 89.5, lon: 179.5 },
      { lat: 89.9, lon: 179.9 },
    ], 0.5);
    expect(bbox.maxLat).toBeLessThanOrEqual(90);
    expect(bbox.maxLon).toBeLessThanOrEqual(180);
  });
});

describe("assignPointsToBoxes", () => {
  it("returns empty array for no points", () => {
    expect(assignPointsToBoxes([])).toHaveLength(0);
  });

  it("assigns a single small system to one box", () => {
    const points = [
      makePoint(48.8566, 2.3522, "p1", "paris"),
      makePoint(48.8570, 2.3530, "p2", "paris"),
    ];
    const boxes = assignPointsToBoxes(points, 5000);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]!.points).toHaveLength(2);
    expect(boxes[0]!.systems).toEqual(["paris"]);
    expect(boxes[0]!.boxId).toBe("box-001");
  });

  it("keeps all points from one system_id in the same box when small", () => {
    const points = Array.from({ length: 100 }, (_, i) =>
      makePoint(48.85 + i * 0.001, 2.35 + i * 0.001, `p${i}`, "paris"),
    );
    const boxes = assignPointsToBoxes(points, 5000);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]!.points).toHaveLength(100);
  });

  it("splits a large system into multiple boxes", () => {
    const points = Array.from({ length: 200 }, (_, i) =>
      makePoint(48 + i * 0.01, 2 + i * 0.01, `p${i}`, "big_system"),
    );
    const boxes = assignPointsToBoxes(points, 50);
    expect(boxes.length).toBeGreaterThan(1);
    // All points should be accounted for
    const totalPoints = boxes.reduce((sum, b) => sum + b.points.length, 0);
    expect(totalPoints).toBe(200);
  });

  it("merges small neighboring systems into shared boxes", () => {
    // Two tiny systems in the same city
    const points = [
      makePoint(48.8566, 2.3522, "a1", "system_a"),
      makePoint(48.8570, 2.3530, "b1", "system_b"),
    ];
    const boxes = assignPointsToBoxes(points, 5000);
    // Should be merged into one box since both are small
    expect(boxes).toHaveLength(1);
    expect(boxes[0]!.systems).toContain("system_a");
    expect(boxes[0]!.systems).toContain("system_b");
  });

  it("does not merge geographically distant systems", () => {
    // Paris and Tokyo
    const points = [
      makePoint(48.8566, 2.3522, "p1", "paris"),
      makePoint(35.6762, 139.6503, "t1", "tokyo"),
    ];
    const boxes = assignPointsToBoxes(points, 5000);
    // Should be separate boxes due to distance cap
    expect(boxes).toHaveLength(2);
  });

  it("every point appears in exactly one box", () => {
    const points = Array.from({ length: 300 }, (_, i) => {
      const systemId = i < 100 ? "sys_a" : i < 200 ? "sys_b" : "sys_c";
      return makePoint(40 + i * 0.01, -74 + i * 0.01, `p${i}`, systemId);
    });
    const boxes = assignPointsToBoxes(points, 100);
    const allIds = new Set<string>();
    for (const box of boxes) {
      for (const p of box.points) {
        expect(allIds.has(p.id)).toBe(false);
        allIds.add(p.id);
      }
    }
    expect(allIds.size).toBe(300);
  });

  it("produces boxes with valid bboxes", () => {
    const points = [
      makePoint(48.8566, 2.3522, "p1", "sys"),
      makePoint(40.7128, -74.006, "n1", "sys2"),
    ];
    const boxes = assignPointsToBoxes(points, 5000);
    for (const box of boxes) {
      expect(box.bbox.minLat).toBeLessThanOrEqual(box.bbox.maxLat);
      expect(box.bbox.minLon).toBeLessThanOrEqual(box.bbox.maxLon);
    }
  });

  it("assigns sequential box IDs", () => {
    const points = [
      makePoint(48.8566, 2.3522, "p1", "paris"),
      makePoint(35.6762, 139.6503, "t1", "tokyo"),
      makePoint(40.7128, -74.006, "n1", "nyc"),
    ];
    const boxes = assignPointsToBoxes(points, 5000);
    const ids = boxes.map((b) => b.boxId).sort();
    expect(ids[0]).toBe("box-001");
    if (ids.length > 1) expect(ids[1]).toBe("box-002");
    if (ids.length > 2) expect(ids[2]).toBe("box-003");
  });
});
