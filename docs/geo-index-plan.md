# Geo-Index Plan v2: City Zones + Global Geohash

## Problem with v1

The v1 adaptive geohash (gh4 base, split to gh5 if >2000) is insufficient:
- 19 gh5 tiles still have >3,000 points (max: Milan 7,273, Paris 6,960)
- Paris spans two gh4 cells (`u09t` + `u09w`) — boundary queries load 9+ tiles
- `resolveTileKeys` has an O(n) manifest scan bug when neighbors are split
- Root cause: dense cities have multiple overlapping operators (Paris: Dott 14.7K + Pony 3.6K)

## Design: Hybrid City Zones + Geohash

**Core idea**: "First figure out if the request is for one of those areas."

1. **City zones** (~20-30 dense metros) get one big kdbush tile each
2. **Global geohash** (existing gh4/gh5) handles everything else
3. **Query routing**: check city bounding boxes first (trivial), fall back to geohash

### Why not replace geohash entirely?

65% of tiles have <100 points. Geohash works perfectly for sparse areas. The problem is only in ~20-30 dense cities. A full rewrite to quadtree/S2/H3 would change everything for no benefit in the sparse case.

---

## City Zone Detection

At **build time**, auto-detect city zones:
1. Any gh4 cell with >2,000 points becomes a city zone candidate
2. Adjacent oversized gh4 cells merge into one city (e.g., Paris = `u09t` + `u09w`)
3. Compute padded bounding box from actual point cloud (+0.01° ~1km margin)
4. Known city labels applied where possible; unlabeled zones get `city:auto:{gh4}`

At **query time**:
1. Iterate ~50 city bounding boxes (200 number comparisons — free)
2. If inside a city bbox → load 1 city tile, done (2 KV reads total)
3. If not → fall through to geohash logic (2-5 KV reads, same as today)

---

## Revised Manifest (v2)

```json
{
  "version": 2,
  "built_at": "2026-02-02T...",
  "total_points": 598237,
  "total_tiles": 2250,
  "cities": {
    "city:paris": {
      "label": "Paris",
      "bbox": { "minLat": 48.80, "maxLat": 48.92, "minLon": 2.22, "maxLon": 2.47 },
      "count": 31684,
      "gh4Cells": ["u09t", "u09w"]
    },
    "city:milan": {
      "label": "Milan",
      "bbox": { "minLat": 45.40, "maxLat": 45.55, "minLon": 9.05, "maxLon": 9.30 },
      "count": 17361,
      "gh4Cells": ["u0nd"]
    }
  },
  "tiles": {
    "dr5r": { "count": 1203 },
    "gc": { "count": 52 },
    "u14d": { "count": 4803, "children": ["u14d0", "u14d1", "u14d2"] }
  }
}
```

Key changes from v1:
- **`cities` section** with bounding boxes, point counts, and absorbed gh4 cells
- **`children` arrays** on remaining split tiles (fixes the O(n) scan bug)
- **No more `split: true` markers** — replaced by `children` or city absorption
- City-absorbed gh4 cells (and their gh5 children) removed from `tiles` entirely

---

## Query Flow

```
GET /nearest?lat=48.86&lon=2.35&k=5

Phase 1: City zone check
  for each city in manifest.cities:
    if lat/lon inside bbox → load tile "city:paris", query kdbush, return results
    if near bbox edge (< 2km) → also load adjacent geohash tile for safety

Phase 2: Geohash fallback (only if no city match)
  gh4 = encodeGeohash(lat, lon, 4)
  if manifest.tiles[gh4].children → drill to gh5 + gh5 neighbors
  else → use gh4 + gh4 neighbors
  for each neighbor with children → use children array directly (no scan)
  load tiles, query kdbush in each, merge + sort, return top k
```

### KV reads per query

| Scenario | Before | After |
|---|---|---|
| Paris (dense city) | 5-10 | 2 |
| Milan (dense city) | 3-5 | 2 |
| Rural France | 2-3 | 2-3 |
| City bbox edge | N/A | 2-3 |

---

## Tile Format

**Unchanged.** The binary format (12-byte header + kdbush ArrayBuffer + JSON metadata) works for any tile size. A city tile is just a bigger tile with the same format.

Largest city tile: Paris ~31K points ≈ 2.8 MB (well under 25 MB KV limit).
kdbush query on 31K points: ~3ms (well within 10ms CPU budget).

---

## File Changes

### New: `src/lib/city-zones.ts` (~120 lines)

- `CITY_ZONE_SEEDS` — static list of known city → gh4 cell mappings
- `detectCityZones(gh4Buckets, threshold)` — auto-detects zones from data, merges adjacent cells
- `computeCityBbox(points, padding)` — padded bbox from point cloud
- `findCityZone(lat, lon, manifest)` — query-time bbox containment check
- `distanceToBboxEdge(lat, lon, bbox)` — for boundary expansion decisions

