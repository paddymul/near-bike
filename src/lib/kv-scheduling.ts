/**
 * KV-based scheduling state for Cloudflare Workers ingest.
 *
 * Replaces the SQLite system_config table with KV entries.
 * Each system's scheduling state is stored as a JSON value at
 * `schedule:{system_id}`. A `schedule:index` key stores the list
 * of all managed system IDs for enumeration.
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

/** Minimal KV interface — works with both real KVNamespace and mocks. */
export interface KVStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

// ── KV key conventions ───────────────────────────────────────────────

const SCHEDULE_PREFIX = "schedule:";
const SCHEDULE_INDEX = "schedule:index";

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

// ── Read / write helpers ─────────────────────────────────────────────

/** Read one system's scheduling state from KV. */
export async function getScheduleEntry(
  kv: KVStore,
  systemId: string,
): Promise<ScheduleEntry | null> {
  const raw = await kv.get(scheduleKey(systemId));
  if (!raw) return null;
  return JSON.parse(raw) as ScheduleEntry;
}

/** Write one system's scheduling state to KV. */
export async function putScheduleEntry(
  kv: KVStore,
  entry: ScheduleEntry,
): Promise<void> {
  await kv.put(scheduleKey(entry.system_id), JSON.stringify(entry));
}

/** Read the schedule index (list of all managed system IDs). */
export async function getScheduleIndex(kv: KVStore): Promise<string[]> {
  const raw = await kv.get(SCHEDULE_INDEX);
  if (!raw) return [];
  return JSON.parse(raw) as string[];
}

/** Write the schedule index. */
export async function putScheduleIndex(
  kv: KVStore,
  systemIds: string[],
): Promise<void> {
  await kv.put(SCHEDULE_INDEX, JSON.stringify(systemIds));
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
 * Reads the schedule index, then batch-reads all entries.
 * Filters by isSystemDue().
 */
export async function listDueSystems(
  kv: KVStore,
  now: Date,
): Promise<ScheduleEntry[]> {
  const systemIds = await getScheduleIndex(kv);
  if (systemIds.length === 0) return [];

  const entries: ScheduleEntry[] = [];
  // Read all entries (KV reads are fast, ~1-2ms each)
  for (const id of systemIds) {
    const entry = await getScheduleEntry(kv, id);
    if (entry && isSystemDue(entry, now)) {
      entries.push(entry);
    }
  }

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
  const entry = await getScheduleEntry(kv, systemId);
  if (!entry) return;

  entry.last_success_at = now;
  entry.consecutive_fails = 0;
  if (contentHash !== undefined) {
    entry.last_content_hash = contentHash;
  }

  await putScheduleEntry(kv, entry);
}

/** Record a failed fetch for a system. */
export async function recordFailure(
  kv: KVStore,
  systemId: string,
  now: string,
): Promise<void> {
  const entry = await getScheduleEntry(kv, systemId);
  if (!entry) return;

  entry.last_failure_at = now;
  entry.consecutive_fails += 1;

  await putScheduleEntry(kv, entry);
}

// ── Initialization ───────────────────────────────────────────────────

/**
 * Initialize schedule entries for all systems in the catalog.
 *
 * Creates a ScheduleEntry for each system that doesn't already have one.
 * Updates the schedule index with the full list of system IDs.
 *
 * @returns Number of newly created entries.
 */
export async function initializeSchedules(
  kv: KVStore,
  catalog: SystemsCatalog,
): Promise<number> {
  const systemIds = catalog.systems.map((s) => s.system_id);
  let created = 0;

  // Process in parallel batches to avoid sequential KV round-trip stalls.
  const BATCH = 50;
  for (let i = 0; i < catalog.systems.length; i += BATCH) {
    const batch = catalog.systems.slice(i, i + BATCH);
    const results = await Promise.all(
      batch.map(async (system) => {
        const existing = await getScheduleEntry(kv, system.system_id);
        if (!existing) {
          await putScheduleEntry(kv, defaultScheduleEntry(system));
          return 1;
        }
        return 0;
      }),
    );
    created += results.reduce((sum, n) => sum + n, 0);
  }

  await putScheduleIndex(kv, systemIds);
  return created;
}
