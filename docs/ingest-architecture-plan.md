# Data Ingest Architecture Plan

## Overview

A local-first data pipeline that ingests GBFS bike-share feeds, stores time-series snapshots, compacts to parquet, builds geo-indexes, and tracks everything in SQLite. No wrangler needed — everything runs with `pnpm` commands.

---

## Data Model: Three Layers

### Layer 1: Static Metadata (changes ~daily)
Station names, positions, capacity. Updated only when `station_information` changes.

### Layer 2: Dynamic Availability (changes every 2-15 min)
Bike/dock counts, vehicle positions. Small binary/parquet — no text.

### Layer 3: Geo Index (rebuilt from L1 + L2)
kdbush tiles + manifest. Already implemented (city zones + geohash).

**Key insight**: Station names are cross streets — static text that's large but unchanging. Separate it from the small, fast-changing availability numbers. The geo-index tiles store lat/lon + station_id pointers. Text lookup is a separate concern.

---

## Directory Structure

```
data/
├── systems.json                        # master catalog (existing)
├── ingest.db                           # SQLite metadata database (NEW)
├── stations/                           # ← existing, becomes "latest snapshot"
│   └── <system_id>.json                #    full station data (unchanged format)
├── snapshots/                          # ← NEW: time-series raw data
│   └── 2026-02-02/
│       └── 14-30/                      #    HH-MM bucket (not per-second)
│           ├── paris.station_info.json  #    static metadata (only if changed)
│           ├── paris.status.json        #    availability snapshot
│           └── paris.vehicles.json      #    free-floating vehicles
├── parquet/                            # ← NEW: compacted data
│   ├── stations.parquet                #    all station metadata (L1)
│   ├── availability/                   #    per-day availability snapshots (L2)
│   │   └── 2026-02-02.parquet
│   └── names.parquet                   #    station_id → name lookup (L1 text)
├── tiles/                              # ← existing geo-index (L3)
│   ├── manifest.json
│   └── *.bin
└── availability/                       # ← existing, deprecated by snapshots/
```

### Snapshot file naming rationale
- `snapshots/YYYY-MM-DD/HH-MM/` — bucketed by 5-min or configurable interval
- Only `.status.json` and `.vehicles.json` written each cycle
- `.station_info.json` written only when content hash changes (ETag or SHA-256)
- Raw JSON kept for 24-48h, then compacted to parquet and deleted

---

## SQLite Metadata Database (`data/ingest.db`)

Use **sql.js** (SQLite compiled to WASM, pure JS, no node-gyp). Synchronous API, file persistence via manual save.

### Schema

```sql
-- Track every fetch attempt
CREATE TABLE ingest_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  system_id     TEXT NOT NULL,
  feed_type     TEXT NOT NULL,  -- 'station_info' | 'status' | 'vehicles' | 'discovery'
  fetched_at    TEXT NOT NULL,  -- ISO-8601
  duration_ms   INTEGER,
  http_status   INTEGER,
  bytes         INTEGER,
  rows          INTEGER,        -- number of stations/vehicles returned
  rows_changed  INTEGER,        -- vs previous fetch (NULL if first)
  content_hash  TEXT,           -- SHA-256 of response body
  ttl           INTEGER,        -- TTL from feed response
  last_updated  INTEGER,        -- last_updated from feed (unix)
  error         TEXT,           -- NULL on success
  snapshot_path TEXT            -- relative path to snapshot file
);
CREATE INDEX idx_ingest_system ON ingest_log(system_id, feed_type, fetched_at);

-- Per-system configuration (v2: optimizer will use this)
CREATE TABLE system_config (
  system_id           TEXT PRIMARY KEY,
  enabled             INTEGER DEFAULT 1,
  priority            INTEGER DEFAULT 5,  -- 1=highest, 10=lowest
  base_interval_s     INTEGER DEFAULT 300,  -- default: 5 min
  rush_interval_s     INTEGER DEFAULT 120,  -- rush hour: 2 min
  quiet_interval_s    INTEGER DEFAULT 900,  -- overnight: 15 min
  last_success_at     TEXT,
  last_failure_at     TEXT,
  consecutive_fails   INTEGER DEFAULT 0,
  host                TEXT    -- extracted from auto_discovery_url for rate limiting
);

-- Track compaction runs
CREATE TABLE compaction_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  date        TEXT NOT NULL,      -- YYYY-MM-DD
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  snapshots   INTEGER,           -- files compacted
  parquet_bytes INTEGER,
  status      TEXT DEFAULT 'running'  -- 'running' | 'done' | 'failed'
);
```

