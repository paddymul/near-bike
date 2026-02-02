/**
 * SQLite wrapper for ingest metadata tracking.
 *
 * Uses sql.js (SQLite compiled to WASM) — pure JavaScript, no node-gyp.
 * Provides typed methods for logging fetches, querying status, and
 * managing per-system configuration.
 */

import initSqlJs, { type Database } from "sql.js";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

// ── Types ────────────────────────────────────────────────────────────

export interface IngestLogEntry {
  id?: number;
  system_id: string;
  feed_type: "station_info" | "status" | "vehicles" | "discovery";
  fetched_at: string;
  duration_ms: number | null;
  http_status: number | null;
  bytes: number | null;
  rows: number | null;
  rows_changed: number | null;
  content_hash: string | null;
  ttl: number | null;
  last_updated: number | null;
  error: string | null;
  snapshot_path: string | null;
}

export interface SystemConfig {
  system_id: string;
  enabled: boolean;
  priority: number;
  base_interval_s: number;
  rush_interval_s: number;
  quiet_interval_s: number;
  last_success_at: string | null;
  last_failure_at: string | null;
  consecutive_fails: number;
  host: string | null;
}

export interface IngestStats {
  total_systems: number;
  enabled_systems: number;
  total_fetches: number;
  total_errors: number;
  fetches_today: number;
  errors_today: number;
}

export interface SystemStatus {
  system_id: string;
  last_fetch: string | null;
  last_success: string | null;
  last_error: string | null;
  consecutive_fails: number;
  total_fetches: number;
}

// ── Schema ───────────────────────────────────────────────────────────

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ingest_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  system_id     TEXT NOT NULL,
  feed_type     TEXT NOT NULL,
  fetched_at    TEXT NOT NULL,
  duration_ms   INTEGER,
  http_status   INTEGER,
  bytes         INTEGER,
  rows          INTEGER,
  rows_changed  INTEGER,
  content_hash  TEXT,
  ttl           INTEGER,
  last_updated  INTEGER,
  error         TEXT,
  snapshot_path TEXT
);
CREATE INDEX IF NOT EXISTS idx_ingest_system ON ingest_log(system_id, feed_type, fetched_at);

CREATE TABLE IF NOT EXISTS system_config (
  system_id           TEXT PRIMARY KEY,
  enabled             INTEGER DEFAULT 1,
  priority            INTEGER DEFAULT 5,
  base_interval_s     INTEGER DEFAULT 300,
  rush_interval_s     INTEGER DEFAULT 120,
  quiet_interval_s    INTEGER DEFAULT 900,
  last_success_at     TEXT,
  last_failure_at     TEXT,
  consecutive_fails   INTEGER DEFAULT 0,
  host                TEXT
);

