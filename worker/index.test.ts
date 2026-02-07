import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "./index.js";
import type { Env } from "./index.js";
import { extractPoints, buildTile, buildBoxIndex } from "../src/lib/geo-tile.js";
import { assignPointsToBoxes } from "../src/lib/box-assign.js";
import type { SystemStationData } from "../src/types/gbfs.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(__dirname, "../src/test/fixtures");

function loadFixture(name: string): string {
  return readFileSync(resolve(FIXTURES, name), "utf-8");
}

const systemsCsv = loadFixture("systems.csv");
const discoveryV2 = loadFixture("discovery-v2.json");
const stationInfo = loadFixture("station-information.json");
const stationStatus = loadFixture("station-status.json");
const freeBikeStatus = loadFixture("free-bike-status.json");
const stationStatusUpdated = loadFixture("station-status-updated.json");
const freeBikeStatusUpdated = loadFixture("free-bike-status-updated.json");

// ── Mock KV ─────────────────────────────────────────────────────────

class MockKV {
  private store = new Map<
    string,
    { value: string | ArrayBuffer; expiration?: number }
  >();

  async get(
    key: string,
    opts?: { type?: string },
  ): Promise<string | ArrayBuffer | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (opts?.type === "arrayBuffer") {
      return entry.value instanceof ArrayBuffer
        ? entry.value
        : new TextEncoder().encode(entry.value).buffer;
    }
    return typeof entry.value === "string"
      ? entry.value
      : new TextDecoder().decode(entry.value);
  }

  async put(
    key: string,
    value: string | ArrayBuffer,
    opts?: { expirationTtl?: number },
  ): Promise<void> {
    this.store.set(key, {
      value,
      expiration: opts?.expirationTtl,
    });
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async list(opts?: { prefix?: string; cursor?: string }): Promise<{
    keys: Array<{ name: string }>;
    list_complete: boolean;
    cursor: string;
  }> {
    const prefix = opts?.prefix ?? "";
    const keys = [...this.store.keys()]
      .filter((k) => k.startsWith(prefix))
      .map((name) => ({ name }));
    return { keys, list_complete: true, cursor: "" };
  }

  /** Test helper: check if a key exists. */
  has(key: string): boolean {
    return this.store.has(key);
  }

  /** Test helper: get raw entry for assertions on TTL. */
  getEntry(key: string) {
    return this.store.get(key);
  }
}

// ── Helpers ─────────────────────────────────────────────────────────

class MockQueue {
  messages: unknown[] = [];
  async send(msg: unknown): Promise<void> {
    this.messages.push(msg);
  }
  async sendBatch(msgs: Array<{ body: unknown }>): Promise<void> {
    for (const m of msgs) this.messages.push(m.body);
  }
}

function makeEnv(kv: MockKV): Env {
  return {
    GBFS_KV: kv as unknown as KVNamespace,
    CRAWL_QUEUE: new MockQueue() as unknown as Queue,
  };
}

function request(path: string, method = "GET"): Request {
  return new Request(`http://localhost${path}`, { method });
}

async function jsonBody<T = unknown>(resp: Response): Promise<T> {
  return (await resp.json()) as T;
}

/**
 * Build a mock fetch that maps URL substrings to fixture responses.
 * Falls through to a 404 for unmatched URLs.
 */
function installMockFetch(urlMap: Record<string, string>) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    for (const [pattern, body] of Object.entries(urlMap)) {
      if (url.includes(pattern)) {
        return new Response(body, { status: 200 });
      }
    }
    return new Response("Not Found", { status: 404 });
  };
  return () => {
    globalThis.fetch = original;
  };
}

// ── Tests ───────────────────────────────────────────────────────────

