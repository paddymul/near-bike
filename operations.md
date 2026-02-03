# Operations

How to run, monitor, and operate closest-bike.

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

### Seed data and build tiles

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

# Or open the HTML UI
open "http://localhost:8787/nearby?lat=53.3498&lon=-6.2603"
```

### Testing cron triggers

The `--test-scheduled` flag exposes a `/__scheduled` endpoint:

```bash
curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"           # enqueue due systems
curl "http://localhost:8787/__scheduled?cron=*/10+*+*+*+*"        # run planner
curl "http://localhost:8787/__scheduled?cron=0+3+*+*+*"           # catalog refresh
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

- **Summary**: total systems, enabled, crawled, never-fetched, currently failing
- **Plan dirty**: whether station geometry has changed and tiles need rebuilding
- **Tiles N/M**: how many tiles exist vs how many the plan expects (highlights missing/orphan tiles)
- **Recent crawls**: the N most recently successful fetches with age
- **Oldest crawls**: the N oldest successful fetches (stale systems)
- **Failing systems**: sorted by consecutive failure count, with last success/failure times
- **Never-fetched systems**: systems with schedule entries but no successful crawl yet

### Systems directory

The systems page (`/systems/status?format=html`) lists every GBFS system with:

- System name, location, country code
- Station count and bike count
- Last success/failure times with human-readable age
- Consecutive failure count
- Enabled/disabled status

### Key health indicators

| Indicator | Healthy | Unhealthy |
|---|---|---|
| Never-fetched count | 0 or decreasing | Large or growing |
| Failing count | 0 or low single digits | Dozens+ or climbing |
| Plan dirty | `false` (or `true` briefly) | `true` for extended periods |
| Tiles N/M | N = M | N < M (missing tiles) |
| Oldest crawl age | < 1 hour | > 24 hours |

---

## Monitoring on Cloudflare

### Cron triggers

Three scheduled triggers run the pipeline automatically:

| Schedule | Handler | Purpose |
|---|---|---|
| `* * * * *` | `enqueueDueSystems` | Every minute: enqueue systems that are due for a fetch |
| `*/10 * * * *` | `runPlannerIfDirty` | Every 10 min: recalculate box assignments if station data changed |
| `0 3 * * *` | `refreshCatalog` | Daily at 03:00 UTC: re-fetch the GBFS systems catalog |

### Queues

| Queue | Batch size | Retries | Purpose |
|---|---|---|---|
| `closest-bike-ingest` | 10 | 3 | Per-system GBFS fetches |
| `closest-bike-tiles` | 5 | 2 | Per-box tile builds |
| `closest-bike-dlq` | — | — | Dead letter queue for permanently failed messages |

Monitor queue depth and error rates in the Cloudflare dashboard under **Workers & Pages > Queues**.

### KV namespace

All state lives in the `GBFS_KV` namespace. Key layout:

| Key pattern | Contents | Size |
|---|---|---|
| `systems:catalog` | Full systems catalog JSON | ~500 KB |
| `schedule:index` | List of all system IDs | ~50 KB |
| `schedule:{system_id}` | Per-system schedule + backoff state | ~200 bytes each |
| `meta:{system_id}` | System bbox, centroid, point count | ~100 bytes each |
| `station:{system_id}` | Full GBFS station data | varies |
| `plan:boxes` | Box assignment plan (boxId → system_ids) | ~50 KB |
| `plan:dirty` | Flag: `"true"` when station data changed | tiny |
| `tile:{boxId}` | Binary KDBush tile | ~300-600 KB each |
| `tile:box-index` | Box routing index | ~5 KB |

Monitor KV read/write counts and storage in the Cloudflare dashboard under **Workers & Pages > KV**.

### Cloudflare dashboard checklist

1. **Workers > Metrics**: check request count, error rate, CPU time per invocation
2. **Workers > Logs**: tail real-time logs or check for exceptions
3. **Queues**: monitor queue depth, message throughput, DLQ size
4. **KV**: check storage usage and read/write operation counts
5. **Cron Triggers**: verify triggers are firing (check in Workers > Triggers)

### Manual operations

```bash
# Force the planner to run (instead of waiting for cron)
curl https://<your-worker>.workers.dev/planner/run

# Refresh the systems catalog on demand
curl https://<your-worker>.workers.dev/systems/refresh

# Re-initialize schedules (e.g., after catalog changes — only adds NEW systems)
curl https://<your-worker>.workers.dev/ingest/init
```

### Troubleshooting

**Tiles not building**: Check if `plan:dirty` is stuck at `false` — this means no station geometry changes were detected. Force a planner run with `/planner/run`. Check the DLQ for failed tile build messages.

**Systems stuck in failing state**: Check `/ingest/status` for the failing systems list. Consecutive failures trigger exponential backoff (doubles each failure, max 1 hour). The system will recover automatically once the upstream GBFS feed starts responding.

**Never-fetched count not decreasing**: The every-minute cron prioritises never-fetched systems. If the count stays high, check queue throughput — the ingest queue may be backed up, or many upstream feeds may be unreachable.

**Stale data**: Check the "oldest crawls" section of `/ingest/status`. If many systems haven't been fetched in hours, the cron trigger may not be firing — verify in the Cloudflare dashboard under Triggers.

---

## Glossary

- **Plan Dirty** — Flag set when a system's `station_information` content hash changes, signalling that box assignments and tiles need recalculating.
- **Tiles N/M** — N tiles currently exist in KV out of M boxes in the current plan. N < M means tiles are missing and need building.
- **Sync mode (`?sync=true`)** — Runs queue work inline in the HTTP request. Required for local dev since queues don't process in `wrangler dev`.
- **Schedule intervals** — Each system has `base_interval_s` (300s), `rush_interval_s` (120s), `quiet_interval_s` (900s). Time-of-day determines which interval is used. Consecutive failures add exponential backoff (max 1 hour).
- **Never Fetched** — A system that has a schedule entry but has never been successfully crawled.
- **Consecutive Fails** — Number of sequential fetch failures for a system. Drives exponential backoff.
