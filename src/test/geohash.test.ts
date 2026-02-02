import { describe, it, expect } from "vitest";
import {
  encodeGeohash,
  decodeGeohash,
  geohashNeighbors,
} from "../lib/geohash.js";

describe("geohash", () => {
  describe("encodeGeohash", () => {
    it("encodes Paris (48.8566, 2.3522) at precision 4", () => {
      const hash = encodeGeohash(48.8566, 2.3522, 4);
      expect(hash).toBe("u09t");
    });

    it("encodes Paris at precision 5", () => {
      const hash = encodeGeohash(48.8566, 2.3522, 5);
      expect(hash).toBe("u09tv");
    });

    it("encodes New York (40.7128, -74.0060) at precision 4", () => {
      const hash = encodeGeohash(40.7128, -74.006, 4);
      expect(hash).toBe("dr5r");
    });

    it("encodes Tokyo (35.6762, 139.6503) at precision 4", () => {
      const hash = encodeGeohash(35.6762, 139.6503, 4);
      expect(hash).toBe("xn76");
    });

    it("encodes null island (0, 0) at precision 4", () => {
      const hash = encodeGeohash(0, 0, 4);
      expect(hash).toBe("s000");
    });

    it("encodes south pole (-90, 0) at precision 4", () => {
      const hash = encodeGeohash(-90, 0, 4);
      // South pole should produce a valid 4-char geohash
      expect(hash).toHaveLength(4);
    });

    it("encodes north pole (90, 0) at precision 4", () => {
      const hash = encodeGeohash(90, 0, 4);
      expect(hash).toHaveLength(4);
    });

    it("encodes at precision 1", () => {
      const hash = encodeGeohash(48.8566, 2.3522, 1);
      expect(hash).toBe("u");
    });

    it("encodes near the antimeridian (0, 179.9)", () => {
      const hash = encodeGeohash(0, 179.9, 4);
      expect(hash).toHaveLength(4);
      // Should be in the 'x' or 'z' range
    });

    it("encodes near the antimeridian (0, -179.9)", () => {
      const hash = encodeGeohash(0, -179.9, 4);
      expect(hash).toHaveLength(4);
    });

    it("defaults to precision 4", () => {
      const hash = encodeGeohash(48.8566, 2.3522);
      expect(hash).toHaveLength(4);
      expect(hash).toBe("u09t");
    });
  });

  describe("decodeGeohash", () => {
    it("decodes a geohash to lat/lon center and bounding box", () => {
      const result = decodeGeohash("u09t");
      // Center should be near Paris
      expect(result.lat).toBeCloseTo(48.87, 0);
      expect(result.lon).toBeCloseTo(2.37, 0);
      // Bounding box should contain the center
      expect(result.bbox.minLat).toBeLessThan(result.lat);
      expect(result.bbox.maxLat).toBeGreaterThan(result.lat);
      expect(result.bbox.minLon).toBeLessThan(result.lon);
      expect(result.bbox.maxLon).toBeGreaterThan(result.lon);
    });

    it("round-trips through encode → decode", () => {
      const lat = 48.8566;
      const lon = 2.3522;
      const hash = encodeGeohash(lat, lon, 6);
      const decoded = decodeGeohash(hash);
      // At precision 6, center should be within ~0.01 degrees
      expect(decoded.lat).toBeCloseTo(lat, 2);
      expect(decoded.lon).toBeCloseTo(lon, 2);
    });

    it("decoded bbox of precision-4 spans roughly 0.18° lat × 0.35° lon", () => {
      const result = decodeGeohash("u09t");
      const latSpan = result.bbox.maxLat - result.bbox.minLat;
      const lonSpan = result.bbox.maxLon - result.bbox.minLon;
      // Geohash-4 cells are approximately 0.18° lat × 0.35° lon
      expect(latSpan).toBeCloseTo(0.176, 1);
      expect(lonSpan).toBeCloseTo(0.352, 1);
    });

    it("decodes null island geohash", () => {
      const result = decodeGeohash("s000");
      expect(result.lat).toBeCloseTo(0, 0);
      expect(result.lon).toBeCloseTo(0, 0);
    });
  });

  describe("geohashNeighbors", () => {
    it("returns 8 neighbors for an interior cell", () => {
      const neighbors = geohashNeighbors("u09t");
      expect(neighbors).toHaveLength(8);
      // All neighbors should be 4-character geohashes
      for (const n of neighbors) {
        expect(n).toHaveLength(4);
      }
    });

    it("returns unique neighbors (no duplicates)", () => {
      const neighbors = geohashNeighbors("u09t");
      const unique = new Set(neighbors);
      expect(unique.size).toBe(8);
    });

    it("does not include the cell itself in its neighbors", () => {
      const neighbors = geohashNeighbors("u09t");
      expect(neighbors).not.toContain("u09t");
    });

    it("neighbors of u09t include u09w (north of Paris south)", () => {
      const neighbors = geohashNeighbors("u09t");
      expect(neighbors).toContain("u09w");
    });

    it("returns 8 neighbors for a precision-5 geohash", () => {
      const neighbors = geohashNeighbors("u09tv");
      expect(neighbors).toHaveLength(8);
      for (const n of neighbors) {
        expect(n).toHaveLength(5);
      }
    });

    it("handles edge cells near the antimeridian", () => {
      // Geohash for a point near the antimeridian
      const hash = encodeGeohash(0, 179.9, 4);
      const neighbors = geohashNeighbors(hash);
      expect(neighbors).toHaveLength(8);
      // Should wrap around — all should be valid 4-char geohashes
      for (const n of neighbors) {
        expect(n).toHaveLength(4);
      }
    });

    it("handles cells near the north pole", () => {
      const hash = encodeGeohash(89.9, 0, 4);
      const neighbors = geohashNeighbors(hash);
      // Even at the pole, we should get 8 neighbors
      expect(neighbors).toHaveLength(8);
    });
  });
});
