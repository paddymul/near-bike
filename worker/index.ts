/**
 * Cloudflare Worker entry point — tile-based crawl architecture.
 *
 * The tile is the only unit of work. One queue message = one tile to crawl.
 * No per-system scheduling. Modulo cron for deterministic tile rotation.
 *
 * Handles three concerns:
 *   1. HTTP routes — query API, HTML pages, system/station endpoints
 *   2. Cron triggers — modulo enqueue (every minute), catalog refresh (daily)
 *   3. Queue consumer — tile crawl (fetch all systems + rebuild tile)
 *
 * Routes:
 *   GET /                              — landing page with geolocation
 *   GET /nearby?lat=&lon=              — server-rendered HTML (10 nearest)
 *   GET /nearest?lat=&lon=&k=          — JSON API (default k=5)
 *   GET /api                           — list available routes
 *   GET /systems                       — cached systems catalog
 *   GET /systems/refresh               — re-fetch systems catalog from GitHub
 *   GET /systems/status                — systems directory (HTML/JSON)
 *   GET /station/:system_id            — fetch full station data for a system
 *   GET /availability/:system_id       — refresh availability for a system
 *   GET /ingest/init                   — run planner + enqueue all tiles (cold start)
 *   GET /ingest/status?n=              — dashboard (HTML for browsers, JSON for API)
 *   GET /ingest/run?sync=true&limit=N  — crawl tiles inline (local dev)
 *   GET /planner/run                   — run planner (daily replan)
 *
 * Crons:
 *   * * * * *     — every minute: modulo enqueue (minute % 5 → ~30 tiles)
 *   0 3 * * *     — daily: refresh catalog + replan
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
  ingestStatusPageHtml,
  systemsPageHtml,
  tilesStatusPageHtml,
  tileDetailPageHtml,
  bikeshareSystemPageHtml,
  type IngestStatusData,
  type SystemsPageData,
  type TilesStatusData,
  type TileDetailData,
  type BikeshareSystemData,
} from "./pages.js";
import { haversineKm } from "../src/lib/box-assign.js";
import { runPlanner } from "./planner.js";
import { handleTileCrawl } from "./tile-crawl.js";
import {
  getCohortForMinute,
  DEFAULT_NUM_COHORTS,
  kvStationKey,
  kvSystemMetaKey,
  kvTileKey,
  kvTileMetaKey,
  KV_TILE_COHORTS,
  KV_BOX_INDEX,
  KV_SYSTEMS_CATALOG,
  KV_TILE_META_PREFIX,
  type TileCohortMap,
  type TileCrawlMessage,
  type TileMeta,
} from "../src/lib/tile-scheduling.js";
import { computeSystemMeta, type SystemMeta } from "../src/lib/box-assign-meta.js";
import { probeDeadSystems } from "../src/lib/dead-systems.js";
import type {
  SystemsCatalog,
  GbfsSystem,
  SystemStationData,
} from "../src/types/gbfs.js";

// ── Module-level cache for cohort map (persists across requests in isolate)
let cachedCohorts: TileCohortMap | null = null;

// ── Env bindings ────────────────────────────────────────────────────

export interface Env {
  GBFS_KV: KVNamespace;
  CRAWL_QUEUE: Queue;
}

// ── Helpers ─────────────────────────────────────────────────────────

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-cache",
    },
  });
}

function jsonError(message: string, status = 400): Response {
  return json({ error: message }, status);
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}

/** Does this request want HTML? Explicit ?format= wins, else check Accept header. */
function wantsHtmlResponse(url: URL, request: Request): boolean {
  const explicit = url.searchParams.get("format");
  if (explicit) return explicit === "html";
  const accept = request.headers.get("Accept") ?? "";
  return accept.includes("text/html");
}

/** Human-readable time ago string from an ISO timestamp. */
function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m ago`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h ago`;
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
  const cached = await kv.get(kvStationKey(systemId));
  if (cached) {
    return json(JSON.parse(cached));
  }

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
  await kv.put(kvStationKey(systemId), JSON.stringify(data), {
    expirationTtl: 86400,
  });

  // Also write system-meta for the planner
  const meta = computeSystemMeta(data);
  if (meta) {
    await kv.put(kvSystemMetaKey(systemId), JSON.stringify(meta), {
      expirationTtl: 86400,
    });
  }

  return json(data);
}

