/**
 * Geo-tile building and serialization.
 *
 * Extracts geographic points from GBFS station data and serializes/deserializes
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
 *     JSON-encoded TileMetadata object (UTF-8):
 *       { systems: string[], types: string[], points: StationMeta[] }
 */

import KDBush from "kdbush";
import type {
  SystemStationData,
  StationPoint,
  StationMeta,
  TileMetadata,
  BoxIndexMeta,
} from "../types/gbfs.js";
import type { BoxAssignment } from "./box-assign.js";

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

  // Build station_id → num_bikes_available lookup from station_status
  const bikesMap = new Map<string, number>();
  const statuses = data.station_status?.data?.stations;
  if (Array.isArray(statuses)) {
    for (const s of statuses) {
      if (typeof s.num_bikes_available === "number") {
        bikesMap.set(s.station_id, s.num_bikes_available);
      }
    }
  }

  // Extract stations (defensive: check array, coerce lat/lon to number)
  const stations = data.station_information?.data?.stations;
  if (Array.isArray(stations)) {
    for (const station of stations) {
      const lat = Number(station.lat);
      const lon = Number(station.lon);
      if (!isFinite(lat) || !isFinite(lon)) continue;
      const point: StationPoint = {
        lat,
        lon,
        id: station.station_id,
        system_id: systemId,
        name: coerceName(station.name),
        type: "station",
        capacity: station.capacity,
      };
      const bikes = bikesMap.get(station.station_id);
      if (bikes !== undefined) point.bikes = bikes;
      points.push(point);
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
 * Build a binary tile blob from an array of points.
 *
 * The tile contains:
 * 1. A 12-byte header
 * 2. A kdbush spatial index (raw ArrayBuffer)
 * 3. JSON-encoded TileMetadata (string tables + compact per-point entries)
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

  // Build string tables
  const systemSet = new Map<string, number>();
  const typeSet = new Map<string, number>();
  for (const p of points) {
    if (!systemSet.has(p.system_id)) systemSet.set(p.system_id, systemSet.size);
    if (!typeSet.has(p.type)) typeSet.set(p.type, typeSet.size);
  }
  const systems = Array.from(systemSet.keys());
  const types = Array.from(typeSet.keys()) as ("station" | "vehicle")[];

  // Build compact per-point metadata (same order as kdbush point indices)
  const metaPoints: StationMeta[] = points.map((p, idx) => {
    const meta: StationMeta = {
      i: idx,
      s: systemSet.get(p.system_id)!,
      t: typeSet.get(p.type)!,
      name: p.name,
    };
    if (p.capacity !== undefined) {
      meta.cap = p.capacity;
    }
    if (p.bikes !== undefined) {
      meta.bk = p.bikes;
    }
    return meta;
  });

  const tileMetadata: TileMetadata = { systems, types, points: metaPoints };
  const metadataJson = JSON.stringify(tileMetadata);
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
 * Parse a binary tile blob back into a kdbush index and tile metadata.
 *
 * @param buffer ArrayBuffer containing the binary tile
 * @returns The kdbush index and TileMetadata (string tables + per-point entries)
 */
export function parseTile(buffer: ArrayBuffer): {
  index: KDBush;
  metadata: TileMetadata;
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
  const metadata = JSON.parse(metadataJson) as TileMetadata;

  return { index, metadata };
}

/**
 * Build a box-index tile: a small KDBush of box center-points + BoxIndexMeta[].
 *
 * Uses the same binary format as data tiles (12-byte header + kdbush + JSON metadata),
 * but the indexed points are box centers and the metadata entries are BoxIndexMeta.
 *
 * @param boxes Array of BoxAssignment objects from assignPointsToBoxes()
 * @returns ArrayBuffer containing the box-index tile
 */
export function buildBoxIndex(boxes: BoxAssignment[]): ArrayBuffer {
  const index = new KDBush(boxes.length);
  for (const box of boxes) {
    index.add(box.center.lon, box.center.lat); // x=lon, y=lat
  }
  index.finish();

  const metadata: BoxIndexMeta[] = boxes.map((box) => ({
    box: box.boxId,
    bbox: box.bbox,
    n: box.points.length,
  }));

  const metadataJson = JSON.stringify(metadata);
  const metadataBytes = new TextEncoder().encode(metadataJson);

  const kdbushData = index.data;
  const metadataOffset = HEADER_SIZE + kdbushData.byteLength;
  const totalSize = metadataOffset + metadataBytes.byteLength;

  const buffer = new ArrayBuffer(totalSize);
  const view = new DataView(buffer);

  view.setUint16(0, TILE_MAGIC);
  view.setUint16(2, TILE_VERSION);
  view.setUint32(4, boxes.length);
  view.setUint32(8, metadataOffset);

  new Uint8Array(buffer, HEADER_SIZE, kdbushData.byteLength).set(
    new Uint8Array(kdbushData),
  );
  new Uint8Array(buffer, metadataOffset, metadataBytes.byteLength).set(
    metadataBytes,
  );

  return buffer;
}

/**
 * Parse a box-index tile back into a kdbush index and BoxIndexMeta array.
 *
 * The binary format is identical to data tiles — only the metadata type differs.
 *
 * @param buffer ArrayBuffer containing the box-index tile
 * @returns The kdbush index and BoxIndexMeta array
 */
export function parseBoxIndex(buffer: ArrayBuffer): {
  index: KDBush;
  metadata: BoxIndexMeta[];
} {
  const view = new DataView(buffer);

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

  const kdbushLength = metadataOffset - HEADER_SIZE;
  const kdbushBuffer = new ArrayBuffer(kdbushLength);
  new Uint8Array(kdbushBuffer).set(
    new Uint8Array(buffer, HEADER_SIZE, kdbushLength),
  );
  const index = KDBush.from(kdbushBuffer);

  const metadataBytes = new Uint8Array(
    buffer,
    metadataOffset,
    buffer.byteLength - metadataOffset,
  );
  const metadataJson = new TextDecoder().decode(metadataBytes);
  const metadata = JSON.parse(metadataJson) as BoxIndexMeta[];

  return { index, metadata };
}
