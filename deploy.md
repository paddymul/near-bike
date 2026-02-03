# Deploying closest-bike to Cloudflare

## Prerequisites

- [Node.js](https://nodejs.org/) (v18+)
- [pnpm](https://pnpm.io/)
- A [Cloudflare account](https://dash.cloudflare.com/sign-up) with Workers and KV enabled
- `wrangler` CLI (installed as a dev dependency: `pnpm exec wrangler`)

## 1. Create the KV namespace

```bash
pnpm exec wrangler kv namespace create GBFS_KV
pnpm exec wrangler kv namespace create GBFS_KV --preview
```

This outputs namespace IDs. Update `wrangler.toml` with the real values:

```toml
[[kv_namespaces]]
binding = "GBFS_KV"
id = "<production-id>"
preview_id = "<preview-id>"
```

## 2. Build the geo-index tiles locally

The tile-building pipeline runs on Node.js (not in the Worker). Run the full pipeline before deploying:

```bash
pnpm fetch-systems                    # download GBFS systems catalog
bash fetch-all-stations.bash          # fetch station data for all systems
pnpm build-tiles                      # build KDBush binary tiles
```

This produces `data/tiles/box-index.bin` and ~120 `data/tiles/box-*.bin` files (~97 MB total).

## 3. Upload tiles to KV

Bulk-upload the binary tiles into the `GBFS_KV` namespace. Each tile is stored with the key convention `tile:<filename-without-extension>`:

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

## 4. Enable the cron trigger (optional)

Uncomment the cron line in `wrangler.toml` to auto-refresh the systems catalog daily:

```toml
[triggers]
crons = ["0 3 * * *"]
```

## 5. Deploy the Worker

```bash
pnpm exec wrangler deploy
```

This deploys `worker/index.ts` as the `closest-bike` Worker.

## 6. Seed the systems catalog

After the first deploy, the systems catalog KV entry is empty. Trigger an initial fetch:

```bash
curl https://<your-worker>.workers.dev/systems/refresh
```

Or wait for the cron trigger if you enabled it.

## 7. Custom domain (optional)

Add a custom domain via the Cloudflare dashboard under **Workers & Pages > closest-bike > Settings > Domains & Routes**, or in `wrangler.toml`:

```toml
routes = [
  { pattern = "bikes.yourdomain.com/*", zone_name = "yourdomain.com" }
]
```

## Updating tiles

When station data changes (new systems, station relocations), re-run the pipeline and re-upload:

```bash
bash fetch-all-stations.bash
pnpm rebuild-index              # only rebuilds if station data changed
# then re-upload changed tiles to KV (same for-loop as step 3)
```

---

## Can crawling and re-indexing run on Cloudflare Workers?

**Short answer: no, not with the current architecture.** The ingest pipeline and tile-building process have requirements that exceed what Workers can provide.

### Why Workers can't run the ingest pipeline

| Constraint | Workers limit | Ingest requirement |
|---|---|---|
| **CPU time** | 30s (paid plan) | Continuous loop fetching 1200+ systems |
| **Memory** | 128 MB | SQLite metadata DB alone is 45 MB |
| **Execution model** | Request/response or short cron | Long-running daemon with 5s polling loop |
| **File system** | None | Reads/writes `data/stations/`, `data/snapshots/`, `ingest.db` |
| **Dependencies** | No native modules | `sql.js` loads a WASM SQLite binary (works, but tight on memory with 45 MB DB) |
| **Outbound requests** | 1000/invocation | A single pass may hit 1200+ GBFS endpoints |

The ingest script (`src/scripts/ingest.ts`) is a long-running Node.js process that:
- Maintains a persistent SQLite database for scheduling, change detection, and logging
- Runs continuously with a 5-second polling loop
- Fetches 20 systems in parallel per batch, with per-host rate limiting
- Writes time-bucketed JSON snapshots to the filesystem
- Uses `Buffer`, `fs`, and `process` APIs throughout

### Why Workers can't build tiles

The tile builder (`src/scripts/build-tiles.ts`) processes ~600K geographic points:
- Reads ~800 JSON files from disk
- Builds KDBush spatial indexes (CPU-intensive, memory-intensive)
- Writes ~97 MB of binary tile data

This exceeds Workers' CPU time and memory limits.

### Alternatives for running crawling on Cloudflare

If you want to keep everything in the Cloudflare ecosystem:

**Cloudflare Workers + Queues + Durable Objects (partial fit)**
- Use a Cron Trigger to kick off a crawl schedule
- Fan out individual system fetches to a Queue (each system = one message)
- Each Queue consumer fetches a single GBFS system (stays within per-invocation limits)
- Store results in KV or R2 instead of the filesystem
- Problem: still no SQLite for scheduling metadata, and tile-building still won't fit

**Cloudflare Workers + R2 for snapshots**
- Replace filesystem snapshot writes with R2 object puts
- Feasible for the fetch-and-store part, but the scheduling/orchestration layer needs rethinking

**Best practical approach: external compute for ingest, Workers for serving**
- Run `pnpm ingest` on a VPS, cron job, or CI/CD pipeline (GitHub Actions, etc.)
- Run `pnpm build-tiles` and upload results to KV
- The Worker handles only the serving layer (queries, HTML pages, availability refreshes)
- This is what the current architecture is designed for

### What the Worker already handles well

The Worker is well-suited for the serving layer:
- `/nearest` and `/nearby` — spatial queries via KV-cached tiles (2 KV reads, sub-millisecond CPU)
- `/systems` and `/systems/refresh` — catalog caching
- `/station/:id` and `/availability/:id` — on-demand GBFS fetches with 24h KV cache
- Cron trigger — lightweight daily catalog refresh