async function handleBikeshareSystem(
  kv: KVNamespace,
  systemId: string,
  url: URL,
  request: Request,
): Promise<Response> {
  const wantsHtml = wantsHtmlResponse(url, request);

  // Load catalog to get system info
  const catalog = await loadCatalog(kv);
  if (!catalog) {
    if (wantsHtml) return html(errorPageHtml("Systems catalog not yet fetched."));
    return jsonError("Systems catalog not yet fetched. Hit /systems/refresh first.", 404);
  }

  const system = findSystem(catalog, systemId);
  if (!system) {
    if (wantsHtml) return html(errorPageHtml(`System "${systemId}" not found.`));
    return jsonError(`System "${systemId}" not found in catalog.`, 404);
  }

  // Load cached station data
  const cachedRaw = await kv.get(kvStationKey(systemId));
  let stationData: SystemStationData | null = null;
  if (cachedRaw) {
    stationData = JSON.parse(cachedRaw) as SystemStationData;
  }

  // Build response data
  const stations: BikeshareSystemData["stations"] = [];
  const freeBikes: BikeshareSystemData["free_bikes"] = [];
  let bikeCount = 0;
  let dockCount = 0;

  if (stationData?.station_information?.data?.stations) {
    const stationInfo = stationData.station_information.data.stations;
    const statusMap = new Map<string, { bikes: number; docks: number | null }>();

    if (stationData.station_status?.data?.stations) {
      for (const s of stationData.station_status.data.stations) {
        statusMap.set(s.station_id, {
          bikes: s.num_bikes_available ?? 0,
          docks: s.num_docks_available ?? null,
        });
      }
    }

    for (const info of stationInfo) {
      const status = statusMap.get(info.station_id);
      const bikes = status?.bikes ?? 0;
      const docks = status?.docks ?? null;
      bikeCount += bikes;
      if (docks !== null) dockCount += docks;

      stations.push({
        station_id: info.station_id,
        name: info.name,
        lat: Number(info.lat),
        lon: Number(info.lon),
        bikes,
        docks,
        capacity: info.capacity ?? null,
      });
    }
  }

  if (stationData?.free_bike_status?.data?.bikes) {
    for (const bike of stationData.free_bike_status.data.bikes) {
      freeBikes.push({
        bike_id: bike.bike_id,
        lat: Number(bike.lat),
        lon: Number(bike.lon),
        vehicle_type_id: bike.vehicle_type_id ?? null,
        is_reserved: bike.is_reserved,
        is_disabled: bike.is_disabled,
      });
    }
  }

  // Compute centroid and bbox
  let centroid: { lat: number; lon: number } | null = null;
  let bbox: { minLat: number; maxLat: number; minLon: number; maxLon: number } | null = null;

  const allPoints = [
    ...stations.map((s) => ({ lat: s.lat, lon: s.lon })),
    ...freeBikes.map((b) => ({ lat: b.lat, lon: b.lon })),
  ].filter((p) => isFinite(p.lat) && isFinite(p.lon) && (p.lat !== 0 || p.lon !== 0));

  if (allPoints.length > 0) {
    let sumLat = 0, sumLon = 0;
    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    for (const p of allPoints) {
      sumLat += p.lat;
      sumLon += p.lon;
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
    }
    centroid = { lat: sumLat / allPoints.length, lon: sumLon / allPoints.length };
    bbox = { minLat, maxLat, minLon, maxLon };
  }

  const data: BikeshareSystemData = {
    system_id: system.system_id,
    name: system.name,
    location: system.location,
    country_code: system.country_code,
    url: system.url,
    auto_discovery_url: system.auto_discovery_url,
    fetched_at: stationData?.fetched_at ?? null,
    fetched_age: stationData?.fetched_at ? timeAgo(stationData.fetched_at) : null,
    errors: stationData?.errors ?? [],
    station_count: stations.length,
    bike_count: bikeCount,
    dock_count: dockCount,
    free_bike_count: freeBikes.length,
    centroid,
    bbox,
    stations,
    free_bikes: freeBikes,
  };

  if (wantsHtml) {
    return html(bikeshareSystemPageHtml(data));
  }
  return json(data);
}

async function handleGetAvailability(
  kv: KVNamespace,
  systemId: string,
): Promise<Response> {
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

  const boxIndexBuf = await kv.get(KV_BOX_INDEX, { type: "arrayBuffer" });
  if (!boxIndexBuf) {
    return jsonError(
      "Box index not yet loaded. Upload tiles to KV first.",
      404,
    );
  }
  const boxIndex = parseBoxIndex(boxIndexBuf);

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
      docks: r.capacity ?? null,
      bikes: r.bikes ?? null,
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
        lat: r.lat,
        lon: r.lon,
        distance_km: Math.round(r.distance_km * 1000) / 1000,
        docks: r.capacity ?? null,
        bikes: r.bikes ?? null,
      })),
      lat,
      lon,
    ),
  );
}

// ── Init: cold start + planner ──────────────────────────────────────

async function handleIngestInit(env: Env): Promise<Response> {
  const catalog = await loadCatalog(env.GBFS_KV);
  if (!catalog) {
    return jsonError(
      "Systems catalog not yet fetched. Hit /systems/refresh first.",
      404,
    );
  }

  // Run the planner (creates tile-meta, tile-cohorts, box-index)
  const result = await runPlanner(env);

  // Enqueue all tiles for initial crawl (batched to reduce subrequests)
  const cohortsRaw = await env.GBFS_KV.get(KV_TILE_COHORTS);
  let enqueued = 0;
  if (cohortsRaw) {
    const cohorts = JSON.parse(cohortsRaw) as TileCohortMap;
    const allBoxIds: string[] = [];
    for (const boxIds of Object.values(cohorts)) {
      allBoxIds.push(...boxIds);
    }
    // Use sendBatch to reduce subrequests (1 per batch instead of 1 per message)
    const QUEUE_BATCH = 100;
    for (let i = 0; i < allBoxIds.length; i += QUEUE_BATCH) {
      const batch = allBoxIds.slice(i, i + QUEUE_BATCH);
      await env.CRAWL_QUEUE.sendBatch(
        batch.map((boxId) => ({ body: { boxId } satisfies TileCrawlMessage })),
      );
      enqueued += batch.length;
    }
  }

  // Invalidate cached cohorts so next cron picks up new map
  cachedCohorts = null;

  return json({
    ok: true,
    total_systems: catalog.systems.length,
    total_boxes: result.total_boxes,
    tiles_written: result.tiles_written,
    enqueued,
  });
}

