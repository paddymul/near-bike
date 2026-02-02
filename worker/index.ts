/**
 * Cloudflare Worker entry point.
 *
 * Exposes the same library functions used by the CLI scripts as HTTP
 * endpoints and cron-triggered jobs, with KV for caching.
 *
 * Routes:
 *   GET /systems                        — cached systems catalog
 *   GET /systems/refresh                — re-fetch systems catalog from GitHub
 *   GET /station/:system_id             — fetch full station data for a system
 *   GET /availability/:system_id        — refresh availability for a system
 *
 * Cron:
 *   Scheduled trigger refreshes the systems catalog into KV.
 */

import { fetchSystemsCatalog } from "../src/lib/fetch-systems-catalog.js";
import { fetchStationData } from "../src/lib/fetch-station-data.js";
import {
  fetchAvailability,
  stationDataToAvailabilityInput,
} from "../src/lib/fetch-availability.js";
import { queryNearest } from "../src/lib/geo-query.js";
import type {
  SystemsCatalog,
  GbfsSystem,
  SystemStationData,
  TileManifest,
} from "../src/types/gbfs.js";

// ── KV key conventions ──────────────────────────────────────────────

const KV_SYSTEMS_CATALOG = "systems:catalog";
const KV_TILE_MANIFEST = "tile:manifest";
const kvStationKey = (id: string) => `station:${id}`;
const kvTileKey = (key: string) => `tile:${key}`;

// ── Env bindings ────────────────────────────────────────────────────

export interface Env {
  GBFS_KV: KVNamespace;
}

// ── Helpers ─────────────────────────────────────────────────────────

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

function jsonError(message: string, status = 400): Response {
  return json({ error: message }, status);
}

/** Find a system by system_id in the catalog. */
function findSystem(
  catalog: SystemsCatalog,
  systemId: string,
): GbfsSystem | undefined {
  return catalog.systems.find(
    (s) => s.system_id.toLowerCase() === systemId.toLowerCase(),
  );
}

/** Load the cached systems catalog from KV. */
async function loadCatalog(kv: KVNamespace): Promise<SystemsCatalog | null> {
  const raw = await kv.get(KV_SYSTEMS_CATALOG);
  if (!raw) return null;
  return JSON.parse(raw) as SystemsCatalog;
}

/** Refresh the systems catalog and store in KV. */
async function refreshCatalog(kv: KVNamespace): Promise<SystemsCatalog> {
  const catalog = await fetchSystemsCatalog();
  await kv.put(KV_SYSTEMS_CATALOG, JSON.stringify(catalog));
  return catalog;
}

// ── Route handlers ──────────────────────────────────────────────────

async function handleGetSystems(kv: KVNamespace): Promise<Response> {
  const catalog = await loadCatalog(kv);
  if (!catalog) {
    return jsonError(
      "Systems catalog not yet fetched. Hit /systems/refresh first.",
      404,
    );
  }
  return json(catalog);
}

async function handleRefreshSystems(kv: KVNamespace): Promise<Response> {
  const catalog = await refreshCatalog(kv);
  return json({
    ok: true,
    systems_count: catalog.systems.length,
    fetched_at: catalog.fetched_at,
  });
}

async function handleGetStation(
  kv: KVNamespace,
  systemId: string,
): Promise<Response> {
  // Check for cached station data first
  const cached = await kv.get(kvStationKey(systemId));
  if (cached) {
    return json(JSON.parse(cached));
  }

  // Need to fetch — look up the system in the catalog
  const catalog = await loadCatalog(kv);
  if (!catalog) {
    return jsonError(
      "Systems catalog not yet fetched. Hit /systems/refresh first.",
      404,
    );
  }

  const system = findSystem(catalog, systemId);
  if (!system) {
    return jsonError(`System "${systemId}" not found in catalog.`, 404);
  }

  const data = await fetchStationData(system);

  // Cache in KV (expire after 24h)
  await kv.put(kvStationKey(systemId), JSON.stringify(data), {
    expirationTtl: 86400,
  });

  return json(data);
}

