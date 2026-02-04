# Deploying closest-bike to Cloudflare

Two deployment modes: **Workers-only** (everything on Cloudflare) or **hybrid** (CLI ingest + Workers serving).

---

## Mode A: Workers-only (recommended)

Everything runs on Cloudflare Workers — ingest, tile building, and serving. No external VPS needed.

### Prerequisites

- [Node.js](https://nodejs.org/) (v20+)
- [pnpm](https://pnpm.io/)

### 0. Set up Cloudflare

1. **Create a Cloudflare account** at [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up) if you don't have one.

2. **Enable the Workers Paid plan** — required for Queues and cron triggers. Go to **Workers & Pages** in the dashboard sidebar, then **Plans** to upgrade.

3. **Install project dependencies** (this includes `wrangler` as a dev dependency):

   ```bash
   pnpm install
   ```

4. **Log in to Cloudflare from the CLI**:

   ```bash
   pnpm exec wrangler login
   ```

   This opens a browser window for authentication. Once you approve, wrangler stores the credentials locally.

5. **Verify it worked**:

   ```bash
   pnpm exec wrangler whoami
   ```

### 1. Create KV namespace and Queues

```bash
# KV namespace
pnpm exec wrangler kv namespace create GBFS_KV
pnpm exec wrangler kv namespace create GBFS_KV --preview

# Queues
pnpm exec wrangler queues create closest-bike-ingest
pnpm exec wrangler queues create closest-bike-tiles
pnpm exec wrangler queues create closest-bike-dlq
```

Update `wrangler.toml` with the KV namespace IDs:

```toml
[[kv_namespaces]]
binding = "GBFS_KV"
id = "<production-id>"
preview_id = "<preview-id>"
```

The Queue names in `wrangler.toml` are already configured.

### 2. Deploy the Worker

```bash
pnpm exec wrangler deploy
```

This deploys `worker/index.ts` with all three handlers:
- **fetch** — HTTP routes for queries and management
- **scheduled** — cron triggers for ingest scheduling and catalog refresh
- **queue** — consumers for ingest and tile building

### 3. Initialize the system

After the first deploy, seed the catalog and schedule entries:

```bash
# Fetch the GBFS systems catalog from MobilityData
curl https://<your-worker>.workers.dev/systems/refresh

# Create scheduling state for all systems in KV
curl https://<your-worker>.workers.dev/ingest/init
```

The cron triggers will now start automatically:
- **Every minute**: enqueue due systems for GBFS fetching
- **Every 10 minutes**: run the box planner if station data changed
- **Daily at 03:00 UTC**: refresh the systems catalog

### 4. Verify it's working

```bash
# Check ingest status
curl https://<your-worker>.workers.dev/ingest/status

# After tiles are built, query nearest stations
curl "https://<your-worker>.workers.dev/nearest?lat=48.8566&lon=2.3522&k=5"
```

### 5. Custom domain (optional)

```toml
routes = [
  { pattern = "bikes.yourdomain.com/*", zone_name = "yourdomain.com" }
]
```

### How it works

```
Cron (every 1 min)
  ↓ reads schedule:* from KV, filters to due systems
  ↓ enqueues one message per system → INGEST_QUEUE

INGEST_QUEUE consumer
  ↓ fetches GBFS feeds for one system (2-4 HTTP requests)
  ↓ writes station data to KV: station:{system_id}
  ↓ computes system metadata (bbox, centroid, point count)
  ↓ writes metadata to KV: meta:{system_id}
  ↓ if station info changed → sets plan:dirty flag

Planner cron (every 10 min, if dirty)
  ↓ loads all system metadata from KV (~800 entries, ~800KB)
  ↓ runs metadata-based box assignment (no raw points needed)
  ↓ diffs against previous plan
  ↓ enqueues tile builds for changed boxes → TILE_QUEUE

TILE_QUEUE consumer (per box)
  ↓ loads station data for systems in this box from KV
  ↓ builds KDBush tile (~6500 points, ~10ms CPU)
  ↓ writes tile to KV: tile:{boxId}
  ↓ final message rebuilds box-index
```

### KV key layout

| Key | Value |
|-----|-------|
| `systems:catalog` | Systems catalog JSON |
| `schedule:index` | List of all system IDs |
| `schedule:{system_id}` | Scheduling config + last fetch times + backoff state |
| `meta:{system_id}` | System bbox, centroid, point count (~100 bytes) |
| `plan:boxes` | Box assignment plan (boxId → system_ids mapping) |
| `plan:dirty` | Flag set when station data changes |
| `station:{system_id}` | Full GBFS station data (24h TTL) |
| `tile:{boxId}` | Binary KDBush tile (~300-600KB) |
| `tile:box-index` | Box routing index (~5KB) |

### Why this fits in Workers

| Concern | How it's handled |
|---------|-----------------|
| Long-running ingest loop | Decomposed into cron + per-system queue messages |
| SQLite scheduling DB | Replaced with KV entries (per-system JSON, ~200 bytes each) |
| 600K points for box assignment | Replaced with system-level metadata (~800 entries, ~100 bytes each) |
| 97MB tile build | Each tile built independently (~6500 points, ~600KB, <50ms CPU) |
| Filesystem snapshots | Skipped (KV is the source of truth; R2 can be added later) |

### Manual operations

```bash
# Manually trigger the planner (instead of waiting for cron)
curl https://<your-worker>.workers.dev/planner/run

# Refresh the systems catalog on demand
curl https://<your-worker>.workers.dev/systems/refresh

# Re-initialize schedules (e.g., after catalog changes)
curl https://<your-worker>.workers.dev/ingest/init
```

### Local development

```bash
# Requires Node.js v20+
nvm use 20

# Run locally with Miniflare
pnpm exec wrangler dev --port 8787 --test-scheduled
```

Queues don't process locally, so use the `?sync=true` routes to run the pipeline inline:

```bash
# Seed data
curl http://localhost:8787/systems/refresh
curl http://localhost:8787/ingest/init

# Fetch 50 systems and build tiles (all inline, no queues needed)
curl "http://localhost:8787/ingest/run?sync=true&limit=50"
curl "http://localhost:8787/planner/run?sync=true"

# Query nearest bikes
curl "http://localhost:8787/nearest?lat=48.8566&lon=2.3522&k=5"
```

The `--test-scheduled` flag also exposes `/__scheduled` for testing cron triggers:

```bash
curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"           # enqueue due systems
curl "http://localhost:8787/__scheduled?cron=*/10+*+*+*+*"        # run planner
curl "http://localhost:8787/__scheduled?cron=0+3+*+*+*"           # catalog refresh
```

Note: Cron triggers enqueue to queues which don't process locally — the `?sync=true` routes are the practical way to test end-to-end.

---

## Mode B: Hybrid (CLI ingest + Workers serving)

Run the ingest pipeline and tile building locally (or on a VPS/CI), then upload tiles to KV for the Worker to serve.

### Prerequisites

- [Node.js](https://nodejs.org/) (v20+)
- [pnpm](https://pnpm.io/)
- Cloudflare account and wrangler CLI — complete **Mode A, Step 0** above if you haven't already

### 1. Create the KV namespace

```bash
pnpm exec wrangler kv namespace create GBFS_KV
pnpm exec wrangler kv namespace create GBFS_KV --preview
```

Update `wrangler.toml` with the real namespace IDs.

### 2. Build the geo-index tiles locally

```bash
pnpm fetch-systems                    # download GBFS systems catalog
bash fetch-all-stations.bash          # fetch station data for all systems
pnpm build-tiles                      # build KDBush binary tiles
```

This produces `data/tiles/box-index.bin` and ~120 `data/tiles/box-*.bin` files (~97 MB total).

### 3. Upload tiles to KV

```bash
# Upload box-index
pnpm exec wrangler kv key put --namespace-id <production-id> \
  "tile:box-index" --path data/tiles/box-index.bin

# Upload all data tiles
for f in data/tiles/box-*.bin; do
  key="tile:$(basename "$f" .bin)"
  echo "Uploading $key"
  pnpm exec wrangler kv key put --namespace-id <production-id> \
    "$key" --path "$f"
done
```

### 4. Deploy the Worker

```bash
pnpm exec wrangler deploy
```

### 5. Seed the systems catalog

```bash
curl https://<your-worker>.workers.dev/systems/refresh
```

### 6. Custom domain (optional)

Add a custom domain via the Cloudflare dashboard under **Workers & Pages > closest-bike > Settings > Domains & Routes**, or in `wrangler.toml`:

```toml
routes = [
  { pattern = "bikes.yourdomain.com/*", zone_name = "yourdomain.com" }
]
```

### Updating tiles

When station data changes (new systems, station relocations), re-run the pipeline and re-upload:

```bash
bash fetch-all-stations.bash
pnpm rebuild-index              # only rebuilds if station data changed
# then re-upload changed tiles to KV (same for-loop as step 3)
```

### Running the continuous ingest daemon

For ongoing data collection with time-series snapshots:

```bash
pnpm fetch-systems       # prerequisite: need the systems catalog
pnpm ingest-init         # initialize SQLite metadata DB
pnpm ingest              # run continuous ingest loop (Ctrl+C to stop)
pnpm ingest -- --once    # or: single pass then exit
```

The ingest daemon writes snapshots to `data/snapshots/` and logs to `data/ingest.db`. Use `pnpm compact` to compress snapshots to Parquet for long-term storage.
