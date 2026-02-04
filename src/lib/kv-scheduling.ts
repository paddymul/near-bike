/**
 * KV-based scheduling state for Cloudflare Workers ingest.
 *
 * All schedule entries are stored in a single KV value at `schedule:all`
 * as a JSON object keyed by system_id. This keeps every operation within
 * Cloudflare Workers' 1 000-subrequest limit regardless of catalog size.
 *
 * Reuses the pure scheduling functions from ingest-scheduler.ts
 * (getInterval, isDue, getBackoffMs) without modification.
 */

import {
  getInterval,
  isDue,
  getBackoffMs,
  extractHost,
  type IntervalConfig,
} from "./ingest-scheduler.js";
import type { GbfsSystem, SystemsCatalog } from "../types/gbfs.js";

// ── Types ────────────────────────────────────────────────────────────

/** Per-system scheduling state stored in KV. */
export interface ScheduleEntry extends IntervalConfig {
  system_id: string;
  enabled: boolean;
  priority: number;
  last_success_at: string | null;
  last_failure_at: string | null;
  consecutive_fails: number;
  host: string | null;
  /** SHA-256 of station_information feed for change detection. */
  last_content_hash: string | null;
}

/** All schedule entries, keyed by system_id. */
export type ScheduleMap = Record<string, ScheduleEntry>;

/** Minimal KV interface — works with both real KVNamespace and mocks. */
export interface KVStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

// ── KV key conventions ───────────────────────────────────────────────

const SCHEDULE_KEY = "schedule:all";

// Keep the old key helpers exported for backward compat / tests
const SCHEDULE_PREFIX = "schedule:";
export function scheduleKey(systemId: string): string {
  return `${SCHEDULE_PREFIX}${systemId}`;
}

// ── Default schedule values ──────────────────────────────────────────

function defaultScheduleEntry(system: GbfsSystem): ScheduleEntry {
  return {
    system_id: system.system_id,
    enabled: true,
    priority: 5,
    base_interval_s: 300,
    rush_interval_s: 120,
    quiet_interval_s: 900,
    last_success_at: null,
    last_failure_at: null,
    consecutive_fails: 0,
    host: extractHost(system.auto_discovery_url),
    last_content_hash: null,
  };
}

// ── Bulk read / write ────────────────────────────────────────────────

/** Load the full schedule map from KV (single read). */
export async function getAllSchedules(kv: KVStore): Promise<ScheduleMap> {
  const raw = await kv.get(SCHEDULE_KEY);
  if (!raw) return {};
  return JSON.parse(raw) as ScheduleMap;
}

/** Persist the full schedule map to KV (single write). */
export async function putAllSchedules(
  kv: KVStore,
  map: ScheduleMap,
): Promise<void> {
  await kv.put(SCHEDULE_KEY, JSON.stringify(map));
}

// ── Per-entry helpers (operate on in-memory map) ─────────────────────

/** Read one system's scheduling state from KV. */
export async function getScheduleEntry(
  kv: KVStore,
  systemId: string,
): Promise<ScheduleEntry | null> {
  const map = await getAllSchedules(kv);
  return map[systemId] ?? null;
}

/** Write one system's scheduling state to KV (read-modify-write). */
export async function putScheduleEntry(
  kv: KVStore,
  entry: ScheduleEntry,
): Promise<void> {
  const map = await getAllSchedules(kv);
  map[entry.system_id] = entry;
  await putAllSchedules(kv, map);
}

/** Read the schedule index (list of all managed system IDs). */
export async function getScheduleIndex(kv: KVStore): Promise<string[]> {
  const map = await getAllSchedules(kv);
  return Object.keys(map);
}

/** Write the schedule index — no-op, kept for API compat. */
export async function putScheduleIndex(
  _kv: KVStore,
  _systemIds: string[],
): Promise<void> {
  // Index is implicit in the schedule map keys — nothing to do.
}

// ── Scheduling decisions ─────────────────────────────────────────────

/** Check if a system is due for fetching. */
export function isSystemDue(entry: ScheduleEntry, now: Date): boolean {
  if (!entry.enabled) return false;

  // Exponential backoff on failures
  const backoff = getBackoffMs(entry.consecutive_fails);
  if (backoff > 0 && entry.last_failure_at) {
    const elapsed = now.getTime() - new Date(entry.last_failure_at).getTime();
    if (elapsed < backoff) return false;
  }

  const interval = getInterval(entry, now);
  return isDue(entry.last_success_at, interval, now);
}

/**
 * Read all schedule entries and return those that are due for fetching.
 *
 * Single KV read, then in-memory filter.
 */
export async function listDueSystems(
  kv: KVStore,
  now: Date,
): Promise<ScheduleEntry[]> {
  const map = await getAllSchedules(kv);
  const entries = Object.values(map).filter((entry) => isSystemDue(entry, now));

  // Sort by priority (lower = higher priority)
  entries.sort((a, b) => a.priority - b.priority);
  return entries;
}

// ── State updates ────────────────────────────────────────────────────

/** Record a successful fetch for a system. */
export async function recordSuccess(
  kv: KVStore,
  systemId: string,
  now: string,
  contentHash?: string,
): Promise<void> {
  const map = await getAllSchedules(kv);
  const entry = map[systemId];
  if (!entry) return;

  entry.last_success_at = now;
  entry.consecutive_fails = 0;
  if (contentHash !== undefined) {
    entry.last_content_hash = contentHash;
  }

  await putAllSchedules(kv, map);
}

/** Record a failed fetch for a system. */
export async function recordFailure(
  kv: KVStore,
  systemId: string,
  now: string,
): Promise<void> {
  const map = await getAllSchedules(kv);
  const entry = map[systemId];
  if (!entry) return;

  entry.last_failure_at = now;
  entry.consecutive_fails += 1;

  await putAllSchedules(kv, map);
}

// ── Initialization ───────────────────────────────────────────────────

/**
 * Initialize schedule entries for all systems in the catalog.
 *
 * Loads the full schedule map (1 KV read), adds missing systems,
 * then writes back (1 KV write). Stays well within subrequest limits.
 *
 * @returns Number of newly created entries.
 */
export async function initializeSchedules(
  kv: KVStore,
  catalog: SystemsCatalog,
): Promise<number> {
  const map = await getAllSchedules(kv);
  let created = 0;

  for (const system of catalog.systems) {
    if (!map[system.system_id]) {
      map[system.system_id] = defaultScheduleEntry(system);
      created++;
    }
  }

  await putAllSchedules(kv, map);
  return created;
}
