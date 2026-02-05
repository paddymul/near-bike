# Operations

How to run, monitor, and operate closest-bike.

## Architecture

Tile-based crawl architecture. The **tile** is the only unit of work:

1. **Cron** (every minute): picks a cohort of ~10 tiles via `minute % 15`, enqueues them
2. **Queue consumer**: fetches all systems in a tile, rebuilds the KDBush spatial index inline
3. **Planner** (daily): reads catalog + station data, runs box assignment, writes tile metadata + cohort map

No per-system scheduling. No shared blobs. Each tile is fully independent.

## Running locally

### Prerequisites

- [Node.js](https://nodejs.org/) v20+
- [pnpm](https://pnpm.io/)

```bash
pnpm install
```

### Start the Worker locally

```bash
pnpm exec wrangler dev --port 8787 --test-scheduled
```

Queues don't process in `wrangler dev`, so use `?sync=true` routes to run the pipeline inline.

### Cold start: seed data and build tiles

```bash
# 1. Fetch the GBFS systems catalog
curl http://localhost:8787/systems/refresh

# 2. Run planner (creates tile-meta, cohorts, box-index) + enqueue all tiles
curl http://localhost:8787/ingest/init

# 3. Crawl tiles inline (no queue needed in dev)
#    limit=50 crawls 50 tiles; use a higher number for more coverage
curl "http://localhost:8787/ingest/run?sync=true&limit=50"

# 4. Re-run planner to rebuild box-index with real station data + crawl all tiles
curl "http://localhost:8787/planner/run?sync=true"

# 5. Now queries work
curl "http://localhost:8787/nearest?lat=40.710052&lon=-74.018830&k=5"

# Or open the HTML UI
open "http://localhost:8787/nearby?lat=53.3498&lon=-6.2603"
```

### Testing cron triggers

The `--test-scheduled` flag exposes a `/__scheduled` endpoint:

```bash
curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"           # modulo enqueue
curl "http://localhost:8787/__scheduled?cron=0+3+*+*+*"           # catalog refresh + replan
```

Note: cron triggers enqueue to queues which don't process locally — the `?sync=true` routes above are the practical way to test end-to-end.

### Running the CLI ingest pipeline (alternative)

You can also run the full ingest pipeline locally using the CLI scripts instead of the Worker:

```bash
pnpm fetch-systems       # download the GBFS systems catalog
pnpm ingest-init         # initialize SQLite metadata DB
pnpm ingest              # continuous ingest loop (Ctrl+C to stop)
pnpm ingest -- --once    # or: single pass then exit
```

The CLI ingest writes snapshots to `data/snapshots/` and logs to `data/ingest.db`. Use `pnpm compact` to compress snapshots to Parquet.

### Running tests

```bash
pnpm test            # single run
pnpm test:watch      # watch mode
```

Tests use fixture files in `src/test/fixtures/` with mock `fetch` — no network calls.

---

## Monitoring

### Status endpoints

| Endpoint | Description |
|---|---|
| `/ingest/status` | Pipeline health dashboard (JSON) |
| `/ingest/status?format=html` | Pipeline health dashboard (HTML) |
| `/ingest/status?format=html&n=50` | Dashboard with more rows |
| `/systems/status?format=html` | Systems directory with per-system stats |
| `/api` | List all available routes |

### Ingest status dashboard

The ingest status page (`/ingest/status`) shows:

- **Summary**: total systems, crawled, never-fetched
- **Tiles N/M**: how many tiles exist vs how many the cohort map expects (highlights missing/orphan tiles)
- **Recent crawls**: the N most recently successful fetches with age
- **Oldest crawls**: the N oldest successful fetches (stale systems)
- **Never-fetched systems**: systems in tile-meta but no station data in KV yet

### Systems directory

The systems page (`/systems/status?format=html`) lists every GBFS system with:

- System name, location, country code
- Station count and bike count
- Last fetch time with human-readable age

### Key health indicators

| Indicator | Healthy | Unhealthy |
|---|---|---|
| Never-fetched count | 0 or decreasing | Large or growing |
| Tiles N/M | N = M | N < M (missing tiles) |
| Oldest crawl age | < 20 minutes | > 1 hour |

---

## Monitoring on Cloudflare

### Cron triggers

Two scheduled triggers run the pipeline:

| Schedule | Handler | Purpose |
|---|---|---|
| `* * * * *` | `enqueueTileCohort` | Every minute: `minute % 15` → enqueue ~10 tiles |
| `0 3 * * *` | `refreshCatalog + runPlanner` | Daily at 03:00 UTC: re-fetch catalog, recompute tile assignments |

### Queues

| Queue | Batch size | Retries | Purpose |
|---|---|---|---|
| `cb-crawl-v3` | 5 | 3 | Per-tile crawl: fetch all systems + rebuild tile |
| `cb-dlq-v3` | — | — | Dead letter queue for permanently failed messages |

Monitor queue depth and error rates in the Cloudflare dashboard under **Workers & Pages > Queues**.

### KV namespace

All state lives in the `GBFS_KV` namespace. Key layout:

| Key pattern | Contents | Written by | Read by |
|---|---|---|---|
| `systems:catalog` | Full GBFS catalog (~500 KB) | daily cron | planner |
| `tile-meta:{boxId}` | Crawl manifest: system URLs + bbox (~2-4 KB each) | planner | queue consumer |
| `tile-cohorts` | Modulo scheduling map: cohort → boxIds (~3 KB) | planner | cron (cached in module) |
| `station:{system_id}` | Cached GBFS station data (varies) | queue consumer | queue consumer |
| `tile:{boxId}` | Binary KDBush spatial index (~300-600 KB each) | queue consumer | `/nearest` queries |
| `tile:box-index` | Master routing index (~5 KB) | planner | `/nearest` queries |

### KV operations per cycle

With ~149 tiles and 15 cohorts (~10 tiles/minute, 2 batches/minute):

| Operation | Reads | Writes |
|---|---|---|
| Cron | 0 (cached) | 0 |
| Per tile: 1 tile-meta + ~8 station reads | 9 | — |
| Per tile: ~8 station writes + 1 tile write | — | 9 |
| **Per minute (~10 tiles)** | **~90** | **~90** |
| **Per 15-min cycle** | **~1,350** | **~1,350** |

### Cloudflare dashboard checklist

1. **Workers > Metrics**: check request count, error rate, CPU time per invocation
2. **Workers > Logs**: tail real-time logs or check for exceptions
3. **Queues**: monitor queue depth, message throughput, DLQ size
4. **KV**: check storage usage and read/write operation counts
5. **Cron Triggers**: verify triggers are firing (check in Workers > Triggers)

### Manual operations

```bash
# Force the planner to run (recompute tile assignments)
curl https://<your-worker>.workers.dev/planner/run

# Refresh the systems catalog on demand
curl https://<your-worker>.workers.dev/systems/refresh

# Re-initialize (replan + enqueue all tiles for crawl)
curl https://<your-worker>.workers.dev/ingest/init
```

### Troubleshooting

**Tiles not building**: Check `/ingest/status` for missing tiles. Force a planner run with `/planner/run`. Check the DLQ for failed crawl messages.

**Never-fetched count not decreasing**: The modulo cron cycles through all tiles every 15 minutes. If systems stay unfetched, check queue throughput — the crawl queue may be backed up, or many upstream feeds may be unreachable.

**Stale data**: Check the "oldest crawls" section of `/ingest/status`. If many systems haven't been fetched in > 20 minutes, the cron trigger may not be firing — verify in the Cloudflare dashboard under Triggers.

**Adjusting crawl interval**: Change the number of cohorts in `tile-scheduling.ts` (`DEFAULT_NUM_COHORTS`). 5 cohorts = 5 min cycle, 15 cohorts = 15 min cycle, etc.

---

## Glossary

- **Tile** — A geographic bounding box containing ~5,000 station/vehicle points. The tile is the unit of crawling, indexing, and querying.
- **Cohort** — A subset of tiles scheduled for the same minute. With 15 cohorts and 149 tiles, each cohort has ~10 tiles.
- **tile-meta** — Self-contained crawl manifest for one tile. Contains pre-baked system URLs, bbox, and center. Stored at `tile-meta:{boxId}`.
- **tile-cohorts** — Maps cohort number → list of boxIds. Used by the modulo cron. Cached in Worker module scope.
- **Tiles N/M** — N tiles currently exist in KV out of M expected from the cohort map. N < M means tiles are missing.
- **Sync mode (`?sync=true`)** — Runs queue work inline in the HTTP request. Required for local dev since queues don't process in `wrangler dev`.
- **Never Fetched** — A system that appears in tile-meta but has no cached station data in KV yet.
