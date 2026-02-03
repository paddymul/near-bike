/**
 * Cloudflare Worker entry point.
 *
 * Handles three concerns:
 *   1. HTTP routes — query API, HTML pages, system/station endpoints
 *   2. Cron triggers — enqueue due systems, run planner, refresh catalog
 *   3. Queue consumers — ingest (GBFS fetches) and tile building
 *
 * Routes:
 *   GET /                              — landing page with geolocation
 *   GET /nearby?lat=&lon=              — server-rendered HTML (10 nearest)
 *   GET /nearest?lat=&lon=&k=          — JSON API (default k=5)
 *   GET /api                           — list available routes
 *   GET /systems                       — cached systems catalog
 *   GET /systems/refresh               — re-fetch systems catalog from GitHub
 *   GET /station/:system_id            — fetch full station data for a system
 *   GET /availability/:system_id       — refresh availability for a system
 *   GET /ingest/init                   — seed schedule entries from catalog
 *   GET /ingest/status                 — scheduling state summary
 *   GET /ingest/run?sync=true&limit=N  — fetch due systems inline (local dev)
 *   GET /planner/run?sync=true         — run planner + build tiles inline (local dev)
 *
 * Crons:
 *   * * * * *       — every minute: enqueue due systems for ingest
 *   *\/10 * * * *   — every 10 min: run planner if dirty
 *   0 3 * * *       — daily: refresh systems catalog
 */

import { fetchSystemsCatalog } from "../src/lib/fetch-systems-catalog.js";
import { fetchStationData } from "../src/lib/fetch-station-data.js";
import {
  fetchAvailability,
  stationDataToAvailabilityInput,
} from "../src/lib/fetch-availability.js";
import { queryNearest } from "../src/lib/geo-query.js";
import { parseBoxIndex } from "../src/lib/geo-tile.js";
import {
  landingPageHtml,
  nearbyPageHtml,
  errorPageHtml,
} from "./pages.js";
import {
  listDueSystems,
  initializeSchedules,
  getScheduleIndex,
  getScheduleEntry,
  type KVStore,
} from "../src/lib/kv-scheduling.js";
import { handleIngestMessage, type IngestMessage } from "./ingest.js";
import { runPlannerIfDirty, runPlanner, type TileBuildMessage } from "./planner.js";
import { handleTileBuildMessage, buildSingleTile, rebuildBoxIndex } from "./tile-builder.js";
import type {
  SystemsCatalog,
  GbfsSystem,
  SystemStationData,
} from "../src/types/gbfs.js";

// ── KV key conventions ──────────────────────────────────────────────

const KV_SYSTEMS_CATALOG = "systems:catalog";
const KV_BOX_INDEX = "tile:box-index";
const kvStationKey = (id: string) => `station:${id}`;
const kvTileKey = (key: string) => `tile:${key}`;

// ── Env bindings ────────────────────────────────────────────────────

export interface Env {
  GBFS_KV: KVNamespace;
  INGEST_QUEUE: Queue;
  TILE_QUEUE: Queue;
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

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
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

  // Load box-index from KV
  const boxIndexBuf = await kv.get(KV_BOX_INDEX, { type: "arrayBuffer" });
  if (!boxIndexBuf) {
    return jsonError(
      "Box index not yet loaded. Upload tiles to KV first.",
      404,
    );
  }
  const boxIndex = parseBoxIndex(boxIndexBuf);

  // loadTile reads binary tile data from KV
  const loadTile = async (key: string): Promise<ArrayBuffer | null> => {
    return await kv.get(kvTileKey(key), { type: "arrayBuffer" });
  };

  const results = await queryNearest(lat, lon, k, boxIndex, loadTile);

  return json({
    query: { lat, lon, k },
    count: results.length,
    results: results.map((r) => ({
      distance_km: Math.round(r.distance_km * 1000) / 1000,
      lat: r.lat,
      lon: r.lon,
      id: r.id,
      system_id: r.system_id,
      name: r.name,
      type: r.type,
      capacity: r.capacity ?? null,
      tile_key: r.tile_key,
    })),
  });
}

