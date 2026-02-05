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
 *   GET /ingest/status?n=               — ingest dashboard (HTML for browsers, JSON for API)
 *   GET /ingest/run?sync=true&limit=N  — fetch due systems inline (local dev)
 *   GET /systems/status                — systems directory (HTML for browsers, JSON for API)
 *   GET /planner/run?sync=true         — run planner + build tiles inline (local dev)
 *
 * Crons:
 *   *\/5 * * * *    — every 5 min: enqueue due systems for ingest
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
  ingestStatusPageHtml,
  systemsPageHtml,
  type IngestStatusData,
  type SystemsPageData,
} from "./pages.js";
import {
  listDueSystems,
  initializeSchedules,
  getAllSchedules,
  putAllSchedules,
  type KVStore,
  type ScheduleEntry,
  type ScheduleMap,
} from "../src/lib/kv-scheduling.js";
import { getInterval, getBackoffMs } from "../src/lib/ingest-scheduler.js";
import { handleIngestMessage, type IngestMessage, type BatchContext } from "./ingest.js";
import { runPlannerIfDirty, runPlanner, type TileBuildMessage } from "./planner.js";
import { handleTileBuildMessage, buildSingleTile, rebuildBoxIndex } from "./tile-builder.js";
import type { MetaBoxAssignment, SystemMeta } from "../src/lib/box-assign-meta.js";

// ── KV keys for batch context ───────────────────────────────────────
const META_ALL = "meta:all";
const PLAN_DIRTY = "plan:dirty";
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
  // Browsers send Accept: text/html,... — treat as HTML request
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

