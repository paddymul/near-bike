import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchStationData } from "../lib/fetch-station-data.js";
import type { GbfsSystem } from "../types/gbfs.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(__dirname, "fixtures");

function loadFixture(name: string): string {
  return readFileSync(resolve(FIXTURES, name), "utf-8");
}

const discoveryV2 = loadFixture("discovery-v2.json");
const discoveryV3 = loadFixture("discovery-v3.json");
const discoveryV3Vehicle = loadFixture("discovery-v3-vehicle-status.json");
const stationInfo = loadFixture("station-information.json");
const stationStatus = loadFixture("station-status.json");
const freeBikeStatus = loadFixture("free-bike-status.json");

/** A minimal test system. */
const testSystem: GbfsSystem = {
  country_code: "US",
  name: "Test Bikes",
  location: "Testville",
  system_id: "test_bikes",
  url: "https://example.com",
  auto_discovery_url: "https://example.com/gbfs.json",
  supported_versions: ["2.3"],
  auth_info_url: null,
  auth_type: null,
  auth_param_name: null,
};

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

describe("fetchStationData", () => {
  describe("with v2.x discovery (language-keyed feeds)", () => {
    it("fetches station info, status, and free bikes", async () => {
      const result = await fetchStationData(testSystem, {
        fetch: mockFetch({
          "https://example.com/gbfs.json": discoveryV2,
          "https://example.com/v2/en/station_information.json": stationInfo,
          "https://example.com/v2/en/station_status.json": stationStatus,
          "https://example.com/v2/en/free_bike_status.json": freeBikeStatus,
        }),
      });

      expect(result.errors).toHaveLength(0);
      expect(result.discovery).not.toBeNull();
      expect(result.discovery!.version).toBe("2.3");

      // Station information
      expect(result.station_information).not.toBeNull();
      const stations = result.station_information!.data.stations;
      expect(stations).toHaveLength(3);
      expect(stations[0]!.station_id).toBe("station-001");
      expect(stations[0]!.name).toBe("Central Park South");
      expect(stations[0]!.lat).toBe(40.7652);
      expect(stations[0]!.lon).toBe(-73.9764);
      expect(stations[0]!.capacity).toBe(30);

      // Station status
      expect(result.station_status).not.toBeNull();
      const statuses = result.station_status!.data.stations;
      expect(statuses).toHaveLength(3);
      expect(statuses[0]!.num_bikes_available).toBe(12);

      // Free bikes
      expect(result.free_bike_status).not.toBeNull();
      const bikes = result.free_bike_status!.data.bikes;
      expect(bikes).toHaveLength(3);
      expect(bikes[0]!.lat).toBe(48.8566);
      expect(bikes[0]!.lon).toBe(2.3522);
    });

    it("includes the system metadata in the result", async () => {
      const result = await fetchStationData(testSystem, {
        fetch: mockFetch({
          "https://example.com/gbfs.json": discoveryV2,
          "https://example.com/v2/en/station_information.json": stationInfo,
          "https://example.com/v2/en/station_status.json": stationStatus,
          "https://example.com/v2/en/free_bike_status.json": freeBikeStatus,
        }),
      });

      expect(result.system.system_id).toBe("test_bikes");
      expect(result.system.name).toBe("Test Bikes");
      expect(result.fetched_at).toBeTruthy();
    });
  });

  describe("with v3.0 discovery (flat feeds array)", () => {
    it("fetches station info and status from v3 layout", async () => {
      const result = await fetchStationData(
        { ...testSystem, supported_versions: ["3.0"] },
        {
          fetch: mockFetch({
            "https://example.com/gbfs.json": discoveryV3,
            "https://example.com/v3/station_information.json": stationInfo,
            "https://example.com/v3/station_status.json": stationStatus,
          }),
        },
      );

      expect(result.errors).toHaveLength(0);
      expect(result.discovery!.version).toBe("3.0");
      expect(result.station_information!.data.stations).toHaveLength(3);
      expect(result.station_status!.data.stations).toHaveLength(3);
      // v3 fixture has no free_bike_status or vehicle_status
      expect(result.free_bike_status).toBeNull();
    });

    it("resolves vehicle_status feed (v3 rename of free_bike_status)", async () => {
      const result = await fetchStationData(testSystem, {
        fetch: mockFetch({
          "https://example.com/gbfs.json": discoveryV3Vehicle,
          "https://example.com/v3/vehicle_status.json": freeBikeStatus,
        }),
      });

      expect(result.free_bike_status).not.toBeNull();
      expect(result.free_bike_status!.data.bikes).toHaveLength(3);
      // No station feeds in this discovery
      expect(result.station_information).toBeNull();
      expect(result.station_status).toBeNull();
    });
  });

  describe("error handling", () => {
    it("records error and returns nulls when discovery fails", async () => {
      const result = await fetchStationData(testSystem, {
        fetch: mockFetch({}), // all 404s
      });

      expect(result.discovery).toBeNull();
      expect(result.station_information).toBeNull();
      expect(result.station_status).toBeNull();
      expect(result.free_bike_status).toBeNull();
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors[0]).toContain("404");
    });

    it("records errors for individual feed failures but still returns others", async () => {
      const result = await fetchStationData(testSystem, {
        fetch: mockFetch({
          "https://example.com/gbfs.json": discoveryV2,
          "https://example.com/v2/en/station_information.json": stationInfo,
          // station_status and free_bike_status will 404
        }),
      });

      expect(result.station_information).not.toBeNull();
      expect(result.station_information!.data.stations).toHaveLength(3);
      expect(result.station_status).toBeNull();
      expect(result.free_bike_status).toBeNull();
      // Two errors: station_status and free_bike_status
      expect(result.errors).toHaveLength(2);
    });

    it("records error when fetch throws (network failure)", async () => {
      const result = await fetchStationData(testSystem, {
        fetch: async () => {
          throw new Error("network timeout");
        },
      });

      expect(result.discovery).toBeNull();
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain("network timeout");
    });
  });

  describe("station data details", () => {
    it("preserves vehicle_types_available on station status", async () => {
      const result = await fetchStationData(testSystem, {
        fetch: mockFetch({
          "https://example.com/gbfs.json": discoveryV2,
          "https://example.com/v2/en/station_status.json": stationStatus,
        }),
      });

      const grandCentral = result.station_status!.data.stations.find(
        (s) => s.station_id === "station-003",
      );
      expect(grandCentral).toBeDefined();
      expect(grandCentral!.vehicle_types_available).toHaveLength(2);
      expect(grandCentral!.vehicle_types_available![0]!.vehicle_type_id).toBe(
        "regular_bike",
      );
      expect(grandCentral!.vehicle_types_available![0]!.count).toBe(30);
    });

    it("preserves free bike fields like range and vehicle type", async () => {
      const result = await fetchStationData(testSystem, {
        fetch: mockFetch({
          "https://example.com/gbfs.json": discoveryV2,
          "https://example.com/v2/en/free_bike_status.json": freeBikeStatus,
        }),
      });

      const scooter = result.free_bike_status!.data.bikes.find(
        (b) => b.bike_id === "bike-a1b2c3",
      );
      expect(scooter).toBeDefined();
      expect(scooter!.vehicle_type_id).toBe("e-scooter");
      expect(scooter!.current_range_meters).toBe(25000);
      expect(scooter!.is_reserved).toBe(false);
      expect(scooter!.is_disabled).toBe(false);
    });
  });
});