async function handleNearbyPage(
  kv: KVNamespace,
  url: URL,
): Promise<Response> {
  const lat = parseFloat(url.searchParams.get("lat") ?? "");
  const lon = parseFloat(url.searchParams.get("lon") ?? "");

  if (!isFinite(lat) || !isFinite(lon)) {
    return html(errorPageHtml("Missing or invalid lat/lon parameters."), 400);
  }
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return html(
      errorPageHtml("lat must be [-90,90], lon must be [-180,180]."),
      400,
    );
  }

  const boxIndexBuf = await kv.get(KV_BOX_INDEX, { type: "arrayBuffer" });
  if (!boxIndexBuf) {
    return html(
      errorPageHtml("Tile index not yet loaded. Try again later."),
      503,
    );
  }
  const boxIndex = parseBoxIndex(boxIndexBuf);

  const loadTile = async (key: string): Promise<ArrayBuffer | null> => {
    return await kv.get(kvTileKey(key), { type: "arrayBuffer" });
  };

  const results = await queryNearest(lat, lon, 10, boxIndex, loadTile);

  return html(
    nearbyPageHtml(
      results.map((r) => ({
        name: r.name,
        system_id: r.system_id,
        type: r.type,
        distance_km: Math.round(r.distance_km * 1000) / 1000,
        capacity: r.capacity ?? null,
      })),
      lat,
      lon,
    ),
  );
}

// ── Ingest management routes ─────────────────────────────────────────

async function handleIngestInit(env: Env): Promise<Response> {
  const catalog = await loadCatalog(env.GBFS_KV);
  if (!catalog) {
    return jsonError(
      "Systems catalog not yet fetched. Hit /systems/refresh first.",
      404,
    );
  }

  const kv = env.GBFS_KV as unknown as KVStore;
  const created = await initializeSchedules(kv, catalog);
  return json({
    ok: true,
    total_systems: catalog.systems.length,
    created,
  });
}

async function handleIngestStatus(env: Env): Promise<Response> {
  const kv = env.GBFS_KV as unknown as KVStore;
  const systemIds = await getScheduleIndex(kv);

  let enabled = 0;
  let withSuccesses = 0;
  let withFailures = 0;
  let totalConsecutiveFails = 0;

  for (const id of systemIds) {
    const entry = await getScheduleEntry(kv, id);
    if (!entry) continue;
    if (entry.enabled) enabled++;
    if (entry.last_success_at) withSuccesses++;
    if (entry.consecutive_fails > 0) {
      withFailures++;
      totalConsecutiveFails += entry.consecutive_fails;
    }
  }

  return json({
    total_systems: systemIds.length,
    enabled,
    with_successes: withSuccesses,
    with_failures: withFailures,
    total_consecutive_fails: totalConsecutiveFails,
  });
}

async function handlePlannerRun(env: Env, url: URL): Promise<Response> {
  const sync = url.searchParams.get("sync") === "true";

  const result = await runPlanner(env);

  if (sync && result.changed.length > 0) {
    // Build tiles inline instead of relying on queue consumers
    let tilesBuilt = 0;
    for (const box of result.changed) {
      await buildSingleTile(box.boxId, box.system_ids, env);
      tilesBuilt++;
    }
    await rebuildBoxIndex(env);

    return json({
      ok: true,
      total_boxes: result.total_boxes,
      changed_boxes: result.changed_boxes,
      total_systems: result.total_systems,
      sync: true,
      tiles_built: tilesBuilt,
    });
  }

  return json({
    ok: true,
    total_boxes: result.total_boxes,
    changed_boxes: result.changed_boxes,
    total_systems: result.total_systems,
  });
}

async function handleIngestRun(env: Env, url: URL): Promise<Response> {
  const limit = parseInt(url.searchParams.get("limit") ?? "10", 10);

  const catalog = await loadCatalog(env.GBFS_KV);
  if (!catalog) {
    return jsonError("No systems catalog. Call /systems/refresh first.", 400);
  }

  const kv = env.GBFS_KV as unknown as KVStore;
  const now = new Date();
  const due = await listDueSystems(kv, now);
  const batch = due.slice(0, limit);

  let fetched = 0;
  let failed = 0;

  for (const entry of batch) {
    const system = findSystem(catalog, entry.system_id);
    if (!system) continue;

    const msg: IngestMessage = {
      system_id: entry.system_id,
      auto_discovery_url: system.auto_discovery_url,
      system,
    };

    try {
      await handleIngestMessage(msg, env);
      fetched++;
    } catch {
      failed++;
    }
  }

  return json({
    ok: true,
    due_systems: due.length,
    fetched,
    failed,
    limit,
  });
}

