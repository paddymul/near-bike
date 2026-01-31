import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  fetchAvailability,
  stationDataToAvailabilityInput,
} from "../lib/fetch-availability.js";
import type { SystemStationData } from "../types/gbfs.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(__dirname, "fixtures");

function loadFixture(name: string): string {
  return readFileSync(resolve(FIXTURES, name), "utf-8");
}

function loadJsonFixture<T>(name: string): T {
  return JSON.parse(loadFixture(name)) as T;
}

const stationStatusUpdated = loadFixture("station-status-updated.json");
const freeBikeStatusUpdated = loadFixture("free-bike-status-updated.json");

const stationDataV2 = loadJsonFixture<SystemStationData>("station-data-v2.json");
const stationDataV3 = loadJsonFixture<SystemStationData>("station-data-v3.json");
const stationDataNone = loadJsonFixture<SystemStationData>("station-data-no-discovery.json");

/**
 * Build a mock fetch that maps URLs to fixture responses.
 * Any URL not in the map returns a 404.
 */
function mockFetch(
  urlMap: Record<string, string>,
): typeof globalThis.fetch {
  return async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    const body = urlMap[url];
    if (body !== undefined) {
      return new Response(body, { status: 200, statusText: "OK" });
    }
    return new Response("Not Found", { status: 404, statusText: "Not Found" });
  };
}