describe("Worker", () => {
  let kv: MockKV;
  let env: Env;

  beforeEach(() => {
    kv = new MockKV();
    env = makeEnv(kv);
  });

  describe("GET / (landing page)", () => {
    it("returns HTML with geolocation script", async () => {
      const resp = await worker.fetch(request("/"), env);
      expect(resp.status).toBe(200);
      expect(resp.headers.get("Content-Type")).toContain("text/html");
      const body = await resp.text();
      expect(body).toContain("navigator.geolocation");
      expect(body).toContain("Closest Bike");
      expect(body).toContain("/nearby");
    });
  });

  describe("CORS", () => {
    it("responds to OPTIONS with CORS headers", async () => {
      const resp = await worker.fetch(request("/", "OPTIONS"), env);
      expect(resp.status).toBe(200);
      expect(resp.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(resp.headers.get("Access-Control-Allow-Methods")).toContain("GET");
    });

    it("includes CORS header on JSON responses", async () => {
      const resp = await worker.fetch(request("/api"), env);
      expect(resp.headers.get("Access-Control-Allow-Origin")).toBe("*");
    });
  });

  describe("method validation", () => {
    it("rejects POST requests", async () => {
      const resp = await worker.fetch(request("/systems", "POST"), env);
      expect(resp.status).toBe(405);
      const body = await jsonBody<{ error: string }>(resp);
      expect(body.error).toBe("Method not allowed");
    });
  });

  describe("GET /systems", () => {
    it("returns 404 when catalog not yet fetched", async () => {
      const resp = await worker.fetch(request("/systems"), env);
      expect(resp.status).toBe(404);
      const body = await jsonBody<{ error: string }>(resp);
      expect(body.error).toContain("not yet fetched");
    });

    it("returns cached catalog from KV", async () => {
      const catalog = {
        fetched_at: "2026-01-01T00:00:00Z",
        source_url: "https://example.com",
        systems: [
          {
            country_code: "IE",
            name: "Dublinbikes",
            system_id: "dublin",
            location: "Dublin",
            url: "",
            auto_discovery_url: "",
            supported_versions: ["2.3"],
            auth_info_url: null,
            auth_type: null,
            auth_param_name: null,
          },
        ],
      };
      await kv.put("systems:catalog", JSON.stringify(catalog));

      const resp = await worker.fetch(request("/systems"), env);
      expect(resp.status).toBe(200);
      const body = await jsonBody<{ systems: unknown[] }>(resp);
      expect(body.systems).toHaveLength(1);
    });
  });

  describe("GET /systems/refresh", () => {
    it("fetches systems catalog and stores in KV", async () => {
      const restore = installMockFetch({
        "systems.csv": systemsCsv,
      });

      try {
        const resp = await worker.fetch(request("/systems/refresh"), env);
        expect(resp.status).toBe(200);
        const body = await jsonBody<{
          ok: boolean;
          systems_count: number;
        }>(resp);
        expect(body.ok).toBe(true);
        expect(body.systems_count).toBe(6); // 5 fixture + 1 supplemental

        // Verify it was stored in KV
        expect(kv.has("systems:catalog")).toBe(true);
      } finally {
        restore();
      }
    });
  });

  describe("GET /station/:system_id", () => {
    it("returns 404 when catalog not loaded", async () => {
      const resp = await worker.fetch(request("/station/dublin"), env);
      expect(resp.status).toBe(404);
    });

    it("returns 404 for unknown system_id", async () => {
      const catalog = {
        fetched_at: "2026-01-01T00:00:00Z",
        source_url: "https://example.com",
        systems: [],
      };
      await kv.put("systems:catalog", JSON.stringify(catalog));

      const resp = await worker.fetch(request("/station/nonexistent"), env);
      expect(resp.status).toBe(404);
      const body = await jsonBody<{ error: string }>(resp);
      expect(body.error).toContain("not found");
    });

    it("fetches station data and caches in KV", async () => {
      // Seed the catalog with test_bikes system
      const catalog = {
        fetched_at: "2026-01-01T00:00:00Z",
        source_url: "https://example.com",
        systems: [
          {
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
          },
        ],
      };
      await kv.put("systems:catalog", JSON.stringify(catalog));

      const restore = installMockFetch({
        "gbfs.json": discoveryV2,
        "station_information.json": stationInfo,
        "station_status.json": stationStatus,
        "free_bike_status.json": freeBikeStatus,
      });

      try {
        const resp = await worker.fetch(request("/station/test_bikes"), env);
        expect(resp.status).toBe(200);

        const body = await jsonBody<{
          system: { system_id: string };
          station_information: { data: { stations: unknown[] } };
          station_status: { data: { stations: unknown[] } };
        }>(resp);

        expect(body.system.system_id).toBe("test_bikes");
        expect(body.station_information.data.stations).toHaveLength(3);
        expect(body.station_status.data.stations).toHaveLength(3);

        // Verify cached in KV with TTL
        expect(kv.has("station:test_bikes")).toBe(true);
        const entry = kv.getEntry("station:test_bikes");
        expect(entry?.expiration).toBe(86400);
      } finally {
        restore();
      }
    });

    it("returns cached station data on second request", async () => {
      // Pre-seed KV with station data
      const stationData = {
        system: { system_id: "cached_system", name: "Cached" },
        fetched_at: "2026-01-01T00:00:00Z",
        station_information: { data: { stations: [{ station_id: "s1" }] } },
      };
      await kv.put("station:cached_system", JSON.stringify(stationData));

      // No mock fetch needed — should come from cache
      const resp = await worker.fetch(
        request("/station/cached_system"),
        env,
      );
      expect(resp.status).toBe(200);
      const body = await jsonBody<{ system: { system_id: string } }>(resp);
      expect(body.system.system_id).toBe("cached_system");
    });
  });

  describe("GET /availability/:system_id", () => {
    it("returns 404 when no station data cached", async () => {
      const resp = await worker.fetch(
        request("/availability/nonexistent"),
        env,
      );
      expect(resp.status).toBe(404);
      const body = await jsonBody<{ error: string }>(resp);
      expect(body.error).toContain("No station data cached");
    });

    it("re-fetches availability from cached discovery URLs", async () => {
      // Pre-seed KV with station data that has discovery
      const stationData = JSON.parse(loadFixture("station-data-v2.json"));
      await kv.put("station:test_bikes", JSON.stringify(stationData));

      const restore = installMockFetch({
        "station_status.json": stationStatusUpdated,
        "free_bike_status.json": freeBikeStatusUpdated,
      });

      try {
        const resp = await worker.fetch(
          request("/availability/test_bikes"),
          env,
        );
        expect(resp.status).toBe(200);

        const body = await jsonBody<{
          system: { system_id: string };
          station_status: { data: { stations: unknown[] } };
          free_bike_status: { data: { bikes: unknown[] } };
          errors: string[];
        }>(resp);

        expect(body.system.system_id).toBe("test_bikes");
        expect(body.station_status.data.stations).toHaveLength(3);
        expect(body.free_bike_status.data.bikes).toHaveLength(3);
        expect(body.errors).toHaveLength(0);
      } finally {
        restore();
      }
    });

    it("returns errors when availability feeds fail", async () => {
      const stationData = JSON.parse(loadFixture("station-data-v2.json"));
      await kv.put("station:test_bikes", JSON.stringify(stationData));

      const restore = installMockFetch({}); // all 404s

      try {
        const resp = await worker.fetch(
          request("/availability/test_bikes"),
          env,
        );
        expect(resp.status).toBe(200);

        const body = await jsonBody<{
          station_status: null;
          free_bike_status: null;
          errors: string[];
        }>(resp);

        expect(body.station_status).toBeNull();
        expect(body.free_bike_status).toBeNull();
        expect(body.errors.length).toBeGreaterThan(0);
      } finally {
        restore();
      }
    });
  });

  describe("GET /api", () => {
    it("returns JSON routes list", async () => {
      const resp = await worker.fetch(request("/api"), env);
      expect(resp.status).toBe(200);
      expect(resp.headers.get("Content-Type")).toContain("application/json");
      const body = await jsonBody<{ routes: string[] }>(resp);
      expect(body.routes).toContain("GET /systems");
      expect(body.routes).toContain("GET /nearest?lat=&lon=&k=");
    });
  });

  describe("GET /nearby", () => {
    async function seedTiles() {
      const stationData = JSON.parse(
        loadFixture("station-data-geo.json"),
      ) as SystemStationData;
      const points = extractPoints(stationData);
      const boxes = assignPointsToBoxes(points, 5000);
      const boxIndexBuf = buildBoxIndex(boxes);
      await kv.put("tile:box-index", boxIndexBuf);
      for (const box of boxes) {
        if (box.points.length > 0) {
          await kv.put(`tile:${box.boxId}`, buildTile(box.points));
        }
      }
    }

    it("returns HTML with results table", async () => {
      await seedTiles();
      const resp = await worker.fetch(
        request("/nearby?lat=48.8566&lon=2.3522"),
        env,
      );
      expect(resp.status).toBe(200);
      expect(resp.headers.get("Content-Type")).toContain("text/html");
      const body = await resp.text();
      expect(body).toContain("<table");
      expect(body).toContain("Nearby Bikes");
      expect(body).toContain("48.8566");
    });

    it("returns error HTML for missing params", async () => {
      const resp = await worker.fetch(request("/nearby"), env);
      expect(resp.status).toBe(400);
      expect(resp.headers.get("Content-Type")).toContain("text/html");
      const body = await resp.text();
      expect(body).toContain("Missing or invalid");
    });

    it("returns error HTML for out-of-range coords", async () => {
      const resp = await worker.fetch(
        request("/nearby?lat=200&lon=2"),
        env,
      );
      expect(resp.status).toBe(400);
      const body = await resp.text();
      expect(body).toContain("lat must be");
    });
  });

  describe("GET /tiles/status", () => {
    it("returns JSON with tile data when cohorts exist", async () => {
      // Seed tile-cohorts and tile-meta
      const cohorts = { 0: ["box-001"], 1: ["box-002"] };
      await kv.put("tile-cohorts", JSON.stringify(cohorts));
      await kv.put("tile-meta:box-001", JSON.stringify({
        boxId: "box-001",
        bbox: { minLat: 40, maxLat: 41, minLon: -74, maxLon: -73 },
        center: { lat: 40.5, lon: -73.5 },
        systems: [{ system_id: "sys_a", auto_discovery_url: "", name: "A", location: "NY", country_code: "US" }],
      }));
      await kv.put("tile-meta:box-002", JSON.stringify({
        boxId: "box-002",
        bbox: { minLat: 48, maxLat: 49, minLon: 2, maxLon: 3 },
        center: { lat: 48.5, lon: 2.5 },
        systems: [{ system_id: "sys_b", auto_discovery_url: "", name: "B", location: "Paris", country_code: "FR" }],
      }));
      // Seed a tile binary so box-001 shows as built
      await kv.put("tile:box-001", "binary-data");

      const resp = await worker.fetch(request("/tiles/status"), env);
      expect(resp.status).toBe(200);
      const body = await jsonBody<{ total_tiles: number; tiles: Array<{ boxId: string; has_tile_data: boolean; cohort: number }> }>(resp);
      expect(body.total_tiles).toBe(2);

      const tile1 = body.tiles.find(t => t.boxId === "box-001");
      const tile2 = body.tiles.find(t => t.boxId === "box-002");
      expect(tile1?.has_tile_data).toBe(true);
      expect(tile1?.cohort).toBe(0);
      expect(tile2?.has_tile_data).toBe(false);
      expect(tile2?.cohort).toBe(1);
    });

    it("returns HTML when format=html", async () => {
      await kv.put("tile-cohorts", JSON.stringify({ 0: ["box-001"] }));
      await kv.put("tile-meta:box-001", JSON.stringify({
        boxId: "box-001",
        bbox: { minLat: 40, maxLat: 41, minLon: -74, maxLon: -73 },
        center: { lat: 40.5, lon: -73.5 },
        systems: [],
      }));

      const resp = await worker.fetch(request("/tiles/status?format=html"), env);
      expect(resp.status).toBe(200);
      expect(resp.headers.get("Content-Type")).toContain("text/html");
      const body = await resp.text();
      expect(body).toContain("Tile Status");
      expect(body).toContain("box-001");
    });

    it("returns empty tiles when no cohorts exist", async () => {
      const resp = await worker.fetch(request("/tiles/status"), env);
      expect(resp.status).toBe(200);
      const body = await jsonBody<{ total_tiles: number }>(resp);
      expect(body.total_tiles).toBe(0);
    });
  });

  describe("unknown routes", () => {
    it("returns 404 JSON for unmatched paths", async () => {
      const resp = await worker.fetch(request("/nonexistent"), env);
      expect(resp.status).toBe(404);
      const body = await jsonBody<{ error: string }>(resp);
      expect(body.error).toBe("Not found");
    });
  });
});