/**
 * Migrate existing station data to system-meta keys.
 * This is a one-time migration to bootstrap system-meta for existing crawled systems.
 */
async function handleMigrateSystemMeta(env: Env, url?: URL): Promise<Response> {
  const kv = env.GBFS_KV;
  const BATCH = 50;
  const MAX_MIGRATE = 200; // Stay under subrequest limit
  const force = url?.searchParams.get("force") === "true";

  // List station keys (paginate)
  const stationKeys: string[] = [];
  let cursor: string | undefined;
  do {
    const list = await kv.list({ prefix: "station:", cursor });
    for (const key of list.keys) {
      stationKeys.push(key.name);
    }
    cursor = list.list_complete ? undefined : list.cursor;
  } while (cursor && stationKeys.length < MAX_MIGRATE);

  let toMigrate: string[];
  if (force) {
    // Force re-migration of all station keys (to update schema, e.g. add fetched_at)
    toMigrate = stationKeys.map((k) => k.replace("station:", "")).slice(0, MAX_MIGRATE);
  } else {
    // Check which already have system-meta
    const existing = new Set<string>();
    let metaCursor: string | undefined;
    do {
      const list = await kv.list({ prefix: "system-meta:", cursor: metaCursor });
      for (const key of list.keys) {
        existing.add(key.name.replace("system-meta:", ""));
      }
      metaCursor = list.list_complete ? undefined : list.cursor;
    } while (metaCursor);

    // Find station keys without system-meta
    toMigrate = stationKeys
      .map((k) => k.replace("station:", ""))
      .filter((id) => !existing.has(id))
      .slice(0, MAX_MIGRATE);
  }

  if (toMigrate.length === 0) {
    return json({ ok: true, migrated: 0, message: "All systems already have meta" });
  }

  let migrated = 0;
  for (let i = 0; i < toMigrate.length; i += BATCH) {
    const batch = toMigrate.slice(i, i + BATCH);
    const results = await Promise.all(
      batch.map((id) => kv.get(kvStationKey(id))),
    );

    for (let j = 0; j < batch.length; j++) {
      const raw = results[j];
      const systemId = batch[j]!;
      if (raw) {
        try {
          const data = JSON.parse(raw) as SystemStationData;
          const meta = computeSystemMeta(data);
          if (meta) {
            await kv.put(kvSystemMetaKey(systemId), JSON.stringify(meta), {
              expirationTtl: 86400,
            });
            migrated++;
          }
        } catch {
          // Skip invalid data
        }
      }
    }
  }

  return json({
    ok: true,
    migrated,
    remaining: toMigrate.length - migrated,
    hint: toMigrate.length >= MAX_MIGRATE ? "Call again to migrate more" : "Done",
  });
}

/**
 * Consolidate system-meta keys into a single all-system-meta blob.
 * This allows the planner to read all metas with 1 KV read.
 */
async function handleConsolidateMeta(env: Env): Promise<Response> {
  const kv = env.GBFS_KV;
  const BATCH = 100;

  // List all system-meta keys
  const metaKeys: string[] = [];
  let cursor: string | undefined;
  do {
    const list = await kv.list({ prefix: "system-meta:", cursor });
    for (const key of list.keys) {
      metaKeys.push(key.name);
    }
    cursor = list.list_complete ? undefined : list.cursor;
  } while (cursor);

  if (metaKeys.length === 0) {
    return json({ ok: true, consolidated: 0, message: "No system-meta keys found" });
  }

  // Read all metas in batches
  const allMeta: Record<string, unknown> = {};
  for (let i = 0; i < metaKeys.length; i += BATCH) {
    const batch = metaKeys.slice(i, i + BATCH);
    const results = await Promise.all(batch.map((key) => kv.get(key)));

    for (let j = 0; j < batch.length; j++) {
      const raw = results[j];
      const systemId = batch[j]!.replace("system-meta:", "");
      if (raw) {
        try {
          allMeta[systemId] = JSON.parse(raw);
        } catch {
          // Skip invalid
        }
      }
    }
  }

  // Write consolidated blob
  await kv.put("all-system-meta", JSON.stringify(allMeta));

  return json({
    ok: true,
    consolidated: Object.keys(allMeta).length,
    size_kb: Math.round(JSON.stringify(allMeta).length / 1024),
  });
}

async function handleKvClear(env: Env, url: URL): Promise<Response> {
  // Delete keys in batches to stay under subrequest limit.
  // Call multiple times until deleted=0.
  const kv = env.GBFS_KV;
  const prefix = url.searchParams.get("prefix") ?? "station:";
  const MAX_DELETES = 400; // Stay well under 1000 subrequest limit
  let deleted = 0;

  const list = await kv.list({ prefix });
  const toDelete = list.keys
    .map((k) => k.name)
    .filter((name) => name !== KV_BOX_INDEX)
    .slice(0, MAX_DELETES);

  for (const key of toDelete) {
    await kv.delete(key);
    deleted++;
  }

  return json({
    ok: true,
    deleted,
    remaining: list.keys.length - deleted + (list.list_complete ? 0 : 1000),
    hint: deleted > 0 ? "Call again to delete more" : "Done",
  });
}