describe("fetchAvailability", () => {
  describe("with v2.x cached discovery", () => {
    it("fetches station_status and free_bike_status from cached feed URLs", async () => {
      const input = stationDataToAvailabilityInput(stationDataV2);
      const result = await fetchAvailability(input, {
        fetch: mockFetch({
          "https://example.com/v2/en/station_status.json": stationStatusUpdated,
          "https://example.com/v2/en/free_bike_status.json": freeBikeStatusUpdated,
        }),
      });

      expect(result.errors).toHaveLength(0);

      // Station status
      expect(result.station_status).not.toBeNull();
      const statuses = result.station_status!.data.stations;
      expect(statuses).toHaveLength(3);
      expect(statuses[0]!.num_bikes_available).toBe(5);
      expect(statuses[0]!.last_reported).toBe(1700003600);

      // Free bikes
      expect(result.free_bike_status).not.toBeNull();
      const bikes = result.free_bike_status!.data.bikes;
      expect(bikes).toHaveLength(3);
      expect(bikes[2]!.bike_id).toBe("bike-x1y2z3");
    });

    it("preserves system metadata from the input", async () => {
      const input = stationDataToAvailabilityInput(stationDataV2);
      const result = await fetchAvailability(input, {
        fetch: mockFetch({
          "https://example.com/v2/en/station_status.json": stationStatusUpdated,
          "https://example.com/v2/en/free_bike_status.json": freeBikeStatusUpdated,
        }),
      });

      expect(result.system.system_id).toBe("test_bikes");
      expect(result.system.name).toBe("Test Bikes");
      expect(result.fetched_at).toBeTruthy();
      const date = new Date(result.fetched_at);
      expect(date.getTime()).not.toBeNaN();
    });

    it("returns updated data different from original", async () => {
      const input = stationDataToAvailabilityInput(stationDataV2);
      const result = await fetchAvailability(input, {
        fetch: mockFetch({
          "https://example.com/v2/en/station_status.json": stationStatusUpdated,
        }),
      });

      // The updated fixture has last_updated: 1700003600 (1 hour later)
      expect(result.station_status!.last_updated).toBe(1700003600);
      // Station-002 now has 20 bikes (was 0 in original)
      const station2 = result.station_status!.data.stations.find(
        (s) => s.station_id === "station-002",
      );
      expect(station2!.num_bikes_available).toBe(20);
      expect(station2!.is_renting).toBe(true);
    });
  });

  describe("with v3.0 cached discovery", () => {
    it("resolves vehicle_status from v3 discovery", async () => {
      const input = stationDataToAvailabilityInput(stationDataV3);
      const result = await fetchAvailability(input, {
        fetch: mockFetch({
          "https://example.com/v3/station_status.json": stationStatusUpdated,
          "https://example.com/v3/vehicle_status.json": freeBikeStatusUpdated,
        }),
      });

      expect(result.errors).toHaveLength(0);
      expect(result.station_status!.data.stations).toHaveLength(3);
      expect(result.free_bike_status!.data.bikes).toHaveLength(3);
    });

    it("works with station_status only (no vehicle_status)", async () => {
      const input = stationDataToAvailabilityInput(stationDataV3);
      const result = await fetchAvailability(input, {
        fetch: mockFetch({
          "https://example.com/v3/station_status.json": stationStatusUpdated,
          // vehicle_status returns 404
        }),
      });

      expect(result.station_status).not.toBeNull();
      expect(result.free_bike_status).toBeNull();
      // One error for the 404 on vehicle_status
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain("404");
    });
  });

  describe("does not re-fetch discovery", () => {
    it("makes no request to the auto_discovery_url", async () => {
      const requestedUrls: string[] = [];
      const trackingFetch: typeof globalThis.fetch = async (
        input: string | URL | Request,
      ) => {
        const url = typeof input === "string" ? input : input.toString();
        requestedUrls.push(url);
        if (url.includes("station_status")) {
          return new Response(stationStatusUpdated, { status: 200 });
        }
        if (url.includes("free_bike_status")) {
          return new Response(freeBikeStatusUpdated, { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      };

      const input = stationDataToAvailabilityInput(stationDataV2);
      await fetchAvailability(input, { fetch: trackingFetch });

      // Should NOT have hit the discovery URL
      expect(requestedUrls).not.toContain("https://example.com/gbfs.json");
      // Should have hit status URLs
      expect(requestedUrls).toContain(
        "https://example.com/v2/en/station_status.json",
      );
      expect(requestedUrls).toContain(
        "https://example.com/v2/en/free_bike_status.json",
      );
      // Should only be 2 requests total
      expect(requestedUrls).toHaveLength(2);
    });
  });

  describe("error handling", () => {
    it("returns error when discovery is null", async () => {
      const input = stationDataToAvailabilityInput(stationDataNone);
      const result = await fetchAvailability(input, {
        fetch: mockFetch({}),
      });

      expect(result.station_status).toBeNull();
      expect(result.free_bike_status).toBeNull();
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain("No discovery data");
    });

    it("records errors for feed failures", async () => {
      const input = stationDataToAvailabilityInput(stationDataV2);
      const result = await fetchAvailability(input, {
        fetch: mockFetch({}), // all 404s
      });

      expect(result.station_status).toBeNull();
      expect(result.free_bike_status).toBeNull();
      expect(result.errors).toHaveLength(2);
    });

    it("records error when fetch throws (network failure)", async () => {
      const input = stationDataToAvailabilityInput(stationDataV2);
      const result = await fetchAvailability(input, {
        fetch: async () => {
          throw new Error("connection refused");
        },
      });

      expect(result.station_status).toBeNull();
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors[0]).toContain("connection refused");
    });

    it("returns partial results when one feed fails", async () => {
      const input = stationDataToAvailabilityInput(stationDataV2);
      const result = await fetchAvailability(input, {
        fetch: mockFetch({
          // station_status succeeds, free_bike_status 404s
          "https://example.com/v2/en/station_status.json": stationStatusUpdated,
        }),
      });

      expect(result.station_status).not.toBeNull();
      expect(result.station_status!.data.stations).toHaveLength(3);
      expect(result.free_bike_status).toBeNull();
      expect(result.errors).toHaveLength(1);
    });
  });

  describe("stationDataToAvailabilityInput", () => {
    it("extracts system and discovery from station data", () => {
      const input = stationDataToAvailabilityInput(stationDataV2);
      expect(input.system.system_id).toBe("test_bikes");
      expect(input.discovery).not.toBeNull();
      expect(input.discovery!.version).toBe("2.3");
    });

    it("passes through null discovery", () => {
      const input = stationDataToAvailabilityInput(stationDataNone);
      expect(input.system.system_id).toBe("dead_system");
      expect(input.discovery).toBeNull();
    });
  });
});
