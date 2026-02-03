# closest-bike

Find the closest bike share station to you, anywhere in the world.

Scrapes [GBFS](https://github.com/MobilityData/gbfs) (General Bikeshare Feed Specification) feeds from 1,200+ systems across 50+ countries.

## Setup

```bash
pnpm install
```

## Scripts

### 1. Fetch the systems catalog

Downloads the master list of all GBFS systems from [MobilityData/gbfs/systems.csv](https://github.com/MobilityData/gbfs/blob/master/systems.csv) and writes it to `data/systems.json`.

```bash
pnpm fetch-systems
```

Output includes a summary:

```
Fetching GBFS systems catalog…
  Found 1245 systems
  Top 10 countries:
    DE: 217
    US: 172
    FR: 139
    ...
```

### 2. Fetch station data for a system

Reads `data/systems.json`, resolves a system's auto-discovery endpoint, and fetches its station/vehicle data. This includes static info (locations, capacity) and a snapshot of current availability.

```bash
# Search for systems
npx tsx src/scripts/fetch-station.ts --list "paris"
npx tsx src/scripts/fetch-station.ts --list "us"

# Fetch by index (from --list output)
npx tsx src/scripts/fetch-station.ts 753

# Fetch by system_id
npx tsx src/scripts/fetch-station.ts dublin

# Fetch by name (substring match)
npx tsx src/scripts/fetch-station.ts "Citi Bike"
```

Output is written to `data/stations/<system_id>.json` and includes:

- `station_information` — station locations (lat/lon), names, capacity
- `station_status` — real-time availability per station
- `free_bike_status` — dockless vehicle locations (lat/lon)

### 3. Refresh availability for a system

Re-fetches **only** the real-time availability feeds (`station_status` + `free_bike_status`/`vehicle_status`) using the cached discovery URLs from a previous `fetch-station` run. Much faster than a full fetch since it skips discovery and station_information.

```bash
# List systems that have been fetched
npx tsx src/scripts/fetch-availability.ts --list
npx tsx src/scripts/fetch-availability.ts --list "dub"

# Refresh by system_id
npx tsx src/scripts/fetch-availability.ts dublin

# Refresh by name
npx tsx src/scripts/fetch-availability.ts "Citi Bike"

# Refresh by index
npx tsx src/scripts/fetch-availability.ts 0
```

Output is written to `data/availability/<system_id>.json`.

### Typical workflow

```bash
pnpm fetch-systems                                       # once: get all 1,200+ systems
npx tsx src/scripts/fetch-station.ts "Citi Bike"         # once: get stations + first snapshot
npx tsx src/scripts/fetch-availability.ts "Citi Bike"    # repeat: refresh availability
```

### 4. Build geo-index tiles

Reads all fetched station data from `data/stations/*.json`, extracts every geo point (stations + free-floating vehicles), and builds a two-tier spatial index of binary [kdbush](https://github.com/mourner/kdbush) tiles.

```bash
pnpm build-tiles

# Custom target size (default 5000 points per box)
pnpm build-tiles -- --target-size 3000
```

Output:
- `data/tiles/box-index.bin` — routing index (~5 KB, KDBush of ~120 box centers)
- `data/tiles/box-NNN.bin` — one data tile per box (~340 KB each, ~5000 points)

The tiling groups points into bounding boxes:
- Points are grouped by GBFS system first, keeping systems together in boxes
- Large systems (>6500 points) are recursively split along the median latitude or longitude
- Small nearby systems are greedily merged into the same box (within 500 km)
- Bounding boxes are expanded by 10% for overlap, with closest-center tiebreaking
- Result: ~120 boxes covering 598K+ stations and vehicles worldwide

#### Binary tile format

Both the box-index and data tiles use the same self-contained binary format:

```
┌──────────────────────────────────────────────────────────┐
│ HEADER (12 bytes)                                        │
│   magic: 0x4742 ("GB")                    [2 bytes]      │
│   version: 1                              [2 bytes]      │
│   point_count: N                          [4 bytes]      │
│   metadata_offset: M                      [4 bytes]      │
├──────────────────────────────────────────────────────────┤
│ KDBUSH INDEX (variable)                                  │
│   Raw kdbush ArrayBuffer — zero-copy restore             │
│   with KDBush.from()                                     │
├──────────────────────────────────────────────────────────┤
│ METADATA (starts at byte M)                              │
│   JSON-encoded metadata (UTF-8)                          │
│                                                          │
│   Box-index tiles:                                       │
│     BoxIndexMeta[] — { box, bbox, n }                    │
│                                                          │
│   Data tiles (compact string-table format):              │
│     { systems: ["velib", ...],                           │
│       types: ["station", "vehicle"],                     │
│       points: [{ i, s, t, name, cap? }, ...] }           │
│     s/t are indices into the systems/types tables         │
│     i is a sequential integer (point identity)           │
└──────────────────────────────────────────────────────────┘
```

### 5. Query nearest bikes

Given a latitude and longitude, finds the closest bike stations and vehicles using the two-tier KDBush index and [geokdbush](https://github.com/mourner/geokdbush) (haversine-aware kNN).

```bash
# Find 5 nearest (default)
pnpm query-nearest -- 48.8566 2.3522

# Find 10 nearest
pnpm query-nearest -- 48.8566 2.3522 --k 10
```

Output:

```
Querying nearest to (48.8566, 2.3522) with k=5…
Loaded box-index: 120 boxes

    #  Distance    System                Name                            Type      Cap
  ──────────────────────────────────────────────────────────────────────────────────────────
    1  80 m        velib-paris           Rue de Rivoli - Châtelet        station   34
    2  120 m       dott-paris            (dockless: #47)                 vehicle   —
    3  150 m       velib-paris           Place du Châtelet               station   28
    4  190 m       lime-paris            (dockless: #102)                vehicle   —
    5  230 m       velib-paris           Quai de la Mégisserie           station   42
```

The query loads exactly **one data tile** per request:
1. Loads the box-index (~5 KB, cached) and finds the 5 nearest box centers
2. Picks the box whose bounding box contains the query point (closest-center tiebreaking)
3. Loads that single box tile and runs kNN within it

### Full workflow

```bash
pnpm fetch-systems                                       # once: get all 1,200+ systems
npx tsx src/scripts/fetch-station.ts 0                   # fetch systems one by one (or batch)
pnpm build-tiles                                         # build geo-index from all fetched data
pnpm query-nearest -- 48.8566 2.3522                     # find nearest bikes to the Eiffel Tower
```

## Ingest pipeline

The ingest pipeline automates fetching, scheduling, and compacting GBFS data across all 1,200+ systems. It replaces manual per-system fetching with a continuous batch process that tracks changes and stores time-series snapshots.

### 1. Initialize the ingest database

Reads `data/systems.json` and creates a SQLite metadata database at `data/ingest.db`. Populates a `system_config` table with all systems, skipping any that require authentication.

```bash
pnpm fetch-systems       # prerequisite: need the systems catalog
pnpm ingest-init
```

### 2. Run the ingest loop

Continuously fetches GBFS feeds for all enabled systems on a schedule. Each system is polled at a configurable interval (default 5 minutes). Only feeds whose content has changed (SHA-256 hash comparison) are written to disk.

```bash
# Continuous mode — runs until interrupted (Ctrl+C)
pnpm ingest

# Single pass — fetch everything due, then exit
pnpm ingest -- --once

# Filter to systems matching a substring
pnpm ingest -- paris

# Override the loop interval (seconds between scheduling checks)
pnpm ingest -- --interval 60
```

**Scheduling**: Each system has three interval tiers — base (300s), rush (120s), and quiet (900s). Failing systems use exponential backoff based on consecutive failure count.

**Change detection**: Every fetched feed is hashed with SHA-256. Snapshots are only written when content differs from the previous fetch, avoiding redundant storage.

**Snapshots**: Changed feeds are written to time-bucketed directories:

```
data/snapshots/YYYY-MM-DD/HH-MM/{system_id}.{feed_type}.json
```

Feed types are `station_info`, `status`, and `vehicles`. Timestamps are rounded to 5-minute buckets.

**Concurrency**: Fetches run with 20 parallel requests and a per-host delay of 1 second to avoid overwhelming any single GBFS provider.

### 3. Check ingest health

Shows a dashboard of pipeline stats — total systems, enabled count, recent errors, failing systems with consecutive failure counts, and top active systems by fetch count.

```bash
pnpm ingest-status
```

### 4. Compact snapshots to Parquet

Converts raw JSON snapshots into compressed Parquet files for long-term storage. Extracts availability rows (station ID, bikes/docks available, timestamp) and station rows (name, capacity, lat/lon) into columnar format.

```bash
# Compact yesterday's snapshots (default)
pnpm compact

# Compact a specific date
pnpm compact -- --date 2025-01-15

# Compact all available dates
pnpm compact -- --all

# Keep raw JSON after compaction (default is to delete)
pnpm compact -- --keep
```

Output:
- `data/parquet/availability/{date}.parquet` — one file per day
- `data/parquet/stations.parquet` — updated with latest station info

### 5. Rebuild the spatial index

Rebuilds geo-index tiles only when station data has changed. Computes a hash of all station files and compares it to the previous build. Skips the rebuild if nothing changed.

```bash
pnpm rebuild-index

# Force rebuild even if data hasn't changed
pnpm rebuild-index -- --force
```

### Ingest data flow

```
pnpm ingest (batch fetcher)
  ├─ data/stations/{id}.json                              latest cached station data
  ├─ data/snapshots/YYYY-MM-DD/HH-MM/{id}.{type}.json    time-series snapshots
  └─ data/ingest.db                                       fetch logs + scheduling state

pnpm compact
  └─ data/parquet/availability/{date}.parquet              compressed history

pnpm rebuild-index
  └─ data/tiles/box-index.bin + box-NNN.bin               spatial index
```

### Bash batch scripts

Two shell scripts are provided for one-off bulk fetching outside the ingest pipeline:

- **`fetch-all-stations.bash`** — fetches station data for all ~1,700 systems in parallel (10 concurrent jobs via `xargs`)
- **`fetch-all-availability.bash`** — sequentially refreshes availability for all fetched systems

### Analysis scripts

Python scripts in `scripts/` for analyzing the fetched data:

- **`scripts/analyze-station-density.py`** — reports station/vehicle counts per system, bounding boxes, and geohash cell distribution at multiple precisions
- **`scripts/identify-hotspots.py`** — maps the top 40 densest geohash-4 cells to their contributing systems with city breakdown

## Cloudflare Worker

The entire system — ingest, tile building, and serving — runs on Cloudflare Workers. No external VPS needed. See [deploy.md](deploy.md) for full deployment instructions.

### Architecture

The Worker handles three concerns via separate handlers:

- **`fetch`** — HTTP routes for queries and management
- **`scheduled`** — cron triggers for ingest scheduling, tile planning, and catalog refresh
- **`queue`** — consumers for per-system GBFS fetches and per-box tile building

### Automated ingest pipeline

```
Cron (every 1 min)
  ↓ reads scheduling state from KV, filters to due systems
  ↓ enqueues one message per system → INGEST_QUEUE

INGEST_QUEUE consumer
  ↓ fetches GBFS feeds for one system (2-4 HTTP requests)
  ↓ writes station data + system metadata to KV
  ↓ if station geometry changed → sets plan:dirty flag

Planner cron (every 10 min, if dirty)
  ↓ loads system metadata from KV (~800 entries, ~800KB)
  ↓ runs metadata-based box assignment (no raw points needed)
  ↓ enqueues tile builds for changed boxes → TILE_QUEUE

TILE_QUEUE consumer (per box)
  ↓ loads station data for systems in this box from KV
  ↓ builds KDBush tile (~6500 points, ~10ms CPU)
  ↓ writes tile to KV
```

The metadata-based box assignment (`assignBoxesFromMeta`) runs the same split/merge algorithm as the CLI `assignPointsToBoxes`, but operates on per-system summaries (bbox, centroid, point count) instead of individual points. This makes it feasible to run on a single Worker invocation. Individual tiles are then built independently per box — each handles ~6500 points in <50ms, well within Worker limits.

### Key concepts

- **Plan Dirty** — When a system's station geometry changes (detected via content hash of the `station_information` feed), the ingest handler sets a `plan:dirty` flag in KV. This tells the planner cron (every 10 min) that box assignments need recalculating and affected tiles need rebuilding. In local dev, clear it manually with `/planner/run?sync=true`.
- **Tiles N/M** — N tiles currently exist in KV out of M boxes in the current plan. Missing tiles need to be built by running the planner (which builds tiles for changed boxes).
- **Sync mode (`?sync=true`)** — Queues don't process in `wrangler dev`, so sync mode runs the pipeline inline: `/ingest/run?sync=true` fetches systems directly, `/planner/run?sync=true` runs the planner and builds tiles in the same request. Not needed in production where queues handle this.
- **Schedule intervals** — Each system has `base_interval_s` (300s), `rush_interval_s` (120s), and `quiet_interval_s` (900s). The planner picks the interval based on time of day. After consecutive failures, exponential backoff kicks in (doubles each failure, max 1 hour).

### Local dev

```bash
pnpm exec wrangler dev --port 8787 --test-scheduled
```

Queues don't process locally, so use the `?sync=true` routes to run the pipeline inline:

```bash
# Seed the catalog and scheduling state (safe to re-run — neither deletes data)
#   /systems/refresh  — overwrites only the systems:catalog key
#   /ingest/init      — creates schedule entries for NEW systems only, skips existing ones
curl http://localhost:8787/systems/refresh
curl http://localhost:8787/ingest/init

# Fetch 50 systems inline (no queue needed)
curl "http://localhost:8787/ingest/run?sync=true&limit=50"

# Run planner + build tiles inline
curl "http://localhost:8787/planner/run?sync=true"

# Now queries work
curl "http://localhost:8787/nearest?lat=40.710052&lon=-74.018830&k=5"
```

The `--test-scheduled` flag also exposes a `/__scheduled` endpoint for testing cron triggers:

```bash
curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"           # enqueue due systems
curl "http://localhost:8787/__scheduled?cron=*/10+*+*+*+*"        # run planner
curl "http://localhost:8787/__scheduled?cron=0+3+*+*+*"           # catalog refresh
```

Note: Cron triggers enqueue to queues which don't process locally — the `?sync=true` routes above are the practical way to test the pipeline end-to-end.

### Routes

| Route | Description |
|---|---|
| `GET /` | Landing page with geolocation — redirects to `/nearby` |
| `GET /nearby?lat=&lon=` | Server-rendered HTML page showing nearest bikes |
| `GET /nearest?lat=&lon=&k=` | JSON API: nearest bikes (default k=5) |
| `GET /systems` | Return cached systems catalog from KV |
| `GET /systems/refresh` | Re-fetch systems.csv from GitHub, store in KV |
| `GET /systems/status?format=html` | Systems directory — every system with stats |
| `GET /station/:system_id` | Fetch full station data (cached 24h in KV) |
| `GET /availability/:system_id` | Refresh just availability using cached discovery |
| `GET /ingest/init` | Seed scheduling state for all systems in KV |
| `GET /ingest/status?format=html&n=30` | Ingest dashboard — JSON (default) or HTML, n=rows |
| `GET /ingest/run?sync=true&limit=N` | Fetch N due systems inline (local dev) |
| `GET /planner/run?sync=true` | Run planner + build tiles inline (local dev) |
| `GET /api` | List available API routes |

### Example

```bash
# Seed the catalog and initialize scheduling
curl http://localhost:8787/systems/refresh
curl http://localhost:8787/ingest/init

# Fetch systems and build tiles (local dev)
curl "http://localhost:8787/ingest/run?sync=true&limit=100"
curl "http://localhost:8787/planner/run?sync=true"

# Query nearest bikes (JSON)
curl "http://localhost:8787/nearest?lat=53.3498&lon=-6.2603&k=5"

# Or open the HTML UI in a browser
open "http://localhost:8787/nearby?lat=53.3498&lon=-6.2603"

# Fetch a single system directly (caches in KV)
curl http://localhost:8787/station/dublin
curl http://localhost:8787/availability/dublin
```

### Deploy

See [deploy.md](deploy.md) for full instructions. Quick start:

```bash
# Create KV namespace + Queues
pnpm exec wrangler kv namespace create GBFS_KV
pnpm exec wrangler queues create closest-bike-ingest
pnpm exec wrangler queues create closest-bike-tiles
pnpm exec wrangler queues create closest-bike-dlq

# Update wrangler.toml with the real namespace IDs, then:
pnpm exec wrangler deploy

# Initialize
curl https://<your-worker>.workers.dev/systems/refresh
curl https://<your-worker>.workers.dev/ingest/init
```

## Tests

```bash
pnpm test            # single run
pnpm test:watch      # watch mode
```

Tests use small fixture files in `src/test/fixtures/` with mock `fetch` — no network calls. Worker tests use a mock KV implementation.

## Project structure

```
src/
  types/gbfs.ts                          # TypeScript types for GBFS feeds + geo-index
  lib/
    gbfs-fetch.ts                        # Shared fetch helpers (fetchJson, findFeedUrl)
    fetch-systems-catalog.ts             # Pure fn: systems.csv → SystemsCatalog
    fetch-station-data.ts                # Pure fn: system → station/vehicle data
    fetch-availability.ts                # Pure fn: cached discovery → fresh availability
    box-assign.ts                        # Pure fn: assign points to bounding boxes
    box-assign-meta.ts                   # Pure fn: metadata-based box assignment (for Workers)
    geo-tile.ts                          # Pure fn: tile building + binary serialization
    geo-query.ts                         # Pure fn: two-tier kNN query with box routing
    content-hash.ts                      # Pure fn: content hashing for change detection
    kv-scheduling.ts                     # KV-based scheduling state (for Workers)
    ingest-db.ts                         # SQLite metadata DB for CLI ingest pipeline
    ingest-scheduler.ts                  # Batch ingest scheduling logic
    compact-parquet.ts                   # Parquet compaction for historical data
  scripts/
    fetch-systems.ts                     # CLI: fetches catalog → data/systems.json
    fetch-station.ts                     # CLI: fetches station data → data/stations/
    fetch-availability.ts                # CLI: refreshes availability → data/availability/
    build-tiles.ts                       # CLI: builds geo-index tiles → data/tiles/
    query-nearest.ts                     # CLI: queries nearest bikes from tiles
    ingest.ts                            # CLI: batch ingest with scheduling
    ingest-init.ts                       # CLI: initialize ingest database
    ingest-status.ts                     # CLI: show ingest status
    compact.ts                           # CLI: compact snapshots to parquet
    rebuild-index.ts                     # CLI: rebuild index with change detection
  test/
    fixtures/                            # Small example JSON/CSV for tests
    fetch-systems-catalog.test.ts
    fetch-station-data.test.ts
    fetch-availability.test.ts
    box-assign.test.ts
    box-assign-meta.test.ts
    geo-tile.test.ts
    geo-query.test.ts
    content-hash.test.ts
    kv-scheduling.test.ts
    ingest-db.test.ts
    ingest-scheduler.test.ts
    compact-parquet.test.ts
worker/
  index.ts                               # Cloudflare Worker (routes + cron + queues)
  ingest.ts                              # Queue consumer: per-system GBFS fetches
  planner.ts                             # Box assignment planner (metadata-based)
  tile-builder.ts                        # Queue consumer: per-box tile building
  pages.ts                               # Server-rendered HTML pages
  index.test.ts                          # Worker tests with mock KV
  tsconfig.json                          # Worker-specific TS config
wrangler.toml                            # Wrangler configuration (KV + Queues + crons)
deploy.md                                # Full deployment guide
data/                                    # Fetched data (gitignored)
  stations/                              #   Per-system station data JSON files
  availability/                          #   Per-system availability JSON files
  tiles/                                 #   Geo-index tiles (box-index.bin + box-NNN.bin)
```

## Architecture

The library functions in `src/lib/` are pure — they take an optional `fetch` parameter and do no file I/O. This makes them callable from:

- **Local CLI scripts** (`src/scripts/`) — use Node's global `fetch`, write to disk
- **Cloudflare Workers** — pass the Worker's `fetch` binding, store in KV/R2/D1
- **Unit tests** — pass a mock `fetch`, assert on returned objects

### How GBFS discovery works

```
systems.csv ──→ gbfs.json ──→ station_information.json   (static, fetch once)
(master list)   (per system)   station_status.json        (real-time, refresh)
                               free_bike_status.json      (real-time, refresh)
```

The scraper handles both GBFS v2.x (feeds nested under language keys like `data.en.feeds`) and v3.0 (flat `data.feeds` array), and the v3 rename of `free_bike_status` → `vehicle_status`.

### Two-phase fetch design

1. **`fetch-station-data`** — full fetch: discovery → resolve all feed URLs → fetch station_information + station_status + free_bike_status. Caches the discovery response in the output file.
2. **`fetch-availability`** — lightweight refresh: reads cached discovery → fetches only station_status + free_bike_status/vehicle_status. Skips the discovery round-trip entirely.

This separation means you can poll availability every few minutes without redundantly re-fetching static station info or re-doing discovery.

### Geo-index architecture

The geo-index is built from scraped station data and uses two key libraries:

- **[kdbush](https://github.com/mourner/kdbush)** — static KD-tree for 2D points. 2× less memory than flatbush for point data. Serializes to/from `ArrayBuffer` with zero-copy `KDBush.from()` restore.
- **[geokdbush](https://github.com/mourner/geokdbush)** — haversine-aware kNN queries on kdbush indexes. `around(index, lon, lat, k)` returns indices sorted by distance. ~0.025ms per query on 500K points.

#### Two-tier KDBush architecture

The spatial index has two tiers, both using the same binary tile format and KDBush:

```
┌─────────────────────────────────────────────────────────────────────┐
│  Tier 1: box-index.bin (~5 KB)                                      │
│    KDBush of ~120 box center-points                                 │
│    Metadata: [{ box: "box-001", bbox: {...}, n: 4832 }, ...]        │
│                                                                     │
│  Tier 2: box-NNN.bin (~340 KB each, ~120 tiles)                     │
│    KDBush of ~5000 station/vehicle points                           │
│    Metadata: { systems: [...], types: [...], points: [...] }        │
│    Compact format — system_id and type stored as string-table refs  │
└─────────────────────────────────────────────────────────────────────┘
```

#### Box assignment strategy

Points are grouped into boxes by the `assignPointsToBoxes()` algorithm:

1. **System-first grouping** — all points from a GBFS system start in one group
2. **Recursive median-split** — groups with >6500 points are split along the median lat or lon
3. **Greedy merge** — small groups are merged with their nearest neighbor (within 500 km)
4. **Bbox expansion** — bounding boxes are expanded by 10% to create overlap zones

This keeps systems together (no fragmentation across arbitrary grid cells), handles dense cities naturally via overlap + closest-center tiebreaking, and eliminates the need for hardcoded city zones or geohash cells.

#### Query flow

```
lat,lon → around(boxIndex, lon, lat, 5) → check bbox containment → closest center wins
       → load single box-NNN.bin → around(tileIndex, lon, lat, k) → results
```

A query always loads exactly **1 data tile**. The box-index (~5 KB) is loaded once and cached. Total: 2 KV reads on first request, 1 KV read on subsequent requests. CPU budget is well under 5ms — within Cloudflare Workers free tier limits.