async function handlePlannerRun(env: Env, url: URL): Promise<Response> {
  const sync = url.searchParams.get("sync") === "true";

  const result = await runPlanner(env);

  // Invalidate cached cohorts
  cachedCohorts = null;

  if (sync) {
    // In sync mode, also crawl all tiles inline
    const cohortsRaw = await env.GBFS_KV.get(KV_TILE_COHORTS);
    let crawled = 0;
    if (cohortsRaw) {
      const cohorts = JSON.parse(cohortsRaw) as TileCohortMap;
      for (const boxIds of Object.values(cohorts)) {
        for (const boxId of boxIds) {
          await handleTileCrawl(boxId, env);
          crawled++;
        }
      }
    }

    // Re-run planner to rebuild box-index with real station data
    const finalResult = await runPlanner(env);

    return json({
      ok: true,
      total_boxes: finalResult.total_boxes,
      total_systems: finalResult.total_systems,
      sync: true,
      tiles_crawled: crawled,
    });
  }

  return json({
    ok: true,
    total_boxes: result.total_boxes,
    total_systems: result.total_systems,
    tiles_written: result.tiles_written,
  });
}

// ── Ingest run (sync mode for local dev) ────────────────────────────

async function handleIngestRun(env: Env, url: URL): Promise<Response> {
  const limit = parseInt(url.searchParams.get("limit") ?? "10", 10);
  const boxParam = url.searchParams.get("box"); // Optional: crawl specific box

  // Load cohort map
  const cohortsRaw = await env.GBFS_KV.get(KV_TILE_COHORTS);
  if (!cohortsRaw) {
    return jsonError("No tile-cohorts. Run /ingest/init first.", 400);
  }

  const cohorts = JSON.parse(cohortsRaw) as TileCohortMap;
  const allBoxIds = Object.values(cohorts).flat();

  // If box= param is specified, crawl just that box
  const batch = boxParam ? [boxParam] : allBoxIds.slice(0, limit);

  let fetched = 0;
  let failed = 0;

  for (const boxId of batch) {
    try {
      const result = await handleTileCrawl(boxId, env);
      if (result.systems_fetched > 0) fetched++;
      if (result.systems_failed > 0) failed++;
    } catch {
      failed++;
    }
  }

  return json({
    ok: true,
    total_tiles: allBoxIds.length,
    tiles_crawled: batch.length,
    tiles_with_success: fetched,
    tiles_with_failure: failed,
    limit,
  });
}

// ── Ingest status dashboard ─────────────────────────────────────────

