# Geo-Index Plan: Find Closest Bike Station

## Data Reality (from analysis of 1,204 scraped systems)

| Metric | Value |
|---|---|
| Total stations | 211,685 |
| Total free vehicles | 391,486 |
| **Total indexed geo points** | **598,212** |
| Distinct geohash-3 cells | 402 |
| Distinct geohash-4 cells | 1,763 |

### Density hotspots (geohash-4)

| Cell | Points | City |
|---|---|---|
| `u09t` | 19,527 | Paris (south) — Dott 12K, Lime 4K, Pony 2K, Vélib 859 |
| `u0qj` | 18,202 | Zurich region — sharedmobility.ch 10K, Velospot 3K |
| `u0nd` | 17,361 | Milan — Dott 15K, Bird 2K |
| `u3bu` | 14,270 | Copenhagen — Dott 8K, Donkey Republic 5K |
| `u09w` | 12,157 | Paris (north) — Dott 8K, Lime 2K |
| `u151` | 11,222 | Brussels — Dott 7K, Bolt 2K |

---

## Design Decisions

- **Include free vehicles**: Yes. All 598K points indexed (stations + dockless vehicles).
- **Tile format**: Binary. Pre-built kdbush `ArrayBuffer` + compact metadata sidecar per tile.
- **Index library**: `kdbush` (static KD-tree, 2x less memory than flatbush for points) + `geokdbush` (haversine-aware kNN queries).

---

## Tile Structure

### Adaptive geohash tiling

```
geohash-4 cell has ≤ 2,000 points  →  use as single tile
geohash-4 cell has > 2,000 points  →  split into geohash-5 sub-tiles
```

Estimated result:
- ~1,730 geohash-4 tiles (non-dense cells)
- ~200-400 geohash-5 tiles (from splitting ~30 dense cells like Paris, Milan, Zurich)
- **~2,000 total tiles**

### Per-tile binary format

Each tile is stored as a single KV/file blob:

```
┌─────────────────────────────────────────────────┐
│ HEADER (12 bytes)                               │
│   magic: 0x4742 ("GB")           [2 bytes]      │
│   version: 1                     [2 bytes]      │
│   point_count: N                 [4 bytes]      │
│   metadata_offset: M            [4 bytes]      │
├─────────────────────────────────────────────────┤
│ KDBUSH INDEX (variable)                         │
│   Raw kdbush ArrayBuffer from index.data        │
│   Size: kdbush internal (header + N×2×8 coords  │
│         + tree nodes + indices)                  │
│   ~16-20 bytes per point with Float64           │
├─────────────────────────────────────────────────┤
│ METADATA (variable, starts at metadata_offset)  │
│   JSON array of station metadata                │
│   [{ id, sys, name, cap? }, ...]                │
│   Same ordering as kdbush — result index i      │
│   maps to metadata[i]                           │
└─────────────────────────────────────────────────┘
```

At query time:
1. Read the blob (one KV read)
2. Parse header → extract kdbush slice → `KDBush.from(buffer)` (zero-copy)
3. Parse metadata JSON from `metadata_offset`
4. `geokdbush.around(index, lon, lat, k)` → array of indices
5. Map indices to metadata entries

### Size estimates

For a 2,000-point tile:
- kdbush: ~40KB
- metadata: ~140KB (JSON, ~70 bytes/point avg)
- **Total: ~180KB** — under 200KB budget

For p50 tile (26 points): ~2.5KB total — tiny.

### Manifest

```json
{
  "version": 1,
  "built_at": "2026-02-01T...",
  "total_points": 598212,
  "total_tiles": 2000,
  "tiles": {
    "u09t": { "split": true },
    "u09t0": { "count": 450 },
    "u09t1": { "count": 980 },
    "u0qj": { "split": true },
    "u14d":  { "count": 4803 },
    "gc":    { "count": 52 },
    ...
  }
}
```

- ~2,000 entries × ~40 bytes = **~80KB** (just keys + counts, no system lists needed)
- Split markers for geohash-4 cells that were split to geohash-5 (so query knows to drill down)
- Stored in single KV key, cached at CF edge

### Query Flow

```
GET /nearest?lat=48.86&lon=2.35&k=5

1. Load manifest from KV                                    [1 KV read, edge-cached]
2. Compute user's geohash-4: "u09t"
3. Manifest lookup: "u09t" has split=true
   → compute geohash-5: "u09tv"
   → load tile "u09tv"                                     [1 KV read]
4. Compute 8 neighbors of "u09tv" at geohash-5 precision
5. Check which neighbors exist in manifest, load them       [0-3 KV reads]
6. For each tile:
   a. KDBush.from(buffer) — zero-copy
   b. geokdbush.around(index, 2.35, 48.86, k) → indices
   c. Map indices to metadata
7. Merge results from all tiles, sort by haversine distance, take top k
8. Return JSON

Total KV reads: 2-5 (1 manifest + 1-4 tiles)
CPU budget: <5ms (kdbush.from is ~0, geokdbush.around is ~0.02ms, JSON.parse metadata ~1-2ms)
```

---

## Update Strategy

### Per-system incremental update

When a system is re-scraped (e.g., Dott Paris):

1. Extract all geo points from the new scrape
2. Compute which tile keys each point falls into
3. For each affected tile:
   a. Load existing tile blob from KV/file
   b. Deserialize → kdbush points + metadata
   c. Filter out all entries with `sys === "dott-paris"`
   d. Add new entries
   e. Rebuild kdbush + re-serialize
   f. Write new tile blob
4. Update manifest counts for affected tiles
5. Write updated manifest

**Cost**: Dott Paris touches ~6 tiles → 6 reads + 6 writes + 1 manifest write = **13 KV ops**. CF free tier allows 1,000 writes/day → can update ~70 systems/day.

### Full rebuild

Read all `data/stations/*.json` → assign all points → build all tiles. With ~2,000 tiles this is ~2,000 KV writes. Done rarely or batched across days for free tier.

---

## File Changes

| File | Action |
|---|---|
| `package.json` | Add `kdbush`, `geokdbush` deps |
| `src/types/gbfs.ts` | Add `StationPoint`, `TileManifest`, `NearestResult` types |
| `src/lib/geohash.ts` | **New** — encode/decode/neighbors |
| `src/lib/geo-tile.ts` | **New** — tile build/parse/serialize |
| `src/lib/geo-query.ts` | **New** — kNN query with tile routing |
| `src/scripts/build-tiles.ts` | **New** — CLI tile builder |
| `src/scripts/query-nearest.ts` | **New** — CLI nearest query |
| `src/test/geohash.test.ts` | **New** |
| `src/test/geo-tile.test.ts` | **New** |
| `src/test/geo-query.test.ts` | **New** |

---

## Verification

1. `pnpm test` — all existing (43) + new tests pass
2. `npx tsc --noEmit` — types clean for both src and worker
3. Build tiles: `npx tsx src/scripts/build-tiles.ts` — builds ~2,700 tiles from scraped data
4. Query Paris: `npx tsx src/scripts/query-nearest.ts 48.8566 2.3522` → returns nearby Dott/Vélib stations
5. Query Dublin: `npx tsx src/scripts/query-nearest.ts 53.3498 -6.2603` → returns Dublinbikes stations
6. Query Tokyo: `npx tsx src/scripts/query-nearest.ts 35.6762 139.6503` → returns docomo stations
7. Query mid-ocean: `npx tsx src/scripts/query-nearest.ts 0 0` → returns empty or very distant results
8. Query tile boundary: pick a point on a geohash-4 cell edge, verify neighbor tiles are checked