### Queries this enables
- "When was paris last pulled?" → `SELECT MAX(fetched_at) FROM ingest_log WHERE system_id='Paris' AND feed_type='status'`
- "What failed today?" → `SELECT * FROM ingest_log WHERE error IS NOT NULL AND fetched_at > date('now')`
- "Stale systems (no pull in 24h)?" → systems not in recent ingest_log
- "Change rate per system" → `SELECT system_id, AVG(rows_changed) FROM ingest_log GROUP BY system_id`
- "Which systems are worth polling more often?" → high rows_changed / rows ratio

---

## Parquet Usage (Light Pass)

### Dependencies
- `hyparquet` — reader (pure JS, 9.2KB, zero deps)
- `hyparquet-writer` — writer (pure JS, <100KB, snappy default)

### Station Metadata Parquet (`parquet/stations.parquet`)
All static station info across all systems. ~200K rows.

```ts
parquetWriteFile('data/parquet/stations.parquet', {
  columnData: [
    { name: 'station_id', data: ids, type: 'STRING' },
    { name: 'system_id', data: sysIds, type: 'STRING' },
    { name: 'name', data: names, type: 'STRING' },
    { name: 'lat', data: lats, type: 'DOUBLE' },
    { name: 'lon', data: lons, type: 'DOUBLE' },
    { name: 'capacity', data: caps, type: 'INT32' },
  ]
})
```

Estimated size: ~4-8 MB (vs ~200MB JSON). Station names get dictionary encoding automatically.

### Daily Availability Parquet (`parquet/availability/YYYY-MM-DD.parquet`)
All availability snapshots for one day, compacted from raw JSON.

```ts
{ name: 'station_id', type: 'STRING' },
{ name: 'system_id', type: 'STRING' },
{ name: 'fetched_at', type: 'STRING' },    // ISO timestamp
{ name: 'bikes_available', type: 'INT32' },
{ name: 'docks_available', type: 'INT32' },
{ name: 'is_renting', type: 'BOOLEAN' },
{ name: 'is_returning', type: 'BOOLEAN' },
```

Each day: ~200K stations × ~288 snapshots (every 5 min) = ~58M rows.
Parquet with snappy: ~50-100 MB/day (vs ~2-5 GB raw JSON).

### Name Lookup Table
Station ID → display name. Separate from availability for the reason you identified.

**Decision: One parquet file, not KV.** The names file is ~200K rows × 2 columns (station_id, name). As a parquet file with dictionary encoding, this is ~1-2 MB. At query time, the geo-index tile already contains station metadata (name, system_id, type). For the worker, station names are baked into the kdbush tile metadata JSON. No separate name lookup needed for the primary use case.

For advanced use cases (station detail pages, etc.), a separate names.parquet or a simple JSON lookup file works fine. Protobuf would add complexity for marginal benefit — parquet already handles the compression well.

---

## CLI Tools

### Existing (keep as-is)
| Command | Purpose |
|---|---|
| `pnpm fetch-systems` | Download systems catalog |
| `pnpm fetch-station <query>` | Fetch one system's full data |
| `pnpm build-tiles` | Build geo-index tiles |
| `pnpm query-nearest -- <lat> <lon>` | Query nearest stations |

### New Commands

| Command | Script | Purpose |
|---|---|---|
| `pnpm ingest` | `src/scripts/ingest.ts` | **Main ingest loop**: fetch all enabled systems, write snapshots, log to SQLite |
| `pnpm ingest -- <system_id>` | (same) | Ingest one system only |
| `pnpm ingest -- --once` | (same) | Single pass (no loop), useful for cron/testing |
| `pnpm compact` | `src/scripts/compact.ts` | Compact yesterday's snapshots to parquet, clean up raw JSON |
| `pnpm compact -- --date 2026-02-02` | (same) | Compact a specific date |
| `pnpm ingest-status` | `src/scripts/ingest-status.ts` | Show ingest health: last pull times, failures, stale systems |
| `pnpm ingest-init` | `src/scripts/ingest-init.ts` | Initialize SQLite DB + populate system_config from catalog |
| `pnpm rebuild-index` | `src/scripts/rebuild-index.ts` | Full pipeline: read latest station data → build tiles + manifest |

---

## Data Flow

### Ingest Cycle (runs every N seconds per system)

```
for each enabled system in system_config:
  if not time yet (based on interval): skip

  1. Fetch station_status + free_bike_status (availability)
     ├─ Use cached discovery URLs (from data/stations/<id>.json)
     ├─ Respect per-host rate limiting (max 1 req/host/sec)
     └─ On 429/5xx: exponential backoff, log failure

  2. Compare content_hash with last successful fetch
     ├─ If unchanged: log "no change", skip write
     └─ If changed: write snapshot files

  3. Write to snapshots/YYYY-MM-DD/HH-MM/<system_id>.status.json
     └─ Lightweight: just the status response, not full SystemStationData

  4. Periodically (every 6-24h): also re-fetch station_information
     ├─ Compare content_hash — skip if unchanged
     ├─ If changed: write snapshots/.../station_info.json
     └─ Update data/stations/<id>.json (the "latest" copy)

  5. Log to SQLite: system_id, feed_type, timing, size, rows, hash, errors
  6. Update system_config.last_success_at / consecutive_fails
```