async function handleIngestStatus(env: Env, url: URL, request: Request): Promise<Response> {
  const n = Math.min(
    Math.max(parseInt(url.searchParams.get("n") ?? "30", 10) || 30, 1),
    500,
  );
  const wantsHtml = wantsHtmlResponse(url, request);
  const kv = env.GBFS_KV;

  // Load tile-cohorts and tile list in parallel
  const [cohortsRaw, tileList] = await Promise.all([
    kv.get(KV_TILE_COHORTS),
    kv.list({ prefix: "tile:" }),
  ]);

  const cohorts: TileCohortMap = cohortsRaw ? JSON.parse(cohortsRaw) : {};
  const allBoxIds = Object.values(cohorts).flat();

  const existingTileKeys = new Set(
    tileList.keys
      .map((k) => k.name)
      .filter((name) => name !== KV_BOX_INDEX),
  );

  // Tile status
  const missingTiles = allBoxIds.filter(
    (id) => !existingTileKeys.has(`tile:${id}`),
  );
  const orphanTiles = [...existingTileKeys].filter(
    (key) => !allBoxIds.includes(key.replace("tile:", "")),
  );

  // Load tile-meta to get system info per tile (batch read)
  const tileMetaList = await kv.list({ prefix: KV_TILE_META_PREFIX });
  const tileMetaKeys = tileMetaList.keys.map((k) => k.name);

  // Read tile metas for system info
  const BATCH = 50;
  const allTileMetas: TileMeta[] = [];
  for (let i = 0; i < tileMetaKeys.length; i += BATCH) {
    const batch = tileMetaKeys.slice(i, i + BATCH);
    const results = await Promise.all(batch.map((k) => kv.get(k)));
    for (const raw of results) {
      if (raw) {
        allTileMetas.push(JSON.parse(raw) as TileMeta);
      }
    }
  }

  // Collect all system IDs from tile metas
  const allSystemIds = new Set<string>();
  for (const meta of allTileMetas) {
    for (const sys of meta.systems) {
      allSystemIds.add(sys.system_id);
    }
  }
  const totalSystems = allSystemIds.size;

  // Use kv.list() to count station keys - paginate to get all
  const crawledSystemIds = new Set<string>();
  let stationCursor: string | undefined;
  do {
    const stationList = await kv.list({ prefix: "station:", cursor: stationCursor });
    for (const key of stationList.keys) {
      crawledSystemIds.add(key.name.replace("station:", ""));
    }
    stationCursor = stationList.list_complete ? undefined : stationList.cursor;
  } while (stationCursor);
  const fetchedCount = crawledSystemIds.size;
  const neverFetchedIds = [...allSystemIds].filter((id) => !crawledSystemIds.has(id));

  // Sample a subset of station data for recent crawls display (limit to 100)
  const recentCrawls: IngestStatusData["recent_crawls"] = [];
  const sampleIds = [...crawledSystemIds].slice(0, 100);
  for (let i = 0; i < sampleIds.length; i += BATCH) {
    const batch = sampleIds.slice(i, i + BATCH);
    const results = await Promise.all(
      batch.map((id) => kv.get(kvStationKey(id))),
    );
    for (let j = 0; j < batch.length; j++) {
      const raw = results[j];
      const sysId = batch[j]!;
      if (raw) {
        const data = JSON.parse(raw) as SystemStationData;
        recentCrawls.push({
          system_id: sysId,
          last_success_at: data.fetched_at,
          age: timeAgo(data.fetched_at),
          host: null,
          consecutive_fails: 0,
          last_content_hash: null,
        });
      }
    }
  }

  // Sort recent crawls by time
  recentCrawls.sort((a, b) => b.last_success_at.localeCompare(a.last_success_at));

  const data: IngestStatusData = {
    generated_at: new Date().toISOString(),
    n,
    summary: {
      total_systems: totalSystems,
      enabled: totalSystems,
      disabled: 0,
      with_successful_crawl: fetchedCount,
      never_fetched: neverFetchedIds.length,
      currently_failing: 0,
      total_consecutive_fails: 0,
      plan_dirty: false,
    },
    tiles: {
      plan_boxes: allBoxIds.length,
      existing_tiles: existingTileKeys.size,
      missing_tiles: missingTiles,
      orphan_tiles: orphanTiles,
    },
    recent_crawls: recentCrawls.slice(0, n),
    oldest_crawls: [...recentCrawls]
      .sort((a, b) => a.last_success_at.localeCompare(b.last_success_at))
      .slice(0, n),
    failing_systems: [],
    never_fetched: neverFetchedIds,
    upcoming_crawls: [],
  };

  if (wantsHtml) {
    return html(ingestStatusPageHtml(data));
  }
  return json(data);
}

// ── Systems directory ─────────────────────────────────────────────────

async function handleSystemsStatus(env: Env, url: URL, request: Request): Promise<Response> {
  const wantsHtml = wantsHtmlResponse(url, request);
  const kv = env.GBFS_KV;

  const catalog = await loadCatalog(kv);
  if (!catalog) {
    return jsonError(
      "Systems catalog not yet fetched. Hit /systems/refresh first.",
      404,
    );
  }

  const catalogMap = new Map<string, GbfsSystem>();
  for (const sys of catalog.systems) {
    catalogMap.set(sys.system_id, sys);
  }

  // Use kv.list() to find which systems have station data - paginate to get all
  const crawledIds = new Set<string>();
  let listCursor: string | undefined;
  do {
    const stationList = await kv.list({ prefix: "station:", cursor: listCursor });
    for (const key of stationList.keys) {
      crawledIds.add(key.name.replace("station:", ""));
    }
    listCursor = stationList.list_complete ? undefined : stationList.cursor;
  } while (listCursor);

  const crawled = crawledIds.size;
  const neverFetched = catalog.systems.length - crawled;

  // Sample up to 300 station records for display details
  const BATCH = 50;
  const MAX_SAMPLE = 300;
  const stationDataMap = new Map<string, SystemStationData>();
  const sampleIds = [...crawledIds].slice(0, MAX_SAMPLE);

  for (let i = 0; i < sampleIds.length; i += BATCH) {
    const batch = sampleIds.slice(i, i + BATCH);
    const results = await Promise.all(
      batch.map((id) => kv.get(kvStationKey(id))),
    );
    for (let j = 0; j < batch.length; j++) {
      if (results[j]) {
        stationDataMap.set(batch[j]!, JSON.parse(results[j]!) as SystemStationData);
      }
    }
  }

  const systems: SystemsPageData["systems"] = [];

  for (const [id, cat] of catalogMap) {
    const data = stationDataMap.get(id);
    const hasCrawled = crawledIds.has(id);
    const lastSuccess = data?.fetched_at ?? (hasCrawled ? "unknown" : null);

    let stationCount: number | null = null;
    let bikeCount: number | null = null;
    let lat: number | null = null;
    let lon: number | null = null;

    if (data) {
      const stations = data.station_information?.data?.stations;
      stationCount = stations?.length ?? 0;
      bikeCount = (data.free_bike_status?.data?.bikes ?? []).length;

      if (stations && stations.length > 0) {
        let sumLat = 0, sumLon = 0, count = 0;
        for (const s of stations) {
          const sLat = Number(s.lat);
          const sLon = Number(s.lon);
          if (isFinite(sLat) && isFinite(sLon)) {
            sumLat += sLat;
            sumLon += sLon;
            count++;
          }
        }
        if (count > 0) {
          lat = sumLat / count;
          lon = sumLon / count;
        }
      }
    }

    systems.push({
      system_id: id,
      name: cat.name ?? id,
      location: cat.location ?? "",
      country_code: cat.country_code ?? "",
      lat,
      lon,
      last_success_at: lastSuccess === "unknown" ? null : lastSuccess,
      last_success_age: data?.fetched_at ? timeAgo(data.fetched_at) : (hasCrawled ? "crawled" : null),
      last_failure_at: null,
      last_failure_age: null,
      station_count: stationCount,
      bike_count: bikeCount,
      consecutive_fails: 0,
      enabled: true,
    });
  }

  systems.sort((a, b) => a.name.localeCompare(b.name));

  const pageData: SystemsPageData = {
    generated_at: new Date().toISOString(),
    total: systems.length,
    crawled,
    never_fetched: neverFetched,
    failing: 0,
    systems,
  };

  if (wantsHtml) {
    return html(systemsPageHtml(pageData));
  }
  return json(pageData);
}