// ── Cron: enqueue due systems ────────────────────────────────────────

async function enqueueDueSystems(env: Env): Promise<void> {
  const kv = env.GBFS_KV as unknown as KVStore;
  const catalog = await loadCatalog(env.GBFS_KV);
  if (!catalog) return;

  const now = new Date();
  const due = await listDueSystems(kv, now);

  for (const entry of due) {
    const system = findSystem(catalog, entry.system_id);
    if (!system) continue;

    const msg: IngestMessage = {
      system_id: entry.system_id,
      auto_discovery_url: system.auto_discovery_url,
      system,
    };
    await env.INGEST_QUEUE.send(msg);
  }
}

// ── Router ──────────────────────────────────────────────────────────

function matchRoute(
  pathname: string,
): { handler: string; param?: string } | null {
  if (pathname === "/") return { handler: "landingPage" };
  if (pathname === "/nearby") return { handler: "nearbyPage" };
  if (pathname === "/api") return { handler: "apiIndex" };
  if (pathname === "/systems") return { handler: "getSystems" };
  if (pathname === "/systems/refresh") return { handler: "refreshSystems" };
  if (pathname === "/nearest") return { handler: "getNearest" };
  if (pathname === "/ingest/init") return { handler: "ingestInit" };
  if (pathname === "/ingest/status") return { handler: "ingestStatus" };
  if (pathname === "/ingest/run") return { handler: "ingestRun" };
  if (pathname === "/planner/run") return { handler: "plannerRun" };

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
      return jsonError("Not found", 404);
    }

    switch (route.handler) {
      case "landingPage":
        return html(landingPageHtml());
      case "nearbyPage":
        return handleNearbyPage(env.GBFS_KV, url);
      case "apiIndex":
        return json({
          routes: [
            "GET /",
            "GET /nearby?lat=&lon=",
            "GET /api",
            "GET /systems",
            "GET /systems/refresh",
            "GET /station/:system_id",
            "GET /availability/:system_id",
            "GET /nearest?lat=&lon=&k=",
            "GET /ingest/init",
            "GET /ingest/status",
            "GET /ingest/run?sync=true&limit=N",
            "GET /planner/run?sync=true",
          ],
        });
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
      case "ingestInit":
        return handleIngestInit(env);
      case "ingestStatus":
        return handleIngestStatus(env);
      case "ingestRun":
        return handleIngestRun(env, url);
      case "plannerRun":
        return handlePlannerRun(env, url);
      default:
        return jsonError("Not found", 404);
    }
  },

  async scheduled(
    event: ScheduledEvent,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    if (event.cron === "0 3 * * *") {
      // Daily: refresh systems catalog
      ctx.waitUntil(refreshCatalog(env.GBFS_KV));
    } else if (event.cron === "*/10 * * * *") {
      // Every 10 min: run planner if dirty
      ctx.waitUntil(runPlannerIfDirty(env));
    } else {
      // Every minute (default): enqueue due systems
      ctx.waitUntil(enqueueDueSystems(env));
    }
  },

  async queue(
    batch: MessageBatch<IngestMessage | TileBuildMessage>,
    env: Env,
  ): Promise<void> {
    for (const msg of batch.messages) {
      try {
        const body = msg.body;

        if ("auto_discovery_url" in body) {
          // Ingest message: fetch one system's GBFS data
          await handleIngestMessage(body as IngestMessage, env);
        } else if ("system_ids" in body) {
          // Tile build message: build one box's tile
          await handleTileBuildMessage(body as TileBuildMessage, env);
        }

        msg.ack();
      } catch {
        msg.retry();
      }
    }
  },
};
