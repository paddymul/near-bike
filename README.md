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

## Cloudflare Worker

The same library functions are exposed as a Cloudflare Worker with KV caching.

### Local dev

```bash
# Requires Node >= 20
npx wrangler dev --port 8787
```

### Routes

| Route | Description |
|---|---|
| `GET /systems` | Return cached systems catalog from KV |
| `GET /systems/refresh` | Re-fetch systems.csv from GitHub, store in KV |
| `GET /station/:system_id` | Fetch full station data (cached 24h in KV) |
| `GET /availability/:system_id` | Refresh just availability using cached discovery |

### Example

```bash
# Seed the catalog
curl http://localhost:8787/systems/refresh

# Fetch Dublin stations (caches in KV)
curl http://localhost:8787/station/dublin

# Refresh just availability (fast — skips discovery)
curl http://localhost:8787/availability/dublin
```

### Cron

The worker includes a `scheduled` handler that refreshes the systems catalog. Uncomment the cron trigger in `wrangler.toml` to enable it.

### Deploy

```bash
# Create the KV namespace
npx wrangler kv namespace create GBFS_KV

# Update wrangler.toml with the real namespace IDs, then:
npx wrangler deploy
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
  types/gbfs.ts                          # TypeScript types for GBFS feeds
  lib/
    gbfs-fetch.ts                        # Shared fetch helpers (fetchJson, findFeedUrl)
    fetch-systems-catalog.ts             # Pure fn: systems.csv → SystemsCatalog
    fetch-station-data.ts                # Pure fn: system → station/vehicle data
    fetch-availability.ts                # Pure fn: cached discovery → fresh availability
  scripts/
    fetch-systems.ts                     # CLI: fetches catalog → data/systems.json
    fetch-station.ts                     # CLI: fetches station data → data/stations/
    fetch-availability.ts                # CLI: refreshes availability → data/availability/
  test/
    fixtures/                            # Small example JSON/CSV for tests
    fetch-systems-catalog.test.ts
    fetch-station-data.test.ts
    fetch-availability.test.ts
worker/
  index.ts                               # Cloudflare Worker (routes + cron)
  index.test.ts                          # Worker tests with mock KV
  tsconfig.json                          # Worker-specific TS config
wrangler.toml                            # Wrangler configuration
data/                                    # Fetched data (gitignored)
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