// ── Tile detail page ─────────────────────────────────────────────────

async function handleTileDetail(
  env: Env,
  boxId: string,
  url: URL,
  request: Request,
): Promise<Response> {
  const wantsHtml = wantsHtmlResponse(url, request);
  const kv = env.GBFS_KV;

  // Load tile metadata
  const metaRaw = await kv.get(kvTileMetaKey(boxId));
  if (!metaRaw) {
    if (wantsHtml) return html(errorPageHtml(`Tile "${boxId}" not found.`));
    return jsonError(`Tile "${boxId}" not found.`, 404);
  }
  const tileMeta = JSON.parse(metaRaw) as TileMeta;

  // Load cohorts, tile existence, and system-meta ages in parallel
  const systemIds = tileMeta.systems.map((s) => s.system_id);
  const [cohortsRaw, tileExists, ...metaResults] = await Promise.all([
    kv.get(KV_TILE_COHORTS),
    kv.get(kvTileKey(boxId), { type: "arrayBuffer" }).then((v) => v !== null),
    ...systemIds.map((id) => kv.get(kvSystemMetaKey(id))),
  ]);

  const cohorts: TileCohortMap = cohortsRaw ? JSON.parse(cohortsRaw) : {};
  const numCohorts = Object.keys(cohorts).length || DEFAULT_NUM_COHORTS;

  // Find this tile's cohort
  let tileCohort = -1;
  for (const [cohortStr, boxIds] of Object.entries(cohorts)) {
    if (boxIds.includes(boxId)) {
      tileCohort = Number(cohortStr);
      break;
    }
  }

  // Compute next crawl minute
  const currentMinute = new Date().getMinutes();
  let nextCrawl = tileCohort;
  if (tileCohort >= 0) {
    for (let m = currentMinute; m < currentMinute + 60; m++) {
      if (getCohortForMinute(m, numCohorts) === tileCohort) {
        nextCrawl = m % 60;
        break;
      }
    }
  }

  // Build station ages from lightweight system-meta (not full station data)
  const stationAges = new Map<string, { fetched_at: string | null; age: string | null }>();
  for (let i = 0; i < systemIds.length; i++) {
    const raw = metaResults[i];
    if (raw) {
      const meta = JSON.parse(raw as string) as SystemMeta;
      if (meta.fetched_at) {
        stationAges.set(systemIds[i]!, {
          fetched_at: meta.fetched_at,
          age: timeAgo(meta.fetched_at),
        });
      }
    }
  }

  // Compute bbox area (approximate km²)
  const { bbox, center } = tileMeta;
  const latSpanKm = (bbox.maxLat - bbox.minLat) * 111;
  const lonSpanKm = (bbox.maxLon - bbox.minLon) * 111 * Math.cos((center.lat * Math.PI) / 180);
  const bboxAreaKm2 = Math.round(latSpanKm * lonSpanKm);

  // City name from first system's location
  const city = tileMeta.systems[0]?.location ?? "Unknown";

  // Find adjacent tiles
  const tileMetaList = await kv.list({ prefix: KV_TILE_META_PREFIX });
  const tileMetaKeys = tileMetaList.keys.map((k) => k.name).filter((k) => k !== kvTileMetaKey(boxId));

  const BATCH = 50;
  const adjacentTiles: TileDetailData["adjacent_tiles"] = [];

  for (let i = 0; i < tileMetaKeys.length; i += BATCH) {
    const batch = tileMetaKeys.slice(i, i + BATCH);
    const results = await Promise.all(batch.map((k) => kv.get(k)));
    for (const raw of results) {
      if (!raw) continue;
      const other = JSON.parse(raw) as TileMeta;
      const dist = haversineKm(center.lat, center.lon, other.center.lat, other.center.lon);
      if (dist <= 200) {
        adjacentTiles.push({
          boxId: other.boxId,
          city: other.systems[0]?.location ?? "Unknown",
          center: other.center,
          distance_km: dist,
          systems_count: other.systems.length,
        });
      }
    }
  }
  adjacentTiles.sort((a, b) => a.distance_km - b.distance_km);

  const data: TileDetailData = {
    boxId,
    city,
    center,
    bbox,
    bbox_area_km2: bboxAreaKm2,
    cohort: tileCohort,
    next_crawl_minute: nextCrawl,
    has_tile_data: tileExists,
    systems: tileMeta.systems.map((s) => ({
      system_id: s.system_id,
      name: s.name,
      location: s.location,
      country_code: s.country_code,
      fetched_at: stationAges.get(s.system_id)?.fetched_at ?? null,
      fetched_age: stationAges.get(s.system_id)?.age ?? null,
    })),
    adjacent_tiles: adjacentTiles,
  };

  if (wantsHtml) {
    return html(tileDetailPageHtml(data));
  }
  return json(data);
}