### Compaction (runs daily, or on-demand)

```
1. Read all snapshots/YYYY-MM-DD/**/*.status.json
2. Parse each, extract availability rows
3. Write parquet/availability/YYYY-MM-DD.parquet
4. Optionally: update parquet/stations.parquet if station_info changed
5. Delete raw JSON snapshots for that date
6. Log to compaction_log
```

### Index Rebuild (runs after ingest, or on-demand)

```
1. Read all data/stations/*.json (latest full snapshots)
2. extractPoints → assignPointsToTiles → detectCityZones → buildTile
3. Write data/tiles/*.bin + manifest.json
   (this is the existing build-tiles.ts pipeline — no changes needed)
```

Paris and other multi-system cities: already handled. The tile builder reads ALL station files, extracts ALL points, and the city zone detection merges them. When dott-paris is re-fetched, its updated data/stations/dott-paris.json automatically feeds into the next `rebuild-index`.

---

## Concurrency & Rate Limiting

### Fetching strategy
```ts
// src/lib/ingest-scheduler.ts
interface FetchQueue {
  concurrency: 20,           // max parallel fetches
  perHostDelay: 1000,        // ms between requests to same host
  retryBackoff: [1000, 5000, 15000, 60000],  // exponential backoff
}
```

Extract hostname from each system's `auto_discovery_url` and enforce per-host throttling. Many operators (Dott, Lime, Bird) serve 20+ cities from one domain — without throttling we'd hammer them.

### Implementation: simple async queue
Don't bring in a dependency. A `Map<host, lastFetchTime>` + a promise-based semaphore (concurrency limiter) is ~50 lines.

---

## Cron / Scheduling

### v1: Simple interval loop
The `pnpm ingest` command runs a loop:

```ts
while (true) {
  const systems = db.getEnabledSystems();
  const now = Date.now();

  const due = systems.filter(sys => {
    const interval = getInterval(sys, now); // base/rush/quiet based on hour
    const lastPull = db.getLastPull(sys.system_id);
    return !lastPull || (now - lastPull) >= interval * 1000;
  });

  await fetchBatch(due);  // with concurrency + rate limiting
  await sleep(5000);       // check again in 5s
}
```

### Time-of-day intervals
```ts
function getInterval(sys: SystemConfig, now: number): number {
  const hour = new Date(now).getUTCHours();
  if (hour >= 6 && hour <= 9 || hour >= 16 && hour <= 19) {
    return sys.rush_interval_s;   // rush hour: 2 min
  }
  if (hour >= 0 && hour <= 5) {
    return sys.quiet_interval_s;  // overnight: 15 min
  }
  return sys.base_interval_s;     // default: 5 min
}
```

### v2 (future, not implemented): Adaptive optimizer
The SQLite ingest_log already captures `rows_changed` per fetch. A future optimizer can:
- Analyze change rates per system per hour
- Automatically adjust intervals (back off on static systems, speed up on busy ones)
- Detect seasonal patterns (weekend vs weekday)
- The schema is ready for this — `system_config` has separate rush/quiet intervals.

---

## New Dependencies

| Package | Purpose | Size | Native? |
|---|---|---|---|
| `sql.js` | SQLite in WASM (no node-gyp) | ~1.5MB | No |
| `hyparquet` | Parquet reader | 9.2KB | No |
| `hyparquet-writer` | Parquet writer | <100KB | No |

All pure JavaScript. No native compilation. No wrangler.

---

## New Files

### Library (`src/lib/`)
| File | Purpose |
|---|---|
| `ingest-db.ts` | SQLite wrapper: init, log fetch, query status, manage system_config |
| `ingest-scheduler.ts` | Fetch queue with concurrency limiting + per-host throttling |
| `content-hash.ts` | SHA-256 content hashing for change detection |
| `compact-parquet.ts` | Read snapshots → write parquet files |

### Scripts (`src/scripts/`)
| File | Purpose |
|---|---|
| `ingest.ts` | Main ingest CLI: loop/once mode, calls scheduler |
| `ingest-init.ts` | Initialize SQLite DB from systems catalog |
| `ingest-status.ts` | Print ingest health dashboard |
| `compact.ts` | Compact raw snapshots to parquet |
| `rebuild-index.ts` | Wrapper: rebuild tiles + manifest from latest data |

