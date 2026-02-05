/**
 * Dead-system tracking and daily probing.
 *
 * Systems that completely fail 3+ consecutive crawl cycles are "dead" —
 * stripped from tile manifests so they cost zero during normal crawls.
 *
 * Once per day the probe step tests each dead system with a lightweight
 * HTTP request. Systems that respond are removed from the dead set so the
 * planner re-includes them in tile manifests.
 */

import type { SystemsCatalog } from "../types/gbfs.js";

// ── Types ────────────────────────────────────────────────────────────

export interface DeadSystemEntry {
  /** When this system was first marked dead (ISO-8601). */
  since: string;
  /** When the last daily probe was attempted (ISO-8601). */
  last_checked: string;
}

/** Map of system_id → dead-system metadata, stored as JSON at KV_DEAD_SYSTEMS. */
export type DeadSystemsMap = Record<string, DeadSystemEntry>;

// ── Constants ────────────────────────────────────────────────────────

export const KV_DEAD_SYSTEMS = "dead-systems";

/** After this many consecutive complete failures, a system is dead. */
export const DEAD_THRESHOLD = 3;

/** Timeout for daily probe requests (ms). */
const PROBE_TIMEOUT_MS = 5_000;

/** Max concurrent probe requests. */
const PROBE_CONCURRENCY = 20;

// ── KV helpers ───────────────────────────────────────────────────────

/** Minimal KV interface matching both KVNamespace and test mocks. */
interface KVLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

/** Read the dead-systems map from KV. Returns empty map if not set. */
export async function getDeadSystems(kv: KVLike): Promise<DeadSystemsMap> {
  const raw = await kv.get(KV_DEAD_SYSTEMS);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as DeadSystemsMap;
  } catch {
    return {};
  }
}

/** Write the dead-systems map to KV. */
export async function putDeadSystems(
  kv: KVLike,
  map: DeadSystemsMap,
): Promise<void> {
  await kv.put(KV_DEAD_SYSTEMS, JSON.stringify(map));
}

// ── Probe ────────────────────────────────────────────────────────────

/**
 * Probe a single URL with a short timeout.
 * Returns true if the endpoint responds with HTTP 200.
 */
export async function probeUrl(url: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    return resp.ok;
  } catch {
    return false;
  }
}

/**
 * Daily probe: test every dead system's discovery URL.
 *
 * - Systems that respond 200 → removed from dead set (planner will include them).
 * - Systems that still fail → kept in dead set with updated last_checked.
 *
 * Returns the updated dead-systems map (already written to KV).
 */
export async function probeDeadSystems(
  kv: KVLike,
  catalog: SystemsCatalog,
): Promise<{ recovered: string[]; stillDead: string[] }> {
  const deadMap = await getDeadSystems(kv);
  const deadIds = Object.keys(deadMap);
  if (deadIds.length === 0) {
    return { recovered: [], stillDead: [] };
  }

  // Build a lookup from system_id → auto_discovery_url
  const urlMap = new Map<string, string>();
  for (const sys of catalog.systems) {
    urlMap.set(sys.system_id, sys.auto_discovery_url);
  }

  const recovered: string[] = [];
  const stillDead: string[] = [];
  const now = new Date().toISOString();

  // Probe in batches to limit concurrency
  for (let i = 0; i < deadIds.length; i += PROBE_CONCURRENCY) {
    const batch = deadIds.slice(i, i + PROBE_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (id) => {
        const url = urlMap.get(id);
        if (!url) {
          // System removed from catalog — clean up dead entry
          return { id, alive: true };
        }
        const alive = await probeUrl(url);
        return { id, alive };
      }),
    );

    for (const { id, alive } of results) {
      if (alive) {
        delete deadMap[id];
        recovered.push(id);
      } else {
        deadMap[id]!.last_checked = now;
        stillDead.push(id);
      }
    }
  }

  await putDeadSystems(kv, deadMap);
  return { recovered, stillDead };
}
