/**
 * Geo-tile building and serialization.
 *
 * Extracts geographic points from GBFS station data, assigns them to
 * geohash-based tiles with adaptive splitting, and serializes/deserializes
 * binary tile blobs containing a kdbush spatial index + JSON metadata.
 *
 * Binary tile format:
 *   [HEADER: 12 bytes]
 *     magic:           0x4742 ("GB")   [Uint16, offset 0]
 *     version:         1               [Uint16, offset 2]
 *     point_count:     N               [Uint32, offset 4]
 *     metadata_offset: M               [Uint32, offset 8]
 *   [KDBUSH DATA: variable, starts at offset 12]
 *     Raw kdbush ArrayBuffer
 *   [METADATA: variable, starts at offset M]
 *     JSON-encoded array of StationMeta objects (UTF-8)
 */

import KDBush from "kdbush";
import { encodeGeohash } from "./geohash.js";
import type {
  SystemStationData,
  StationPoint,
  StationMeta,
  TileManifest,
  CityManifestEntry,
} from "../types/gbfs.js";
import type { DetectedCityZone } from "./city-zones.js";

/**
 * Coerce a station name to a string.
 * Handles multiple GBFS formats:
 *  - v2.x: plain string "Central Park"
 *  - v3.0 style A: { en: "...", fr: "..." } object with language keys
 *  - v3.0 style B: [{ text: "...", language: "en" }, ...] array
 */
function coerceName(name: unknown): string {
  if (typeof name === "string") return name;
  // v3.0 array format: [{ text: "CLARENDON ROW", language: "en" }]
  if (Array.isArray(name)) {
    // Prefer English, fall back to first entry
    const en = name.find(
      (n: unknown) =>
        n && typeof n === "object" && (n as Record<string, unknown>).language === "en",
    ) as Record<string, unknown> | undefined;
    const first = name[0] as Record<string, unknown> | undefined;
    const entry = en ?? first;
    if (entry && typeof entry.text === "string") return entry.text;
    if (entry && typeof entry.name === "string") return entry.name;
  }
  // v3.0 object format: { en: "...", fr: "..." }
  if (name && typeof name === "object" && !Array.isArray(name)) {
    const obj = name as Record<string, unknown>;
    for (const key of ["en", "fr", "de", "es", "it", "nl", "ja", "zh"]) {
      if (typeof obj[key] === "string") return obj[key];
    }
    for (const val of Object.values(obj)) {
      if (typeof val === "string") return val;
    }
  }
  return String(name ?? "");
}

const TILE_MAGIC = 0x4742; // "GB"
const TILE_VERSION = 1;
const HEADER_SIZE = 12;

/**
 * Extract all indexable geographic points from a SystemStationData object.
 * Includes both docked stations and free-floating vehicles.
 *
 * @param data Station data for one GBFS system
 * @returns Array of StationPoint objects
 */
export function extractPoints(data: SystemStationData): StationPoint[] {
  const points: StationPoint[] = [];
  const systemId = data.system.system_id;

  // Extract stations (defensive: check array, coerce lat/lon to number)
  const stations = data.station_information?.data?.stations;
  if (Array.isArray(stations)) {
    for (const station of stations) {
      const lat = Number(station.lat);
      const lon = Number(station.lon);
      if (!isFinite(lat) || !isFinite(lon)) continue;
      points.push({
        lat,
        lon,
        id: station.station_id,
        system_id: systemId,
        name: coerceName(station.name),
        type: "station",
        capacity: station.capacity,
      });
    }
  }

  // Extract free-floating vehicles (defensive: some feeds have non-iterable bikes)
  const bikes = data.free_bike_status?.data?.bikes;
  if (Array.isArray(bikes)) {
    for (const bike of bikes) {
      const lat = Number(bike.lat);
      const lon = Number(bike.lon);
      if (!isFinite(lat) || !isFinite(lon)) continue;
      points.push({
        lat,
        lon,
        id: bike.bike_id,
        system_id: systemId,
        name: bike.bike_id, // vehicles often don't have human names
        type: "vehicle",
      });
    }
  }

  return points;
}

/**
 * Assign points to geohash-based tile keys.
 *
 * Uses adaptive precision:
 * - Default: geohash-4 (~40km cells)
 * - If a geohash-4 cell exceeds splitThreshold, split into geohash-5 (~5km cells)
 *
 * @param points Array of StationPoint objects
 * @param splitThreshold Max points before splitting to geohash-5 (default 2000)
 * @returns Map of tile key → array of points in that tile
 */
export function assignPointsToTiles(
  points: StationPoint[],
  splitThreshold = 2000,
): Map<string, StationPoint[]> {
  // Phase 1: Assign all points to geohash-4 buckets
  const gh4Buckets = new Map<string, StationPoint[]>();
  for (const point of points) {
    const key = encodeGeohash(point.lat, point.lon, 4);
    let bucket = gh4Buckets.get(key);
    if (!bucket) {
      bucket = [];
      gh4Buckets.set(key, bucket);
    }
    bucket.push(point);
  }

  // Phase 2: Split oversized buckets to geohash-5
  const result = new Map<string, StationPoint[]>();
  for (const [key, bucket] of gh4Buckets) {
    if (bucket.length <= splitThreshold) {
      result.set(key, bucket);
    } else {
      // Split into geohash-5 sub-buckets
      for (const point of bucket) {
        const subKey = encodeGeohash(point.lat, point.lon, 5);
        let subBucket = result.get(subKey);
        if (!subBucket) {
          subBucket = [];
          result.set(subKey, subBucket);
        }
        subBucket.push(point);
      }
    }
  }

  return result;
}

