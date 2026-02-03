// ── Catalog types (parsed from systems.csv) ─────────────────────────

export interface GbfsSystem {
  country_code: string;
  name: string;
  location: string;
  system_id: string;
  url: string;
  auto_discovery_url: string;
  supported_versions: string[];
  auth_info_url: string | null;
  auth_type: string | null;
  auth_param_name: string | null;
}

export interface SystemsCatalog {
  fetched_at: string; // ISO-8601
  source_url: string;
  systems: GbfsSystem[];
}

// ── Auto-discovery (gbfs.json) ──────────────────────────────────────

export interface GbfsFeed {
  name: string;
  url: string;
}

export interface GbfsDiscovery {
  last_updated: number;
  ttl: number;
  version: string;
  data: Record<string, { feeds: GbfsFeed[] }>;
}

// ── station_information.json ────────────────────────────────────────

export interface StationInfo {
  station_id: string;
  name: string;
  lat: number;
  lon: number;
  capacity?: number;
  region_id?: string;
  is_virtual_station?: boolean;
  vehicle_capacity?: Record<string, number>;
  [key: string]: unknown; // allow extra fields
}

export interface StationInformationResponse {
  last_updated: number;
  ttl: number;
  version?: string;
  data: { stations: StationInfo[] };
}

// ── station_status.json ─────────────────────────────────────────────

export interface VehicleTypeAvailable {
  vehicle_type_id: string;
  count: number;
}

export interface StationStatus {
  station_id: string;
  num_bikes_available: number;
  num_docks_available?: number;
  is_installed?: boolean;
  is_renting?: boolean;
  is_returning?: boolean;
  last_reported?: number;
  vehicle_types_available?: VehicleTypeAvailable[];
  [key: string]: unknown;
}

export interface StationStatusResponse {
  last_updated: number;
  ttl: number;
  version?: string;
  data: { stations: StationStatus[] };
}

// ── free_bike_status.json / vehicle_status.json ─────────────────────

export interface FreeBike {
  bike_id: string;
  lat: number;
  lon: number;
  is_reserved: boolean;
  is_disabled: boolean;
  vehicle_type_id?: string;
  current_range_meters?: number;
  current_fuel_percent?: number;
  last_reported?: number;
  [key: string]: unknown;
}

export interface FreeBikeStatusResponse {
  last_updated: number;
  ttl: number;
  version?: string;
  data: { bikes: FreeBike[] };
}

// ── Combined output for a single system ─────────────────────────────

export interface SystemStationData {
  system: GbfsSystem;
  fetched_at: string;
  discovery: GbfsDiscovery | null;
  station_information: StationInformationResponse | null;
  station_status: StationStatusResponse | null;
  free_bike_status: FreeBikeStatusResponse | null;
  errors: string[];
}

// ── Availability-only output ────────────────────────────────────────

export interface SystemAvailabilityData {
  system: GbfsSystem;
  fetched_at: string;
  station_status: StationStatusResponse | null;
  free_bike_status: FreeBikeStatusResponse | null;
  errors: string[];
}

// ── Geo-index types ─────────────────────────────────────────────────

/** A single indexable geographic point extracted from station/vehicle data. */
export interface StationPoint {
  lat: number;
  lon: number;
  id: string; // station_id or bike_id
  system_id: string;
  name: string;
  type: "station" | "vehicle";
  capacity?: number;
  bikes?: number;
}

/**
 * Compact per-point metadata stored in each tile.
 *
 * Uses numeric indices into string tables (systems[], types[]) to avoid
 * repeating long system_id and type strings for every point.
 *
 *   i:    sequential integer ID (index within the tile, acts as point identity)
 *   s:    index into the tile's systems[] table
 *   t:    index into the tile's types[] table (0 = "station", 1 = "vehicle")
 *   name: human-readable station/vehicle name
 *   cap?: station capacity / total docks (omitted for vehicles)
 *   bk?:  bikes available at this station (omitted for vehicles / when unknown)
 */
export interface StationMeta {
  i: number;
  s: number;
  t: number;
  name: string;
  cap?: number;
  bk?: number;
}

/**
 * Top-level metadata object stored as JSON in each data tile.
 *
 * Contains string tables that compact per-point entries reference by index.
 */
export interface TileMetadata {
  /** String table: system_id values referenced by StationMeta.s */
  systems: string[];
  /** String table: point type values referenced by StationMeta.t */
  types: ("station" | "vehicle")[];
  /** Per-point metadata (same order as kdbush point indices) */
  points: StationMeta[];
}

/** Bounding box for a geographic region. */
export interface BBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

/** Metadata for a single box in the box-index tile. */
export interface BoxIndexMeta {
  /** Box tile key, e.g. "box-001" */
  box: string;
  /** Bounding box for containment checks */
  bbox: BBox;
  /** Point count in this box */
  n: number;
}

/** A single result from a nearest-neighbor query. */
export interface NearestResult {
  lat: number;
  lon: number;
  /** Sequential point index within the tile (not the original GBFS station_id). */
  id: number;
  system_id: string;
  name: string;
  type: "station" | "vehicle";
  capacity?: number;
  bikes?: number;
  distance_km: number;
  tile_key: string;
}
