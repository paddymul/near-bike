import { describe, it, expect, beforeEach } from "vitest";
import { IngestDb } from "../lib/ingest-db.js";

describe("IngestDb", () => {
  let db: IngestDb;

  beforeEach(async () => {
    // In-memory database for each test
    db = await IngestDb.open(null);
  });

  describe("system config", () => {
    it("upserts and retrieves a system config", () => {
      db.upsertSystemConfig({
        system_id: "paris",
        enabled: true,
        host: "api.example.com",
      });
      const config = db.getSystemConfig("paris");
      expect(config).toBeDefined();
      expect(config!.system_id).toBe("paris");
      expect(config!.enabled).toBe(true);
      expect(config!.host).toBe("api.example.com");
      expect(config!.base_interval_s).toBe(300);
    });

    it("updates existing config on upsert", () => {
      db.upsertSystemConfig({ system_id: "paris", enabled: true });
      db.upsertSystemConfig({ system_id: "paris", enabled: false });
      const config = db.getSystemConfig("paris");
      expect(config!.enabled).toBe(false);
    });

    it("returns null for unknown system", () => {
      expect(db.getSystemConfig("nonexistent")).toBeNull();
    });

    it("lists only enabled systems", () => {
      db.upsertSystemConfig({ system_id: "paris", enabled: true });
      db.upsertSystemConfig({ system_id: "milan", enabled: false });
      db.upsertSystemConfig({ system_id: "berlin", enabled: true });
      const enabled = db.getEnabledSystems();
      expect(enabled).toHaveLength(2);
      expect(enabled.map((s) => s.system_id)).toContain("paris");
      expect(enabled.map((s) => s.system_id)).toContain("berlin");
    });

    it("counts total and enabled systems", () => {
      db.upsertSystemConfig({ system_id: "a", enabled: true });
      db.upsertSystemConfig({ system_id: "b", enabled: false });
      db.upsertSystemConfig({ system_id: "c", enabled: true });
      const counts = db.getSystemCount();
      expect(counts.total).toBe(3);
      expect(counts.enabled).toBe(2);
    });
  });

  describe("ingest log", () => {
    it("logs a successful fetch", () => {
      db.logFetch({
        system_id: "paris",
        feed_type: "status",
        fetched_at: "2026-02-02T10:00:00.000Z",
        duration_ms: 150,
        http_status: 200,
        bytes: 5000,
        rows: 100,
        rows_changed: 10,
        content_hash: "abc123",
        ttl: 3600,
        last_updated: 1738500000,
        error: null,
        snapshot_path: "snapshots/2026-02-02/10-00/paris.status.json",
      });

      const stats = db.getStats();
      expect(stats.total_fetches).toBe(1);
    });

    it("logs a failed fetch", () => {
      db.logFetch({
        system_id: "milan",
        feed_type: "status",
        fetched_at: "2026-02-02T10:00:00.000Z",
        duration_ms: 5000,
        http_status: 503,
        bytes: null,
        rows: null,
        rows_changed: null,
        content_hash: null,
        ttl: null,
        last_updated: null,
        error: "Service Unavailable",
        snapshot_path: null,
      });

      const stats = db.getStats();
      expect(stats.total_errors).toBe(1);
    });

    it("retrieves the last content hash", () => {
      db.logFetch({
        system_id: "paris",
        feed_type: "status",
        fetched_at: "2026-02-02T10:00:00.000Z",
        duration_ms: 100,
        http_status: 200,
        bytes: 5000,
        rows: 100,
        rows_changed: null,
        content_hash: "hash_v1",
        ttl: null,
        last_updated: null,
        error: null,
        snapshot_path: null,
      });
      db.logFetch({
        system_id: "paris",
        feed_type: "status",
        fetched_at: "2026-02-02T10:05:00.000Z",
        duration_ms: 100,
        http_status: 200,
        bytes: 5100,
        rows: 101,
        rows_changed: 1,
        content_hash: "hash_v2",
        ttl: null,
        last_updated: null,
        error: null,
        snapshot_path: null,
      });

      expect(db.getLastHash("paris", "status")).toBe("hash_v2");
    });

    it("returns null for unknown system hash", () => {
      expect(db.getLastHash("unknown", "status")).toBeNull();
    });

    it("retrieves last fetch time", () => {
      db.logFetch({
        system_id: "paris",
        feed_type: "status",
        fetched_at: "2026-02-02T10:00:00.000Z",
        duration_ms: 100,
        http_status: 200,
        bytes: 5000,
        rows: 100,
        rows_changed: null,
        content_hash: null,
        ttl: null,
        last_updated: null,
        error: null,
        snapshot_path: null,
      });

      expect(db.getLastFetchTime("paris", "status")).toBe(
        "2026-02-02T10:00:00.000Z",
      );
    });
  });

  describe("success/failure tracking", () => {
    it("records success and resets consecutive fails", () => {
      db.upsertSystemConfig({ system_id: "paris" });
      db.recordFailure("paris", "2026-02-02T10:00:00Z");
      db.recordFailure("paris", "2026-02-02T10:05:00Z");
      let config = db.getSystemConfig("paris");
      expect(config!.consecutive_fails).toBe(2);

      db.recordSuccess("paris", "2026-02-02T10:10:00Z");
      config = db.getSystemConfig("paris");
      expect(config!.consecutive_fails).toBe(0);
      expect(config!.last_success_at).toBe("2026-02-02T10:10:00Z");
    });

    it("increments consecutive failures", () => {
      db.upsertSystemConfig({ system_id: "milan" });
      db.recordFailure("milan", "2026-02-02T10:00:00Z");
      db.recordFailure("milan", "2026-02-02T10:05:00Z");
      db.recordFailure("milan", "2026-02-02T10:10:00Z");
      const config = db.getSystemConfig("milan");
      expect(config!.consecutive_fails).toBe(3);
      expect(config!.last_failure_at).toBe("2026-02-02T10:10:00Z");
    });
  });

  describe("compaction log", () => {
    it("logs compaction start and completion", () => {
      const id = db.logCompactionStart("2026-02-02");
      expect(id).toBeGreaterThan(0);

      db.logCompactionDone(id, 1500, 50_000_000);
      // No errors thrown = success
    });

    it("logs compaction failure", () => {
      const id = db.logCompactionStart("2026-02-02");
      db.logCompactionFailed(id);
      // No errors thrown = success
    });
  });

  describe("stats", () => {
    it("returns zero stats on empty db", () => {
      const stats = db.getStats();
      expect(stats.total_systems).toBe(0);
      expect(stats.enabled_systems).toBe(0);
      expect(stats.total_fetches).toBe(0);
      expect(stats.total_errors).toBe(0);
    });

    it("returns correct stats after operations", () => {
      db.upsertSystemConfig({ system_id: "paris", enabled: true });
      db.upsertSystemConfig({ system_id: "milan", enabled: false });

      db.logFetch({
        system_id: "paris",
        feed_type: "status",
        fetched_at: new Date().toISOString(),
        duration_ms: 100,
        http_status: 200,
        bytes: 5000,
        rows: 100,
        rows_changed: null,
        content_hash: null,
        ttl: null,
        last_updated: null,
        error: null,
        snapshot_path: null,
      });

      const stats = db.getStats();
      expect(stats.total_systems).toBe(2);
      expect(stats.enabled_systems).toBe(1);
      expect(stats.total_fetches).toBe(1);
    });
  });
});