/**
 * Build a binary tile blob from an array of points.
 *
 * The tile contains:
 * 1. A 12-byte header
 * 2. A kdbush spatial index (raw ArrayBuffer)
 * 3. JSON-encoded metadata array
 *
 * Points are indexed by (lon, lat) — kdbush uses (x, y) = (lon, lat),
 * which matches geokdbush.around(index, lon, lat, k).
 *
 * @param points Array of StationPoint objects for this tile
 * @returns ArrayBuffer containing the binary tile
 */
export function buildTile(points: StationPoint[]): ArrayBuffer {
  // Build kdbush index
  const index = new KDBush(points.length);
  for (const point of points) {
    index.add(point.lon, point.lat); // x=lon, y=lat for geokdbush
  }
  index.finish();

  // Build metadata array (same order as kdbush point indices)
  const metadata: StationMeta[] = points.map((p) => {
    const meta: StationMeta = {
      id: p.id,
      sys: p.system_id,
      name: p.name,
      type: p.type,
    };
    if (p.capacity !== undefined) {
      meta.cap = p.capacity;
    }
    return meta;
  });

  const metadataJson = JSON.stringify(metadata);
  const metadataBytes = new TextEncoder().encode(metadataJson);

  // kdbush stores its data in index.data (ArrayBuffer)
  const kdbushData = index.data;
  const metadataOffset = HEADER_SIZE + kdbushData.byteLength;
  const totalSize = metadataOffset + metadataBytes.byteLength;

  // Assemble the tile buffer
  const buffer = new ArrayBuffer(totalSize);
  const view = new DataView(buffer);

  // Header
  view.setUint16(0, TILE_MAGIC);
  view.setUint16(2, TILE_VERSION);
  view.setUint32(4, points.length);
  view.setUint32(8, metadataOffset);

  // Copy kdbush data
  new Uint8Array(buffer, HEADER_SIZE, kdbushData.byteLength).set(
    new Uint8Array(kdbushData),
  );

  // Copy metadata
  new Uint8Array(buffer, metadataOffset, metadataBytes.byteLength).set(
    metadataBytes,
  );

  return buffer;
}

/**
 * Parse a binary tile blob back into a kdbush index and metadata array.
 *
 * @param buffer ArrayBuffer containing the binary tile
 * @returns The kdbush index and metadata array
 */
export function parseTile(buffer: ArrayBuffer): {
  index: KDBush;
  metadata: StationMeta[];
} {
  const view = new DataView(buffer);

  // Validate header
  const magic = view.getUint16(0);
  if (magic !== TILE_MAGIC) {
    throw new Error(
      `Invalid tile: expected magic 0x${TILE_MAGIC.toString(16)}, got 0x${magic.toString(16)}`,
    );
  }

  const version = view.getUint16(2);
  if (version !== TILE_VERSION) {
    throw new Error(
      `Unsupported tile version: expected ${TILE_VERSION}, got ${version}`,
    );
  }

  const metadataOffset = view.getUint32(8);

  // Extract kdbush data — needs its own ArrayBuffer for KDBush.from()
  const kdbushLength = metadataOffset - HEADER_SIZE;
  const kdbushBuffer = new ArrayBuffer(kdbushLength);
  new Uint8Array(kdbushBuffer).set(
    new Uint8Array(buffer, HEADER_SIZE, kdbushLength),
  );
  const index = KDBush.from(kdbushBuffer);

  // Extract metadata JSON
  const metadataBytes = new Uint8Array(
    buffer,
    metadataOffset,
    buffer.byteLength - metadataOffset,
  );
  const metadataJson = new TextDecoder().decode(metadataBytes);
  const metadata = JSON.parse(metadataJson) as StationMeta[];

  return { index, metadata };
}

/**
 * Build a tile manifest from a tile assignment map.
 *
 * v1 format (no city zones): geohash-5 sub-tiles get `split: true` markers.
 * v2 format (with city zones): cities section + `children` arrays for remaining splits.
 *
 * @param tileMap Map of tile key → array of points (geohash tiles only, not city tiles)
 * @param cityZones Optional array of detected city zones (triggers v2 format)
 * @returns TileManifest object
 */
export function buildManifest(
  tileMap: Map<string, StationPoint[]>,
  cityZones?: DetectedCityZone[],
): TileManifest {
  const isV2 = cityZones !== undefined;
  const tiles: Record<string, { count?: number; split?: true; children?: string[] }> = {};
  let totalPoints = 0;
  let totalTiles = 0;
  const splitParents = new Map<string, string[]>(); // parent → children

  for (const [key, points] of tileMap) {
    tiles[key] = { count: points.length };
    totalPoints += points.length;
    totalTiles++;

    // If this is a geohash-5 key, track the parent
    if (key.length === 5) {
      const parent = key.slice(0, 4);
      let children = splitParents.get(parent);
      if (!children) {
        children = [];
        splitParents.set(parent, children);
      }
      children.push(key);
    }
  }

  // Add split markers / children arrays for parent cells
  for (const [parent, children] of splitParents) {
    if (isV2) {
      tiles[parent] = { children };
    } else {
      tiles[parent] = { split: true };
    }
  }

  // Build cities section for v2
  let cities: Record<string, CityManifestEntry> | undefined;
  if (isV2 && cityZones && cityZones.length > 0) {
    cities = {};
    for (const zone of cityZones) {
      cities[zone.key] = {
        label: zone.label,
        bbox: zone.bbox,
        count: zone.count,
        gh4Cells: zone.gh4Cells,
      };
      totalPoints += zone.count;
      totalTiles++;
    }
  }

  const manifest: TileManifest = {
    version: isV2 ? 2 : 1,
    built_at: new Date().toISOString(),
    total_points: totalPoints,
    total_tiles: totalTiles,
    tiles,
  };

  if (cities) {
    manifest.cities = cities;
  }

  return manifest;
}
