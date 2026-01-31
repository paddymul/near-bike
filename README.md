# closest-bike

Find the closest bike share station to you, anywhere in the world.

Scrapes [GBFS](https://github.com/MobilityData/gbfs) (General Bikeshare Feed Specification) feeds from 1,200+ systems across 50+ countries.

## Setup

```bash
pnpm install
```

## Scripts

### Fetch the systems catalog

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

### Fetch station data for a system

Reads `data/systems.json`, resolves a system's auto-discovery endpoint, and fetches its station/vehicle data.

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

## Tests

```bash
pnpm test            # single run
pnpm test:watch      # watch mode
```

Tests use small fixture files in `src/test/fixtures/` with mock `fetch` — no network calls.

## Project structure

```
src/
  types/gbfs.ts                          # TypeScript types for GBFS feeds
  lib/
    fetch-systems-catalog.ts             # Pure fn: systems.csv → SystemsCatalog
    fetch-station-data.ts                # Pure fn: system → station/vehicle data
  scripts/
    fetch-systems.ts                     # CLI: fetches catalog → data/systems.json
    fetch-station.ts                     # CLI: fetches station data → data/stations/
  test/
    fixtures/                            # Small example JSON/CSV for tests
    fetch-systems-catalog.test.ts
    fetch-station-data.test.ts
data/                                    # Fetched data (gitignored)
```

## Architecture

The library functions in `src/lib/` are pure — they take an optional `fetch` parameter and do no file I/O. This makes them callable from:

- **Local CLI scripts** (`src/scripts/`) — use Node's global `fetch`, write to disk
- **Cloudflare Workers** — pass the Worker's `fetch` binding, store in KV/R2/D1
- **Unit tests** — pass a mock `fetch`, assert on returned objects

### How GBFS discovery works

```
systems.csv ──→ gbfs.json ──→ station_information.json
(master list)   (per system)   station_status.json
                               free_bike_status.json
```

The scraper handles both GBFS v2.x (feeds nested under language keys like `data.en.feeds`) and v3.0 (flat `data.feeds` array), and the v3 rename of `free_bike_status` → `vehicle_status`.