async function handleGetAvailability(
  kv: KVNamespace,
  systemId: string,
): Promise<Response> {
  // Load cached station data to get the discovery URLs
  const cachedRaw = await kv.get(kvStationKey(systemId));
  if (!cachedRaw) {
    return jsonError(
      `No station data cached for "${systemId}". Hit /station/${systemId} first.`,
      404,
    );
  }

  const stationData = JSON.parse(cachedRaw) as SystemStationData;
  const input = stationDataToAvailabilityInput(stationData);
  const availability = await fetchAvailability(input);

  return json(availability);
}

async function handleGetNearest(
  kv: KVNamespace,
  url: URL,
): Promise<Response> {
  const lat = parseFloat(url.searchParams.get("lat") ?? "");
  const lon = parseFloat(url.searchParams.get("lon") ?? "");
  const k = parseInt(url.searchParams.get("k") ?? "5", 10);

  if (!isFinite(lat) || !isFinite(lon)) {
    return jsonError("Missing or invalid lat/lon query parameters.", 400);
  }
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return jsonError("lat must be [-90,90], lon must be [-180,180].", 400);
  }
  if (!isFinite(k) || k < 1 || k > 100) {
    return jsonError("k must be between 1 and 100.", 400);
  }

  // Load manifest from KV
  const manifestRaw = await kv.get(KV_TILE_MANIFEST);
  if (!manifestRaw) {
    return jsonError(
      "Tile manifest not yet loaded. Upload tiles to KV first.",
      404,
    );
  }
  const manifest = JSON.parse(manifestRaw) as TileManifest;

  // loadTile reads binary tile data from KV
  // City tile keys contain colons (city:paris) — KV stores them as-is
  const loadTile = async (key: string): Promise<ArrayBuffer | null> => {
    return await kv.get(kvTileKey(key), { type: "arrayBuffer" });
  };

  const results = await queryNearest(lat, lon, k, manifest, loadTile);

  return json({
    query: { lat, lon, k },
    count: results.length,
    results: results.map((r) => ({
      distance_km: Math.round(r.distance_km * 1000) / 1000,
      lat: r.point.lat,
      lon: r.point.lon,
      id: r.point.id,
      system_id: r.point.system_id,
      name: r.point.name,
      type: r.point.type,
      capacity: r.point.capacity ?? null,
      tile_key: r.tile_key,
    })),
  });
}

// ── Router ──────────────────────────────────────────────────────────

function matchRoute(
  pathname: string,
): { handler: string; param?: string } | null {
  if (pathname === "/systems") return { handler: "getSystems" };
  if (pathname === "/systems/refresh") return { handler: "refreshSystems" };
  if (pathname === "/nearest") return { handler: "getNearest" };

  const stationMatch = pathname.match(/^\/station\/([^/]+)$/);
  if (stationMatch) return { handler: "getStation", param: stationMatch[1] };

  const availMatch = pathname.match(/^\/availability\/([^/]+)$/);
  if (availMatch) return { handler: "getAvailability", param: availMatch[1] };

  return null;
}

// ── Worker export ───────────────────────────────────────────────────

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // CORS preflight
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        },
      });
    }

    if (request.method !== "GET") {
      return jsonError("Method not allowed", 405);
    }

    const route = matchRoute(url.pathname);

    if (!route) {
      return json({
        routes: [
          "GET /systems",
          "GET /systems/refresh",
          "GET /station/:system_id",
          "GET /availability/:system_id",
          "GET /nearest?lat=&lon=&k=",
        ],
      });
    }

    switch (route.handler) {
      case "getSystems":
        return handleGetSystems(env.GBFS_KV);
      case "refreshSystems":
        return handleRefreshSystems(env.GBFS_KV);
      case "getStation":
        return handleGetStation(env.GBFS_KV, route.param!);
      case "getAvailability":
        return handleGetAvailability(env.GBFS_KV, route.param!);
      case "getNearest":
        return handleGetNearest(env.GBFS_KV, url);
      default:
        return jsonError("Not found", 404);
    }
  },

  async scheduled(
    _event: ScheduledEvent,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(refreshCatalog(env.GBFS_KV));
  },
};
