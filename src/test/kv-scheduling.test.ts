import { describe, it, expect, beforeEach } from "vitest";
import {
  getScheduleEntry,
  putScheduleEntry,
  getScheduleIndex,
  putScheduleIndex,
  isSystemDue,
  listDueSystems,
  recordSuccess,
  recordFailure,
  initializeSchedules,
  scheduleKey,
  type ScheduleEntry,
  type KVStore,
} from "../lib/kv-scheduling.js";
import type { SystemsCatalog, GbfsSystem } from "../types/gbfs.js";

/** In-memory KV mock. */
function createMockKV(): KVStore {
  const store = new Map<string, string>();
  return {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
}

function makeEntry(overrides: Partial<ScheduleEntry> = {}): ScheduleEntry {
  return {
    system_id: "paris",
    enabled: true,
    priority: 5,
    base_interval_s: 300,
    rush_interval_s: 120,
    quiet_interval_s: 900,
    last_success_at: null,
    last_failure_at: null,
    consecutive_fails: 0,
    host: "api.example.com",
    last_content_hash: null,
    ...overrides,
  };
}

function makeSystem(id: string): GbfsSystem {
  return {
    country_code: "FR",
    name: id,
    location: "Test",
    system_id: id,
    url: `https://${id}.example.com`,
    auto_discovery_url: `https://api.${id}.example.com/gbfs.json`,
    supported_versions: [],
    auth_info_url: null,
    auth_type: null,
    auth_param_name: null,
  };
}

describe("kv-scheduling", () => {
  let kv: KVStore;

  beforeEach(() => {
    kv = createMockKV();
  });

  describe("read/write", () => {
    it("round-trips a schedule entry", async () => {
      const entry = makeEntry();
      await putScheduleEntry(kv, entry);
      const result = await getScheduleEntry(kv, "paris");
      expect(result).toEqual(entry);
    });

    it("returns null for missing entry", async () => {
      expect(await getScheduleEntry(kv, "nonexistent")).toBeNull();
    });

    it("derives schedule index from stored entries", async () => {
      // Index is now derived from the keys of the schedule map,
      // so we need actual entries to get a non-empty index.
      await putScheduleEntry(kv, makeEntry({ system_id: "paris" }));
      await putScheduleEntry(kv, makeEntry({ system_id: "berlin" }));
      await putScheduleEntry(kv, makeEntry({ system_id: "tokyo" }));
      const result = await getScheduleIndex(kv);
      expect(result.sort()).toEqual(["berlin", "paris", "tokyo"]);
    });

    it("returns empty array for missing index", async () => {
      expect(await getScheduleIndex(kv)).toEqual([]);
    });
  });

  describe("isSystemDue", () => {
    it("returns true for a never-fetched system", () => {
      const entry = makeEntry({ last_success_at: null });
      const now = new Date("2026-02-02T12:00:00Z");
      expect(isSystemDue(entry, now)).toBe(true);
    });

    it("returns false for a recently-fetched system", () => {
      const entry = makeEntry({
        last_success_at: "2026-02-02T11:58:00Z",
      });
      // Only 2 minutes elapsed, base interval is 300s (5 min)
      const now = new Date("2026-02-02T12:00:00Z");
      expect(isSystemDue(entry, now)).toBe(false);
    });

    it("returns true when interval has elapsed", () => {
      const entry = makeEntry({
        last_success_at: "2026-02-02T11:54:00Z",
      });
      // 6 minutes elapsed, base interval is 300s (5 min)
      const now = new Date("2026-02-02T12:00:00Z");
      expect(isSystemDue(entry, now)).toBe(true);
    });

    it("returns false for disabled systems", () => {
      const entry = makeEntry({ enabled: false, last_success_at: null });
      const now = new Date("2026-02-02T12:00:00Z");
      expect(isSystemDue(entry, now)).toBe(false);
    });

    it("applies exponential backoff on failures", () => {
      const entry = makeEntry({
        consecutive_fails: 3,
        last_failure_at: "2026-02-02T11:59:50Z",
        last_success_at: null,
      });
      // 10 seconds since last failure, but backoff for 3 fails = 15000ms
      const now = new Date("2026-02-02T12:00:00Z");
      expect(isSystemDue(entry, now)).toBe(false);
    });

    it("allows fetch after backoff period", () => {
      const entry = makeEntry({
        consecutive_fails: 1,
        last_failure_at: "2026-02-02T11:59:58Z",
        last_success_at: null,
      });
      // 2 seconds since failure, backoff for 1 fail = 1000ms
      const now = new Date("2026-02-02T12:00:00Z");
      expect(isSystemDue(entry, now)).toBe(true);
    });

    it("uses rush interval during rush hours", () => {
      const entry = makeEntry({
        last_success_at: "2026-02-02T07:58:30Z",
      });
      // 90 seconds elapsed, rush interval is 120s
      const now = new Date("2026-02-02T08:00:00Z"); // 8am = rush hour
      expect(isSystemDue(entry, now)).toBe(false);

      // 150 seconds elapsed
      const later = new Date("2026-02-02T08:01:00Z");
      const entry2 = makeEntry({
        last_success_at: "2026-02-02T07:58:30Z",
      });
      expect(isSystemDue(entry2, later)).toBe(true);
    });
  });

  describe("listDueSystems", () => {
    it("returns only due systems", async () => {
      const now = new Date("2026-02-02T12:00:00Z");

      await putScheduleEntry(kv, makeEntry({
        system_id: "paris",
        last_success_at: null, // never fetched → due
      }));
      await putScheduleEntry(kv, makeEntry({
        system_id: "berlin",
        last_success_at: "2026-02-02T11:59:00Z", // 1 min ago → not due
      }));
      await putScheduleEntry(kv, makeEntry({
        system_id: "tokyo",
        last_success_at: "2026-02-02T11:50:00Z", // 10 min ago → due
      }));
      await putScheduleIndex(kv, ["paris", "berlin", "tokyo"]);

      const due = await listDueSystems(kv, now);
      const ids = due.map((d) => d.system_id);
      expect(ids).toContain("paris");
      expect(ids).toContain("tokyo");
      expect(ids).not.toContain("berlin");
    });

    it("returns empty for no systems", async () => {
      const due = await listDueSystems(kv, new Date());
      expect(due).toHaveLength(0);
    });

    it("sorts by priority", async () => {
      const now = new Date("2026-02-02T12:00:00Z");

      await putScheduleEntry(kv, makeEntry({
        system_id: "low_pri",
        priority: 10,
        last_success_at: null,
      }));
      await putScheduleEntry(kv, makeEntry({
        system_id: "high_pri",
        priority: 1,
        last_success_at: null,
      }));
      await putScheduleIndex(kv, ["low_pri", "high_pri"]);

      const due = await listDueSystems(kv, now);
      expect(due[0]!.system_id).toBe("high_pri");
      expect(due[1]!.system_id).toBe("low_pri");
    });
  });

  describe("recordSuccess / recordFailure", () => {
    it("records success and clears consecutive fails", async () => {
      await putScheduleEntry(kv, makeEntry({
        system_id: "paris",
        consecutive_fails: 3,
        last_failure_at: "2026-02-02T10:00:00Z",
      }));

      await recordSuccess(kv, "paris", "2026-02-02T12:00:00Z", "hash123");

      const entry = await getScheduleEntry(kv, "paris");
      expect(entry!.consecutive_fails).toBe(0);
      expect(entry!.last_success_at).toBe("2026-02-02T12:00:00Z");
      expect(entry!.last_content_hash).toBe("hash123");
    });

    it("records failure and increments consecutive fails", async () => {
      await putScheduleEntry(kv, makeEntry({
        system_id: "paris",
        consecutive_fails: 1,
      }));

      await recordFailure(kv, "paris", "2026-02-02T12:00:00Z");

      const entry = await getScheduleEntry(kv, "paris");
      expect(entry!.consecutive_fails).toBe(2);
      expect(entry!.last_failure_at).toBe("2026-02-02T12:00:00Z");
    });

    it("no-ops for unknown system", async () => {
      // Should not throw
      await recordSuccess(kv, "nonexistent", "2026-02-02T12:00:00Z");
      await recordFailure(kv, "nonexistent", "2026-02-02T12:00:00Z");
    });
  });

  describe("initializeSchedules", () => {
    it("creates entries for all systems in catalog", async () => {
      const catalog: SystemsCatalog = {
        fetched_at: "2026-02-02T00:00:00Z",
        source_url: "https://example.com",
        systems: [makeSystem("paris"), makeSystem("berlin"), makeSystem("tokyo")],
      };

      const created = await initializeSchedules(kv, catalog);
      expect(created).toBe(3);

      const index = await getScheduleIndex(kv);
      expect(index).toHaveLength(3);

      const paris = await getScheduleEntry(kv, "paris");
      expect(paris).toBeDefined();
      expect(paris!.enabled).toBe(true);
      expect(paris!.host).toBe("api.paris.example.com");
    });

    it("does not overwrite existing entries", async () => {
      await putScheduleEntry(kv, makeEntry({
        system_id: "paris",
        priority: 1, // custom priority
      }));

      const catalog: SystemsCatalog = {
        fetched_at: "2026-02-02T00:00:00Z",
        source_url: "https://example.com",
        systems: [makeSystem("paris"), makeSystem("berlin")],
      };

      const created = await initializeSchedules(kv, catalog);
      expect(created).toBe(1); // Only berlin created

      const paris = await getScheduleEntry(kv, "paris");
      expect(paris!.priority).toBe(1); // Preserved
    });
  });
});