### Modified: `src/types/gbfs.ts`

- Add `CityManifestEntry` interface (label, bbox, count, gh4Cells)
- Extend `TileManifest` with optional `cities` field and `children` on tile entries
- Backward compatible: v1 manifests still work (no `cities` field)

### Modified: `src/lib/geo-tile.ts`

- `assignPointsToTiles` — new `cityZones` parameter; city-zone points separated out first, remainder goes through existing gh4/gh5 logic
- `buildManifest` — produces v2 format with `cities` section and `children` arrays for remaining splits

### Modified: `src/lib/geo-query.ts`

- `queryNearest` — check city zones before geohash fallback
- `resolveTileKeys` — use `children` arrays instead of O(n) scan; skip city-absorbed gh4 cells
- New `resolveCityTile(lat, lon, manifest)` — returns city key or null

### Modified: `src/scripts/build-tiles.ts`

- Import city zone detection
- After gh4 bucketing: identify city zones, build city tiles, build remaining geohash tiles
- Produce v2 manifest
- Print city zone summary in output

### Modified: `worker/index.ts`

- Add `/nearest?lat=&lon=&k=` route
- Load manifest from KV, load tiles via KV, call `queryNearest`, return JSON

### New tests: `src/test/city-zones.test.ts`

- `detectCityZones` with synthetic data
- `computeCityBbox` padding
- `findCityZone` inside/outside/boundary
- `distanceToBboxEdge` accuracy

### Modified tests: `src/test/geo-query.test.ts`

- Query in a city zone returns city tile results
- Query outside cities falls back to geohash
- Query near city boundary triggers expansion
- v1 manifest (no cities) still works

### Modified tests: `src/test/geo-tile.test.ts`

- `assignPointsToTiles` with city zones separates points correctly
- `buildManifest` produces v2 format with cities section

---

## What Stays the Same

- `src/lib/geohash.ts` — unchanged, still used for global layer
- `buildTile` / `parseTile` — unchanged, format is tile-key-agnostic
- `kdbush` / `geokdbush` — unchanged
- `loadTile` abstraction — unchanged, works with any string key
- All existing ~103 tests — unchanged, should still pass
- 1,705 normal gh4 tiles — unchanged

---

## Implementation Sequence (3 commits)

### Commit 1: Tests + city-zones module

1. Add `CityManifestEntry` type, extend `TileManifest` in `gbfs.ts`
2. Create `src/lib/city-zones.ts`
3. Create `src/test/city-zones.test.ts`
4. Update `src/test/geo-query.test.ts` with city zone test cases
5. Update `src/test/geo-tile.test.ts` with v2 manifest test cases

### Commit 2: Implementation

1. Modify `assignPointsToTiles` in `geo-tile.ts` for city zone separation
2. Modify `buildManifest` in `geo-tile.ts` for v2 format
3. Add `resolveCityTile` to `geo-query.ts`
4. Update `queryNearest` and `resolveTileKeys` in `geo-query.ts`
5. Update `build-tiles.ts` with city zone pipeline
6. Run full build against real data, verify city zone detection

### Commit 3: Worker /nearest route

1. Add `/nearest` route to `worker/index.ts`
2. KV key convention: `tile:{key}` (e.g., `tile:u09t`, `tile:city:paris`)
3. Test with wrangler dev

---

## Verification

1. `pnpm test` — all existing + new tests pass
2. `npx tsc --noEmit` — types clean
3. Build tiles: `npx tsx src/scripts/build-tiles.ts` — should show ~20-30 city zones detected
4. Query Paris: `npx tsx src/scripts/query-nearest.ts 48.8566 2.3522` — should load `city:paris` tile (2 reads)
5. Query rural: `npx tsx src/scripts/query-nearest.ts 47.0 3.0` — should use geohash tiles
6. Query city edge: pick a point on Paris bbox boundary, verify boundary expansion works
7. Compare results: same top-5 results as v1 for all test queries
8. Tile count: ~2,200 geohash tiles + ~30 city tiles (down from 2,761 total)
9. Manifest size: ~60-70 KB (down from 111 KB)

---

## Expected Results

| Metric | v1 (current) | v2 (city zones) |
|---|---|---|
| Max tile points | 7,273 | ~31,684 (Paris city — fine for kdbush) |
| Oversized gh5 tiles (>3K) | 19 | 0 |
| KV reads for Paris | 5-10 | 2 |
| KV reads for rural | 2-3 | 2-3 |
| O(n) manifest scan | Yes | No (children arrays) |
| Manifest size | 111 KB | ~65 KB |
| Total tiles | 2,761 | ~2,230 |