### Tests (`src/test/`)
| File | Purpose |
|---|---|
| `ingest-db.test.ts` | SQLite logging and queries |
| `ingest-scheduler.test.ts` | Concurrency limiting, rate throttling, backoff |
| `content-hash.test.ts` | Hash comparison for change detection |
| `compact-parquet.test.ts` | Light tests: write + read round-trip |

---

## Static Text Separation (Your Question #5)

**Current state**: The kdbush tile metadata already contains station names (baked in at build time). This works well for the `/nearest` query — no extra lookup needed.

**The problem you identified**: Every index rebuild re-serializes all station names even though they haven't changed. For 598K points × ~70 bytes metadata each ≈ 42 MB of JSON metadata in tiles.

**Solution for v1**: Accept the rebuild cost (~30s). The station names ARE in the tiles, and that's the right place for the query use case. The geo-index is a derived artifact — rebuild it fresh each time.

**Solution for v2 (future optimization)**:
- Split tile format: kdbush index (positions only) + metadata sidecar (names, loaded separately)
- Station name lookup: `names.parquet` with dictionary encoding (~1-2 MB for all 200K stations)
- Query flow: load tile (positions + IDs), then lazy-load names only for the k results
- This halves tile size and avoids re-writing names, but adds a second KV read

**Decision**: v1 keeps names in tiles. v2 can split them out. The parquet names file is built during compaction regardless, so the data is available.

---

## Other Factors (Your Question #8)

### Already addressed above:
1. **Rate limiting**: Per-host throttling in ingest-scheduler
2. **Error handling**: Exponential backoff, logged to SQLite
3. **Deduplication**: Content hash comparison, skip-on-unchanged
4. **Disk management**: 24-48h raw retention, daily compaction
5. **Concurrency**: 20-parallel with per-host delay
6. **Feed TTL**: Respected via `ttl` field in feed responses, stored in ingest_log
7. **Health monitoring**: `ingest-status` command reads from SQLite

### Additional considerations:
8. **GBFS v2 vs v3**: Already handled in `extractPoints` / `coerceName`. Some newer systems use v3.0 with different field names (`vehicle_status` instead of `free_bike_status`).
9. **Authentication**: ~10 systems require API keys. The `GbfsSystem` type has `auth_type` and `auth_info_url`. For v1, skip authenticated systems. For v2, add an `api_keys` table in SQLite.
10. **Stale data detection**: Some systems return `last_updated` timestamps that never change (server bug). Track this in ingest_log — if `last_updated` is the same across 10+ fetches, mark system as potentially stale.
11. **Graceful shutdown**: The ingest loop should handle SIGINT/SIGTERM cleanly — finish current batch, save SQLite, exit.
12. **KV upload tool**: Need `pnpm upload-kv` that reads tiles/ and pushes to Cloudflare KV. This DOES need wrangler, but it's the only step that does. Everything else is local.

---

## Implementation Sequence

### Phase 1: Foundation (2-3 commits)
1. `pnpm add sql.js hyparquet hyparquet-writer`
2. Create `ingest-db.ts` + `ingest-db.test.ts` — SQLite wrapper
3. Create `ingest-init.ts` — populate DB from systems catalog
4. Create `content-hash.ts` — simple SHA-256 helper
5. Create `ingest-status.ts` — health dashboard

### Phase 2: Ingest Pipeline (2-3 commits)
1. Create `ingest-scheduler.ts` — async queue + rate limiting
2. Create `ingest.ts` — main ingest CLI with --once mode
3. Snapshot writing to date/time directories
4. Change detection (skip unchanged feeds)
5. SQLite logging

### Phase 3: Compaction (1-2 commits)
1. Create `compact-parquet.ts` — snapshot → parquet conversion
2. Create `compact.ts` — CLI tool
3. Light parquet round-trip test
4. `rebuild-index.ts` — wrapper for tile rebuilding

### Phase 4: Polish (1 commit)
1. Update `package.json` scripts
2. Update README with all new commands
3. Run full pipeline end-to-end

---

## Verification

1. `pnpm ingest-init` — creates `data/ingest.db`, populates ~980 systems
2. `pnpm ingest -- paris --once` — fetches Paris, writes snapshot, logs to SQLite
3. `pnpm ingest-status` — shows Paris as recently pulled
4. `pnpm ingest -- --once` — fetches all enabled systems (single pass)
5. `pnpm compact -- --date 2026-02-02` — compacts day's snapshots to parquet
6. `pnpm rebuild-index` — rebuilds tiles from latest station data
7. `pnpm query-nearest -- 48.86 2.35` — still works end-to-end
8. `pnpm test` — all tests pass (existing 142 + new ~20-30)
9. `ls data/snapshots/` — time-bucketed directories
10. `ls data/parquet/` — compacted parquet files
11. `sqlite3 data/ingest.db "SELECT COUNT(*) FROM ingest_log"` — rows logged
