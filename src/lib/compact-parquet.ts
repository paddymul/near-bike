/**
 * Compacts raw JSON snapshots into parquet files.
 *
 * Reads snapshots for a given date, extracts availability and station data,
 * and writes compressed parquet files using hyparquet-writer.
 *
 * Two output files:
 * - availability/YYYY-MM-DD.parquet: all availability snapshots for the day
 * - stations.parquet: all station metadata (rebuilt on station_info changes)
 */

import { readdirSync, readFileSync, existsSync, unlinkSync, rmdirSync } from "node:fs";
import { resolve, basename } from "node:path";
import type {
  StationStatusResponse,
  FreeBikeStatusResponse,
  StationInformationResponse,
} from "../types/gbfs.js";

// ── Types ────────────────────────────────────────────────────────────

export interface AvailabilityRow {
  station_id: string;
  system_id: string;
  fetched_at: string;
  bikes_available: number;
  docks_available: number;
  is_renting: boolean;
  is_returning: boolean;
}

export interface StationRow {
  station_id: string;
  system_id: string;
  name: string;
  lat: number;
  lon: number;
  capacity: number;
}

export interface VehicleRow {
  vehicle_id: string;
  system_id: string;
  fetched_at: string;
  lat: number;
  lon: number;
  is_reserved: boolean;
  is_disabled: boolean;
}

export interface CompactionResult {
  date: string;
  availability_rows: number;
  station_rows: number;
  vehicle_rows: number;
  snapshots_processed: number;
  parquet_bytes: number;
  files_cleaned: number;
}

// ── Snapshot reading ─────────────────────────────────────────────────

/**
 * Read all snapshot files for a given date.
 * Returns parsed data grouped by feed type.
 */