// ── Tiles status page ────────────────────────────────────────────────

async function handleTilesStatus(env: Env, url: URL, request: Request): Promise<Response> {
  const wantsHtml = wantsHtmlResponse(url, request);
  const kv = env.GBFS_KV;

  // Load tile-cohorts and tile list in parallel
  const [cohortsRaw, tileList, tileMetaList] = await Promise.all([
    kv.get(KV_TILE_COHORTS),
    kv.list({ prefix: "tile:" }),
    kv.list({ prefix: KV_TILE_META_PREFIX }),
  ]);

  const cohorts: TileCohortMap = cohortsRaw ? JSON.parse(cohortsRaw) : {};
  const numCohorts = Object.keys(cohorts).length || DEFAULT_NUM_COHORTS;

  // Build boxId → cohort lookup
  const boxCohort = new Map<string, number>();
  for (const [cohortStr, boxIds] of Object.entries(cohorts)) {
    const cohort = Number(cohortStr);
    for (const boxId of boxIds) {
      boxCohort.set(boxId, cohort);
    }
  }

  // Existing tile binary data
  const existingTiles = new Set(
    tileList.keys
      .map((k) => k.name)
      .filter((name) => name !== KV_BOX_INDEX)
      .map((name) => name.replace("tile:", "")),
  );

  // Read tile metas in batches
  const tileMetaKeys = tileMetaList.keys.map((k) => k.name);
  const BATCH = 50;
  const allTileMetas: TileMeta[] = [];
  for (let i = 0; i < tileMetaKeys.length; i += BATCH) {
    const batch = tileMetaKeys.slice(i, i + BATCH);
    const results = await Promise.all(batch.map((k) => kv.get(k)));
    for (const raw of results) {
      if (raw) allTileMetas.push(JSON.parse(raw) as TileMeta);
    }
  }

  // Read lightweight system-meta for ages (~150 bytes each vs 10-500KB for full station data).
  // Pick one representative system per tile to stay well under 1000 subrequest limit.
  // (274 tiles + 274 metas + 3 list/get = ~551 reads, vs 1209 if we read all systems)
  const representativeIds = new Set<string>();
  for (const meta of allTileMetas) {
    if (meta.systems.length > 0) representativeIds.add(meta.systems[0]!.system_id);
  }

  const stationAges = new Map<string, string>(); // system_id → fetched_at
  const systemIds = [...representativeIds];
  for (let i = 0; i < systemIds.length; i += BATCH) {
    const batch = systemIds.slice(i, i + BATCH);
    const results = await Promise.all(
      batch.map((id) => kv.get(kvSystemMetaKey(id))),
    );
    for (let j = 0; j < batch.length; j++) {
      if (results[j]) {
        const meta = JSON.parse(results[j]!) as SystemMeta;
        if (meta.fetched_at) stationAges.set(batch[j]!, meta.fetched_at);
      }
    }
  }

  // Compute next crawl minute for each cohort
  const currentMinute = new Date().getMinutes();

  function nextCrawlMinute(cohort: number): number {
    // Find the next minute >= currentMinute where minute % numCohorts === cohort
    for (let m = currentMinute; m < currentMinute + 60; m++) {
      if (getCohortForMinute(m, numCohorts) === cohort) {
        return m % 60;
      }
    }
    return cohort; // fallback
  }

  // Build tile entries
  let totalSystems = 0;
  const tiles: TilesStatusData["tiles"] = allTileMetas
    .map((meta) => {
      const cohort = boxCohort.get(meta.boxId) ?? -1;
      const sysIds = meta.systems.map((s) => s.system_id);
      totalSystems += sysIds.length;

      // Compute oldest/newest station age from this tile's systems
      let oldest: string | null = null;
      let newest: string | null = null;
      for (const sId of sysIds) {
        const fetchedAt = stationAges.get(sId);
        if (fetchedAt) {
          if (!oldest || fetchedAt < oldest) oldest = fetchedAt;
          if (!newest || fetchedAt > newest) newest = fetchedAt;
        }
      }

      return {
        boxId: meta.boxId,
        cohort,
        next_crawl_minute: cohort >= 0 ? nextCrawlMinute(cohort) : -1,
        systems_count: sysIds.length,
        system_ids: sysIds,
        center: meta.center,
        bbox: meta.bbox,
        has_tile_data: existingTiles.has(meta.boxId),
        oldest_station_age: oldest ? timeAgo(oldest) : null,
        newest_station_age: newest ? timeAgo(newest) : null,
      };
    })
    .sort((a, b) => a.cohort - b.cohort || a.boxId.localeCompare(b.boxId));

  const data: TilesStatusData = {
    generated_at: new Date().toISOString(),
    total_tiles: tiles.length,
    total_systems: totalSystems,
    total_points: 0, // would require reading binary tiles, skip for efficiency
    num_cohorts: numCohorts,
    cycle_minutes: numCohorts,
    tiles,
  };

  if (wantsHtml) {
    return html(tilesStatusPageHtml(data));
  }
  return json(data);
}