CREATE TABLE IF NOT EXISTS compaction_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  date        TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  snapshots   INTEGER,
  parquet_bytes INTEGER,
  status      TEXT DEFAULT 'running'
);
`;

// ── IngestDb class ───────────────────────────────────────────────────

export class IngestDb {
  private db: Database;
  private dbPath: string | null;

  private constructor(db: Database, dbPath: string | null) {
    this.db = db;
    this.dbPath = dbPath;
  }

  /**
   * Open or create an ingest database.
   * Pass a file path for persistent storage, or null for in-memory (tests).
   */
  static async open(dbPath: string | null = null): Promise<IngestDb> {
    const SQL = await initSqlJs();

    let db: Database;
    if (dbPath && existsSync(dbPath)) {
      const buffer = readFileSync(dbPath);
      db = new SQL.Database(buffer);
    } else {
      db = new SQL.Database();
    }

    // Ensure schema exists
    db.run(SCHEMA);

    return new IngestDb(db, dbPath);
  }

  /** Save the database to disk. Call after writes. */
  save(): void {
    if (!this.dbPath) return;
    const data = this.db.export();
    writeFileSync(this.dbPath, Buffer.from(data));
  }

  /** Close the database. */
  close(): void {
    this.db.close();
  }

  // ── Ingest Log ───────────────────────────────────────────────────

  /** Log a fetch attempt (success or failure). */
  logFetch(entry: Omit<IngestLogEntry, "id">): void {
    this.db.run(
      `INSERT INTO ingest_log
        (system_id, feed_type, fetched_at, duration_ms, http_status, bytes,
         rows, rows_changed, content_hash, ttl, last_updated, error, snapshot_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        entry.system_id,
        entry.feed_type,
        entry.fetched_at,
        entry.duration_ms,
        entry.http_status,
        entry.bytes,
        entry.rows,
        entry.rows_changed,
        entry.content_hash,
        entry.ttl,
        entry.last_updated,
        entry.error,
        entry.snapshot_path,
      ],
    );
  }

  /** Get the last content hash for a system + feed type. */
  getLastHash(
    systemId: string,
    feedType: string,
  ): string | null {
    const result = this.db.exec(
      `SELECT content_hash FROM ingest_log
       WHERE system_id = ? AND feed_type = ? AND content_hash IS NOT NULL
       ORDER BY fetched_at DESC LIMIT 1`,
      [systemId, feedType],
    );
    if (result.length === 0 || result[0]!.values.length === 0) return null;
    return result[0]!.values[0]![0] as string | null;
  }

  /** Get the last successful fetch timestamp for a system + feed type. */
  getLastFetchTime(
    systemId: string,
    feedType: string,
  ): string | null {
    const result = this.db.exec(
      `SELECT MAX(fetched_at) FROM ingest_log
       WHERE system_id = ? AND feed_type = ? AND error IS NULL`,
      [systemId, feedType],
    );
    if (result.length === 0 || result[0]!.values.length === 0) return null;
    return result[0]!.values[0]![0] as string | null;
  }

  /** Get fetch count for today. */
  getFetchesToday(): number {
    const result = this.db.exec(
      `SELECT COUNT(*) FROM ingest_log WHERE fetched_at >= date('now')`,
    );
    if (result.length === 0 || result[0]!.values.length === 0) return 0;
    return result[0]!.values[0]![0] as number;
  }

  /** Get recent errors (last 24h). */
  getRecentErrors(limit = 20): IngestLogEntry[] {
    const result = this.db.exec(
      `SELECT * FROM ingest_log
       WHERE error IS NOT NULL AND fetched_at >= datetime('now', '-1 day')
       ORDER BY fetched_at DESC LIMIT ?`,
      [limit],
    );
    return this.rowsToIngestLog(result);
  }

  // ── System Config ────────────────────────────────────────────────

  /** Upsert a system config entry. */
  upsertSystemConfig(config: {
    system_id: string;
    enabled?: boolean;
    host?: string | null;
    priority?: number;
  }): void {
    this.db.run(
      `INSERT INTO system_config (system_id, enabled, host, priority)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(system_id) DO UPDATE SET
         enabled = COALESCE(?, enabled),
         host = COALESCE(?, host),
         priority = COALESCE(?, priority)`,
      [
        config.system_id,
        config.enabled !== undefined ? (config.enabled ? 1 : 0) : 1,
        config.host ?? null,
        config.priority ?? 5,
        config.enabled !== undefined ? (config.enabled ? 1 : 0) : null,
        config.host ?? null,
        config.priority ?? null,
      ],
    );
  }

  /** Get all enabled systems. */
  getEnabledSystems(): SystemConfig[] {
    const result = this.db.exec(
      `SELECT * FROM system_config WHERE enabled = 1 ORDER BY priority ASC, system_id ASC`,
    );
    return this.rowsToSystemConfig(result);
  }

  /** Get a specific system config. */
  getSystemConfig(systemId: string): SystemConfig | null {
    const result = this.db.exec(
      `SELECT * FROM system_config WHERE system_id = ?`,
      [systemId],
    );
    const configs = this.rowsToSystemConfig(result);
    return configs[0] ?? null;
  }

  /** Update last success/failure timestamps. */
  recordSuccess(systemId: string, fetchedAt: string): void {
    this.db.run(
      `UPDATE system_config SET last_success_at = ?, consecutive_fails = 0
       WHERE system_id = ?`,
      [fetchedAt, systemId],
    );
  }

  recordFailure(systemId: string, fetchedAt: string): void {
    this.db.run(
      `UPDATE system_config SET last_failure_at = ?, consecutive_fails = consecutive_fails + 1
       WHERE system_id = ?`,
      [fetchedAt, systemId],
    );
  }

  /** Get total number of configured systems. */
  getSystemCount(): { total: number; enabled: number } {
    const result = this.db.exec(
      `SELECT COUNT(*) as total,
              SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) as enabled
       FROM system_config`,
    );
    if (result.length === 0 || result[0]!.values.length === 0) {
      return { total: 0, enabled: 0 };
    }
    return {
      total: (result[0]!.values[0]![0] as number) ?? 0,
      enabled: (result[0]!.values[0]![1] as number) ?? 0,
    };
  }

  // ── Compaction Log ───────────────────────────────────────────────

  logCompactionStart(date: string): number {
    this.db.run(
      `INSERT INTO compaction_log (date, started_at, status) VALUES (?, ?, 'running')`,
      [date, new Date().toISOString()],
    );
    const result = this.db.exec(`SELECT last_insert_rowid()`);
    return (result[0]?.values[0]?.[0] as number) ?? 0;
  }

  logCompactionDone(id: number, snapshots: number, parquetBytes: number): void {
    this.db.run(
      `UPDATE compaction_log SET finished_at = ?, snapshots = ?, parquet_bytes = ?, status = 'done'
       WHERE id = ?`,
      [new Date().toISOString(), snapshots, parquetBytes, id],
    );
  }

  logCompactionFailed(id: number): void {
    this.db.run(
      `UPDATE compaction_log SET finished_at = ?, status = 'failed' WHERE id = ?`,
      [new Date().toISOString(), id],
    );
  }

  // ── Stats ────────────────────────────────────────────────────────

  /** Get overall ingest statistics. */
  getStats(): IngestStats {
    const counts = this.getSystemCount();
    const fetchesToday = this.getFetchesToday();

    const errorsResult = this.db.exec(
      `SELECT COUNT(*) FROM ingest_log WHERE error IS NOT NULL AND fetched_at >= date('now')`,
    );
    const errorsToday = (errorsResult[0]?.values[0]?.[0] as number) ?? 0;

    const totalResult = this.db.exec(`SELECT COUNT(*) FROM ingest_log`);
    const totalFetches = (totalResult[0]?.values[0]?.[0] as number) ?? 0;

    const totalErrorsResult = this.db.exec(
      `SELECT COUNT(*) FROM ingest_log WHERE error IS NOT NULL`,
    );
    const totalErrors = (totalErrorsResult[0]?.values[0]?.[0] as number) ?? 0;

    return {
      total_systems: counts.total,
      enabled_systems: counts.enabled,
      total_fetches: totalFetches,
      total_errors: totalErrors,
      fetches_today: fetchesToday,
      errors_today: errorsToday,
    };
  }

  /** Get status summary per system. */
  getSystemStatuses(limit = 50): SystemStatus[] {
    const result = this.db.exec(
      `SELECT
         sc.system_id,
         sc.last_success_at,
         sc.last_failure_at,
         sc.consecutive_fails,
         (SELECT MAX(fetched_at) FROM ingest_log WHERE system_id = sc.system_id) as last_fetch,
         (SELECT COUNT(*) FROM ingest_log WHERE system_id = sc.system_id) as total_fetches
       FROM system_config sc
       ORDER BY sc.consecutive_fails DESC, sc.system_id ASC
       LIMIT ?`,
      [limit],
    );

    if (result.length === 0) return [];
    return result[0]!.values.map((row) => ({
      system_id: row[0] as string,
      last_success: row[1] as string | null,
      last_error: row[2] as string | null,
      consecutive_fails: (row[3] as number) ?? 0,
      last_fetch: row[4] as string | null,
      total_fetches: (row[5] as number) ?? 0,
    }));
  }

  // ── Private helpers ──────────────────────────────────────────────

  private rowsToIngestLog(
    result: Array<{ columns: string[]; values: unknown[][] }>,
  ): IngestLogEntry[] {
    if (result.length === 0) return [];
    const cols = result[0]!.columns;
    return result[0]!.values.map((row) => {
      const obj: Record<string, unknown> = {};
      cols.forEach((col, i) => {
        obj[col] = row[i];
      });
      return obj as unknown as IngestLogEntry;
    });
  }

  private rowsToSystemConfig(
    result: Array<{ columns: string[]; values: unknown[][] }>,
  ): SystemConfig[] {
    if (result.length === 0) return [];
    return result[0]!.values.map((row) => ({
      system_id: row[0] as string,
      enabled: (row[1] as number) === 1,
      priority: (row[2] as number) ?? 5,
      base_interval_s: (row[3] as number) ?? 300,
      rush_interval_s: (row[4] as number) ?? 120,
      quiet_interval_s: (row[5] as number) ?? 900,
      last_success_at: row[6] as string | null,
      last_failure_at: row[7] as string | null,
      consecutive_fails: (row[8] as number) ?? 0,
      host: row[9] as string | null,
    }));
  }
}