export function readDateSnapshots(
  snapshotsDir: string,
  date: string,
): {
  statuses: Array<{ system_id: string; fetched_at: string; data: StationStatusResponse }>;
  vehicles: Array<{ system_id: string; fetched_at: string; data: FreeBikeStatusResponse }>;
  stationInfos: Array<{ system_id: string; data: StationInformationResponse }>;
} {
  const dateDir = resolve(snapshotsDir, date);
  const statuses: Array<{ system_id: string; fetched_at: string; data: StationStatusResponse }> = [];
  const vehicles: Array<{ system_id: string; fetched_at: string; data: FreeBikeStatusResponse }> = [];
  const stationInfos: Array<{ system_id: string; data: StationInformationResponse }> = [];

  if (!existsSync(dateDir)) return { statuses, vehicles, stationInfos };

  // Iterate over time buckets (HH-MM directories)
  const timeBuckets = readdirSync(dateDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  for (const bucket of timeBuckets) {
    const bucketDir = resolve(dateDir, bucket);
    const fetchedAt = `${date}T${bucket.replace("-", ":")}:00Z`;

    const files = readdirSync(bucketDir).filter((f) => f.endsWith(".json"));

    for (const file of files) {
      const filePath = resolve(bucketDir, file);
      const name = basename(file, ".json");

      // Parse filename: <system_id>.<feed_type>
      const lastDot = name.lastIndexOf(".");
      if (lastDot === -1) continue;

      const systemId = name.slice(0, lastDot);
      const feedType = name.slice(lastDot + 1);

      try {
        const content = readFileSync(filePath, "utf-8");
        const data = JSON.parse(content);

        switch (feedType) {
          case "status":
            statuses.push({ system_id: systemId, fetched_at: fetchedAt, data });
            break;
          case "vehicles":
            vehicles.push({ system_id: systemId, fetched_at: fetchedAt, data });
            break;
          case "station_info":
            stationInfos.push({ system_id: systemId, data });
            break;
        }
      } catch {
        // Skip unparseable files
      }
    }
  }

  return { statuses, vehicles, stationInfos };
}

// ── Row extraction ───────────────────────────────────────────────────

/**
 * Extract availability rows from station status snapshots.
 */
export function extractAvailabilityRows(
  statuses: Array<{ system_id: string; fetched_at: string; data: StationStatusResponse }>,
): AvailabilityRow[] {
  const rows: AvailabilityRow[] = [];

  for (const snapshot of statuses) {
    const stations = snapshot.data?.data?.stations;
    if (!Array.isArray(stations)) continue;

    for (const s of stations) {
      rows.push({
        station_id: String(s.station_id),
        system_id: snapshot.system_id,
        fetched_at: snapshot.fetched_at,
        bikes_available: s.num_bikes_available ?? 0,
        docks_available: s.num_docks_available ?? 0,
        is_renting: s.is_renting !== false,
        is_returning: s.is_returning !== false,
      });
    }
  }

  return rows;
}

/**
 * Extract station metadata rows from station info snapshots.
 */
export function extractStationRows(
  stationInfos: Array<{ system_id: string; data: StationInformationResponse }>,
): StationRow[] {
  const rows: StationRow[] = [];
  const seen = new Set<string>();

  for (const snapshot of stationInfos) {
    const stations = snapshot.data?.data?.stations;
    if (!Array.isArray(stations)) continue;

    for (const s of stations) {
      const key = `${snapshot.system_id}:${s.station_id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      rows.push({
        station_id: String(s.station_id),
        system_id: snapshot.system_id,
        name: String(s.name ?? ""),
        lat: Number(s.lat) || 0,
        lon: Number(s.lon) || 0,
        capacity: s.capacity ?? 0,
      });
    }
  }

  return rows;
}

/**
 * Extract vehicle rows from free_bike_status snapshots.
 */
export function extractVehicleRows(
  vehicles: Array<{ system_id: string; fetched_at: string; data: FreeBikeStatusResponse }>,
): VehicleRow[] {
  const rows: VehicleRow[] = [];

  for (const snapshot of vehicles) {
    const bikes = snapshot.data?.data?.bikes;
    if (!Array.isArray(bikes)) continue;

    for (const b of bikes) {
      rows.push({
        vehicle_id: String(b.bike_id),
        system_id: snapshot.system_id,
        fetched_at: snapshot.fetched_at,
        lat: Number(b.lat) || 0,
        lon: Number(b.lon) || 0,
        is_reserved: b.is_reserved === true,
        is_disabled: b.is_disabled === true,
      });
    }
  }

  return rows;
}

// ── Parquet writing ──────────────────────────────────────────────────

/**
 * Write availability rows to a parquet buffer.
 */
export async function availabilityToParquet(rows: AvailabilityRow[]): Promise<ArrayBuffer> {
  const { parquetWriteBuffer } = await import("hyparquet-writer");

  return parquetWriteBuffer({
    columnData: [
      { name: "station_id", data: rows.map((r) => r.station_id), type: "STRING" },
      { name: "system_id", data: rows.map((r) => r.system_id), type: "STRING" },
      { name: "fetched_at", data: rows.map((r) => r.fetched_at), type: "STRING" },
      {
        name: "bikes_available",
        data: rows.map((r) => r.bikes_available),
        type: "INT32",
      },
      {
        name: "docks_available",
        data: rows.map((r) => r.docks_available),
        type: "INT32",
      },
      { name: "is_renting", data: rows.map((r) => r.is_renting), type: "BOOLEAN" },
      {
        name: "is_returning",
        data: rows.map((r) => r.is_returning),
        type: "BOOLEAN",
      },
    ],
    codec: "UNCOMPRESSED", // Keep it simple — snappy needs WASM
  });
}

/**
 * Write station rows to a parquet buffer.
 */
export async function stationsToParquet(rows: StationRow[]): Promise<ArrayBuffer> {
  const { parquetWriteBuffer } = await import("hyparquet-writer");

  return parquetWriteBuffer({
    columnData: [
      { name: "station_id", data: rows.map((r) => r.station_id), type: "STRING" },
      { name: "system_id", data: rows.map((r) => r.system_id), type: "STRING" },
      { name: "name", data: rows.map((r) => r.name), type: "STRING" },
      { name: "lat", data: rows.map((r) => r.lat), type: "DOUBLE" },
      { name: "lon", data: rows.map((r) => r.lon), type: "DOUBLE" },
      { name: "capacity", data: rows.map((r) => r.capacity), type: "INT32" },
    ],
    codec: "UNCOMPRESSED",
  });
}

// ── Cleanup ──────────────────────────────────────────────────────────

/**
 * Delete all snapshot files for a given date after compaction.
 * Returns the number of files removed.
 */
export function cleanSnapshots(snapshotsDir: string, date: string): number {
  const dateDir = resolve(snapshotsDir, date);
  if (!existsSync(dateDir)) return 0;

  let cleaned = 0;
  const timeBuckets = readdirSync(dateDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  for (const bucket of timeBuckets) {
    const bucketDir = resolve(dateDir, bucket);
    const files = readdirSync(bucketDir);

    for (const file of files) {
      unlinkSync(resolve(bucketDir, file));
      cleaned++;
    }

    // Remove empty bucket directory
    try {
      rmdirSync(bucketDir);
    } catch {
      // non-empty or already gone
    }
  }

  // Remove empty date directory
  try {
    rmdirSync(dateDir);
  } catch {
    // non-empty or already gone
  }

  return cleaned;
}