// ── Cron: modulo tile enqueue ───────────────────────────────────────

async function enqueueTileCohort(env: Env): Promise<void> {
  // Load cohort map (cached in module scope for isolate reuse)
  if (!cachedCohorts) {
    const raw = await env.GBFS_KV.get(KV_TILE_COHORTS);
    if (!raw) return; // No cohorts yet — init hasn't run
    cachedCohorts = JSON.parse(raw) as TileCohortMap;
  }

  const minute = new Date().getMinutes();
  const numCohorts = Object.keys(cachedCohorts).length;
  if (numCohorts === 0) return;

  const cohort = getCohortForMinute(minute, numCohorts);
  const boxIds = cachedCohorts[cohort];
  if (!boxIds || boxIds.length === 0) return;

  for (const boxId of boxIds) {
    await env.CRAWL_QUEUE.send({ boxId } satisfies TileCrawlMessage);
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
  if (pathname === "/systems/status") return { handler: "systemsStatus" };
  if (pathname === "/bikeshare-systems") return { handler: "systemsStatus" };
  if (pathname === "/tiles/status") return { handler: "tilesStatus" };
  if (pathname === "/nearest") return { handler: "getNearest" };
  if (pathname === "/ingest/init") return { handler: "ingestInit" };
  if (pathname === "/ingest/status") return { handler: "ingestStatus" };
  if (pathname === "/ingest/run") return { handler: "ingestRun" };
  if (pathname === "/planner/run") return { handler: "plannerRun" };
  if (pathname === "/kv/clear") return { handler: "kvClear" };
  if (pathname === "/migrate/system-meta") return { handler: "migrateSystemMeta" };
  if (pathname === "/migrate/consolidate-meta") return { handler: "consolidateMeta" };

  const stationMatch = pathname.match(/^\/station\/([^/]+)$/);
  if (stationMatch) return { handler: "getStation", param: stationMatch[1] };

  const availMatch = pathname.match(/^\/availability\/([^/]+)$/);
  if (availMatch) return { handler: "getAvailability", param: availMatch[1] };

  const bikeshareSystemMatch = pathname.match(/^\/bikeshare-systems\/([^/]+)$/);
  if (bikeshareSystemMatch) return { handler: "bikeshareSystem", param: bikeshareSystemMatch[1] };

  const tileDetailMatch = pathname.match(/^\/tiles\/([^/]+)$/);
  if (tileDetailMatch) return { handler: "tileDetail", param: tileDetailMatch[1] };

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
            "GET /systems/status",
            "GET /tiles/status",
            "GET /tiles/:boxId",
            "GET /station/:system_id",
            "GET /availability/:system_id",
            "GET /nearest?lat=&lon=&k=",
            "GET /ingest/init",
            "GET /ingest/status?n=30",
            "GET /ingest/run?sync=true&limit=N",
            "GET /planner/run?sync=true",
          ],
        });
      case "getSystems":
        return handleGetSystems(env.GBFS_KV);
      case "refreshSystems":
        return handleRefreshSystems(env.GBFS_KV);
      case "systemsStatus":
        return handleSystemsStatus(env, url, request);
      case "tileDetail":
        return handleTileDetail(env, route.param!, url, request);
      case "tilesStatus":
        return handleTilesStatus(env, url, request);
      case "getStation":
        return handleGetStation(env.GBFS_KV, route.param!);
      case "getAvailability":
        return handleGetAvailability(env.GBFS_KV, route.param!);
      case "bikeshareSystem":
        return handleBikeshareSystem(env.GBFS_KV, route.param!, url, request);
      case "getNearest":
        return handleGetNearest(env.GBFS_KV, url);
      case "ingestInit":
        return handleIngestInit(env);
      case "ingestStatus":
        return handleIngestStatus(env, url, request);
      case "ingestRun":
        return handleIngestRun(env, url);
      case "plannerRun":
        return handlePlannerRun(env, url);
      case "kvClear":
        return handleKvClear(env, url);
      case "migrateSystemMeta":
        return handleMigrateSystemMeta(env, url);
      case "consolidateMeta":
        return handleConsolidateMeta(env);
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
      // Daily: refresh catalog, probe dead systems, then replan
      ctx.waitUntil(
        (async () => {
          const catalog = await refreshCatalog(env.GBFS_KV);
          await probeDeadSystems(env.GBFS_KV, catalog);
          await runPlanner(env);
          cachedCohorts = null; // Invalidate so next cron picks up new map
        })(),
      );
    } else {
      // Every minute: enqueue tile cohort
      ctx.waitUntil(enqueueTileCohort(env));
    }
  },

  async queue(
    batch: MessageBatch<TileCrawlMessage>,
    env: Env,
  ): Promise<void> {
    for (const msg of batch.messages) {
      try {
        await handleTileCrawl(msg.body.boxId, env);
        msg.ack();
      } catch {
        msg.retry();
      }
    }
  },
};