/** Human-readable duration until a future timestamp. */
function timeUntil(futureMs: number, nowMs: number): string {
  const ms = futureMs - nowMs;
  if (ms <= 0) return "now";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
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

async function handleIngestStatus(env: Env, url: URL, request: Request): Promise<Response> {
  const n = Math.min(
    Math.max(parseInt(url.searchParams.get("n") ?? "30", 10) || 30, 1),
    500,
  );
  const wantsHtml = wantsHtmlResponse(url, request);

  // Load all schedule entries (single KV read)
  const kv = env.GBFS_KV as unknown as KVStore;
  const scheduleMap = await getAllSchedules(kv);
  const entries: ScheduleEntry[] = Object.values(scheduleMap);

  // Load plan, dirty flag, tile list in parallel
  const [planRaw, dirtyFlag, tileList] = await Promise.all([
    env.GBFS_KV.get("plan:boxes"),
    env.GBFS_KV.get("plan:dirty"),
    env.GBFS_KV.list({ prefix: "tile:" }),
  ]);

  const plan: MetaBoxAssignment[] = planRaw ? JSON.parse(planRaw) : [];
  const existingTileKeys = new Set(
    tileList.keys
      .map((k) => k.name)
      .filter((name) => name !== "tile:box-index"),
  );

  // Tile status
  const planBoxIds = plan.map((b) => b.boxId);
  const missingTiles = planBoxIds.filter(
    (id) => !existingTileKeys.has(`tile:${id}`),
  );
  const orphanTiles = [...existingTileKeys].filter(
    (key) => !planBoxIds.includes(key.replace("tile:", "")),
  );

  // Summary counts
  const enabled = entries.filter((e) => e.enabled).length;
  const withSuccess = entries.filter((e) => e.last_success_at !== null);
  const neverFetchedList = entries
    .filter((e) => e.last_success_at === null)
    .map((e) => e.system_id);
  const failing = entries.filter((e) => e.consecutive_fails > 0);
  const totalConsecutiveFails = failing.reduce(
    (sum, e) => sum + e.consecutive_fails,
    0,
  );

  // Recent crawls (newest first)
  const recentCrawls = entries
    .filter((e) => e.last_success_at !== null)
    .sort((a, b) => b.last_success_at!.localeCompare(a.last_success_at!))
    .slice(0, n)
    .map((e) => ({
      system_id: e.system_id,
      last_success_at: e.last_success_at!,
      age: timeAgo(e.last_success_at!),
      host: e.host,
      consecutive_fails: e.consecutive_fails,
      last_content_hash: e.last_content_hash,
    }));

  // Oldest crawls (oldest first) — re-filter from entries to avoid sort mutation
  const oldestCrawls = entries
    .filter((e) => e.last_success_at !== null)
    .sort((a, b) => a.last_success_at!.localeCompare(b.last_success_at!))
    .slice(0, n)
    .map((e) => ({
      system_id: e.system_id,
      last_success_at: e.last_success_at!,
      age: timeAgo(e.last_success_at!),
      host: e.host,
      consecutive_fails: e.consecutive_fails,
    }));

  // Failing systems (most failures first)
  const failingSystems = failing
    .sort((a, b) => b.consecutive_fails - a.consecutive_fails)
    .map((e) => ({
      system_id: e.system_id,
      consecutive_fails: e.consecutive_fails,
      last_failure_at: e.last_failure_at,
      last_success_at: e.last_success_at,
      host: e.host,
      enabled: e.enabled,
    }));

  // Upcoming crawl targets: systems not yet due, sorted by next-due time
  const now = new Date();
  const nowMs = now.getTime();
  const upcoming = entries
    .filter((e) => e.enabled && e.last_success_at !== null)
    .map((e) => {
      const intervalS = getInterval(e, now);
      const lastMs = new Date(e.last_success_at!).getTime();
      // Account for backoff on failing systems
      const backoffMs = getBackoffMs(e.consecutive_fails);
      const nextDueMs = Math.max(
        lastMs + intervalS * 1000,
        e.last_failure_at ? new Date(e.last_failure_at).getTime() + backoffMs : 0,
      );
      return {
        system_id: e.system_id,
        last_success_at: e.last_success_at!,
        interval_s: intervalS,
        next_due_at: new Date(nextDueMs).toISOString(),
        due_in: timeUntil(nextDueMs, nowMs),
        overdue: nextDueMs <= nowMs,
        host: e.host,
      };
    })
    .sort((a, b) => a.next_due_at.localeCompare(b.next_due_at))
    .slice(0, n);

  const data: IngestStatusData = {
    generated_at: new Date().toISOString(),
    n,
    summary: {
      total_systems: entries.length,
      enabled,
      disabled: entries.length - enabled,
      with_successful_crawl: withSuccess.length,
      never_fetched: neverFetchedList.length,
      currently_failing: failing.length,
      total_consecutive_fails: totalConsecutiveFails,
      plan_dirty: dirtyFlag === "1",
    },
    tiles: {
      plan_boxes: plan.length,
      existing_tiles: existingTileKeys.size,
      missing_tiles: missingTiles,
      orphan_tiles: orphanTiles,
    },
    recent_crawls: recentCrawls,
    oldest_crawls: oldestCrawls,
    failing_systems: failingSystems,
    never_fetched: neverFetchedList,
    upcoming_crawls: upcoming,
  };

  if (wantsHtml) {
    return html(ingestStatusPageHtml(data));
  }
  return json(data);
}

// ── Systems directory ─────────────────────────────────────────────────

async function handleSystemsStatus(env: Env, url: URL, request: Request): Promise<Response> {
  const wantsHtml = wantsHtmlResponse(url, request);

  const catalog = await loadCatalog(env.GBFS_KV);
  if (!catalog) {
    return jsonError(
      "Systems catalog not yet fetched. Hit /systems/refresh first.",
      404,
    );
  }

  // Build a lookup map: system_id → GbfsSystem
  const catalogMap = new Map<string, (typeof catalog.systems)[0]>();
  for (const sys of catalog.systems) {
    catalogMap.set(sys.system_id, sys);
  }

  // Load schedule entries (single KV read)
  const kv = env.GBFS_KV as unknown as KVStore;
  const allSchedules = await getAllSchedules(kv);
  const systemIds = Object.keys(allSchedules);
  const scheduleMap = new Map<string, ScheduleEntry>(
    Object.entries(allSchedules),
  );

  // Load all meta entries from single KV key (1 read)
  const metaRaw = await env.GBFS_KV.get("meta:all");
  const metaMap = new Map<string, SystemMeta>(
    metaRaw ? Object.entries(JSON.parse(metaRaw) as Record<string, SystemMeta>) : [],
  );

  // Use the union of catalog + schedule IDs to cover everything
  const allIds = new Set([...catalogMap.keys(), ...systemIds]);

  let crawled = 0;
  let neverFetched = 0;
  let failing = 0;

  const systems: SystemsPageData["systems"] = [];

  for (const id of allIds) {
    const cat = catalogMap.get(id);
    const sched = scheduleMap.get(id);
    const meta = metaMap.get(id);

    const lastSuccess = sched?.last_success_at ?? null;
    const lastFailure = sched?.last_failure_at ?? null;

    if (lastSuccess) crawled++;
    else neverFetched++;
    if (sched && sched.consecutive_fails > 0) failing++;

    systems.push({
      system_id: id,
      name: cat?.name ?? id,
      location: cat?.location ?? "",
      country_code: cat?.country_code ?? "",
      lat: meta?.centroid.lat ?? null,
      lon: meta?.centroid.lon ?? null,
      last_success_at: lastSuccess,
      last_success_age: lastSuccess ? timeAgo(lastSuccess) : null,
      last_failure_at: lastFailure,
      last_failure_age: lastFailure ? timeAgo(lastFailure) : null,
      station_count: meta?.station_count ?? null,
      bike_count: meta?.bike_count ?? null,
      consecutive_fails: sched?.consecutive_fails ?? 0,
      enabled: sched?.enabled ?? true,
    });
  }

  // Sort alphabetically by name
  systems.sort((a, b) => a.name.localeCompare(b.name));

  const data: SystemsPageData = {
    generated_at: new Date().toISOString(),
    total: systems.length,
    crawled,
    never_fetched: neverFetched,
    failing,
    systems,
  };

  if (wantsHtml) {
    return html(systemsPageHtml(data));
  }
  return json(data);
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

/**
 * One-time migration: consolidate individual meta:{id} keys into meta:all.
 * Uses KV.list() (1 subrequest per page of 1000) + batch reads.
 * Safe to re-run — merges into existing meta:all.
 */
async function handleMigrateMeta(env: Env): Promise<Response> {
  const kv = env.GBFS_KV;

  // Load existing meta:all (if any)
  const existingRaw = await kv.get("meta:all");
  const metaMap: Record<string, unknown> = existingRaw ? JSON.parse(existingRaw) : {};

  // List individual meta: keys (excluding meta:all)
  let migrated = 0;
  let cursor: string | undefined;
  do {
    const result = await kv.list({ prefix: "meta:", cursor });
    const keys = result.keys
      .map((k) => k.name)
      .filter((name) => name !== "meta:all");

    // Read values in batches of 50
    for (let i = 0; i < keys.length; i += 50) {
      const batch = keys.slice(i, i + 50);
      const values = await Promise.all(batch.map((k) => kv.get(k)));
      for (let j = 0; j < batch.length; j++) {
        if (values[j]) {
          const systemId = batch[j].slice(5); // strip "meta:" prefix
          metaMap[systemId] = JSON.parse(values[j]!);
          migrated++;
        }
      }
    }

    cursor = result.list_complete ? undefined : result.cursor;
  } while (cursor);

  // Write consolidated meta:all
  await kv.put("meta:all", JSON.stringify(metaMap));

  return json({
    ok: true,
    migrated,
    total_in_meta_all: Object.keys(metaMap).length,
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

  // Split into never-fetched and existing, then allocate slots to each.
  // At most half the batch goes to never-fetched systems so existing
  // systems still get re-crawled (avoids starvation when many are new).
  // Unused slots from one group spill into the other.
  const neverFetched = due
    .filter((e) => e.last_success_at === null)
    .sort((a, b) => a.priority - b.priority);
  const existing = due
    .filter((e) => e.last_success_at !== null)
    .sort((a, b) => a.priority - b.priority);

  const maxNew = Math.ceil(limit / 2);
  const newSlice = neverFetched.slice(0, maxNew);
  const existSlice = existing.slice(0, limit - newSlice.length);
  // If existing didn't fill its slots, give remaining to never-fetched
  const batch = [
    ...newSlice,
    ...existSlice,
    ...neverFetched.slice(newSlice.length, limit - newSlice.length - existSlice.length),
  ].slice(0, limit);
  const neverFetchedInBatch = batch.filter(
    (e) => e.last_success_at === null,
  ).length;

  // Pre-load shared state for the batch (same pattern as queue handler)
  const [scheduleMap, metaRaw, dirtyRaw] = await Promise.all([
    getAllSchedules(kv),
    env.GBFS_KV.get(META_ALL),
    env.GBFS_KV.get(PLAN_DIRTY),
  ]);

  const ctx: BatchContext = {
    scheduleMap,
    metaMap: metaRaw ? (JSON.parse(metaRaw) as Record<string, SystemMeta>) : {},
    planDirty: dirtyRaw === "1",
  };

  const wasDirtyBefore = ctx.planDirty;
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
      await handleIngestMessage(msg, env, ctx);
      fetched++;
    } catch {
      failed++;
    }
  }

  // Write shared state back to KV
  await Promise.all([
    putAllSchedules(kv, ctx.scheduleMap),
    env.GBFS_KV.put(META_ALL, JSON.stringify(ctx.metaMap)),
    ...(ctx.planDirty && !wasDirtyBefore
      ? [env.GBFS_KV.put(PLAN_DIRTY, "1")]
      : []),
  ]);

  return json({
    ok: true,
    due_systems: due.length,
    fetched,
    failed,
    limit,
    never_fetched_in_batch: neverFetchedInBatch,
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
  if (pathname === "/systems/status") return { handler: "systemsStatus" };
  if (pathname === "/nearest") return { handler: "getNearest" };
  if (pathname === "/ingest/init") return { handler: "ingestInit" };
  if (pathname === "/ingest/status") return { handler: "ingestStatus" };
  if (pathname === "/ingest/run") return { handler: "ingestRun" };
  if (pathname === "/planner/run") return { handler: "plannerRun" };
  if (pathname === "/migrate/meta") return { handler: "migrateMeta" };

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
            "GET /systems/status",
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
      case "getStation":
        return handleGetStation(env.GBFS_KV, route.param!);
      case "getAvailability":
        return handleGetAvailability(env.GBFS_KV, route.param!);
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
      case "migrateMeta":
        return handleMigrateMeta(env);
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
      // Every 5 min: enqueue due systems
      ctx.waitUntil(enqueueDueSystems(env));
    }
  },

  async queue(
    batch: MessageBatch<IngestMessage | TileBuildMessage>,
    env: Env,
  ): Promise<void> {
    // Separate ingest messages from tile build messages
    const ingestMsgs: Array<{ msg: Message<IngestMessage>; body: IngestMessage }> = [];
    const tileMsgs: Array<{ msg: Message<TileBuildMessage>; body: TileBuildMessage }> = [];

    for (const msg of batch.messages) {
      const body = msg.body;
      if ("auto_discovery_url" in body) {
        ingestMsgs.push({ msg: msg as Message<IngestMessage>, body: body as IngestMessage });
      } else if ("system_ids" in body) {
        tileMsgs.push({ msg: msg as Message<TileBuildMessage>, body: body as TileBuildMessage });
      } else {
        msg.ack(); // Unknown message type — discard
      }
    }

    // ── Batched ingest processing ─────────────────────────────────
    // Load shared state once for the entire batch (3 KV reads),
    // process all messages (mutating in-memory maps), then write
    // back once (up to 3 KV writes). This replaces 4N reads + 4N
    // writes with 3 reads + 3 writes per batch.
    if (ingestMsgs.length > 0) {
      const kv = env.GBFS_KV as unknown as KVStore;

      // Load shared state in parallel (3 KV reads)
      const [scheduleMap, metaRaw, dirtyRaw] = await Promise.all([
        getAllSchedules(kv),
        env.GBFS_KV.get(META_ALL),
        env.GBFS_KV.get(PLAN_DIRTY),
      ]);

      const ctx: BatchContext = {
        scheduleMap,
        metaMap: metaRaw ? (JSON.parse(metaRaw) as Record<string, SystemMeta>) : {},
        planDirty: dirtyRaw === "1",
      };

      const wasDirtyBefore = ctx.planDirty;

      // Process each ingest message, mutating ctx in-place
      for (const { msg, body } of ingestMsgs) {
        try {
          await handleIngestMessage(body, env, ctx);
          msg.ack();
        } catch {
          msg.retry();
        }
      }

      // Write shared state back to KV (up to 3 KV writes)
      await Promise.all([
        putAllSchedules(kv, ctx.scheduleMap),
        env.GBFS_KV.put(META_ALL, JSON.stringify(ctx.metaMap)),
        // Only write plan:dirty if it changed from false → true
        ...(ctx.planDirty && !wasDirtyBefore
          ? [env.GBFS_KV.put(PLAN_DIRTY, "1")]
          : []),
      ]);
    }

    // ── Tile build processing (no batching needed — low volume) ───
    for (const { msg, body } of tileMsgs) {
      try {
        await handleTileBuildMessage(body, env);
        msg.ack();
      } catch {
        msg.retry();
      }
    }
  },
};
