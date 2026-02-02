import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import {
  readDateSnapshots,
  extractAvailabilityRows,
  extractStationRows,
  extractVehicleRows,
  availabilityToParquet,
  stationsToParquet,
  cleanSnapshots,
} from "../lib/compact-parquet.js";

const TMP_DIR = resolve(import.meta.dirname ?? __dirname, "../../.test-tmp-compact");

// ── Fixtures ────────────────────────────────────────────────────────

function writeSnapshotFile(date: string, bucket: string, filename: string, data: unknown) {
  const dir = resolve(TMP_DIR, "snapshots", date, bucket);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, filename), JSON.stringify(data));
}

const STATUS_FIXTURE = {
  last_updated: 1706875200,
  ttl: 300,
  data: {
    stations: [
      {
        station_id: "station-1",
        num_bikes_available: 5,
        num_docks_available: 10,
        is_renting: true,
        is_returning: true,
      },
      {
        station_id: "station-2",
        num_bikes_available: 0,
        num_docks_available: 15,
        is_renting: false,
        is_returning: true,
      },
    ],
  },
};

const STATION_INFO_FIXTURE = {
  last_updated: 1706875200,
  ttl: 86400,
  data: {
    stations: [
      { station_id: "station-1", name: "Main St & 1st Ave", lat: 40.7128, lon: -74.006, capacity: 15 },
      { station_id: "station-2", name: "Park Ave & 5th St", lat: 40.714, lon: -74.008, capacity: 20 },
    ],
  },
};

const VEHICLES_FIXTURE = {
  last_updated: 1706875200,
  ttl: 60,
  data: {
    bikes: [
      { bike_id: "v-001", lat: 48.856, lon: 2.352, is_reserved: false, is_disabled: false },
      { bike_id: "v-002", lat: 48.858, lon: 2.355, is_reserved: true, is_disabled: false },
    ],
  },
};

// ── Setup / teardown ────────────────────────────────────────────────

beforeEach(() => {
  mkdirSync(TMP_DIR, { recursive: true });
});

afterEach(() => {
  if (existsSync(TMP_DIR)) {
    rmSync(TMP_DIR, { recursive: true, force: true });
  }
});

// ── readDateSnapshots ───────────────────────────────────────────────

describe("readDateSnapshots", () => {
  it("reads status, vehicles, and station_info files", () => {
    writeSnapshotFile("2026-02-02", "14-30", "paris.status.json", STATUS_FIXTURE);
    writeSnapshotFile("2026-02-02", "14-30", "paris.vehicles.json", VEHICLES_FIXTURE);
    writeSnapshotFile("2026-02-02", "14-30", "paris.station_info.json", STATION_INFO_FIXTURE);

    const snapshotsDir = resolve(TMP_DIR, "snapshots");
    const result = readDateSnapshots(snapshotsDir, "2026-02-02");

    expect(result.statuses).toHaveLength(1);
    expect(result.vehicles).toHaveLength(1);
    expect(result.stationInfos).toHaveLength(1);
    expect(result.statuses[0]!.system_id).toBe("paris");
    expect(result.statuses[0]!.fetched_at).toBe("2026-02-02T14:30:00Z");
  });

  it("reads from multiple time buckets in order", () => {
    writeSnapshotFile("2026-02-02", "14-30", "paris.status.json", STATUS_FIXTURE);
    writeSnapshotFile("2026-02-02", "14-35", "paris.status.json", STATUS_FIXTURE);
    writeSnapshotFile("2026-02-02", "14-40", "paris.status.json", STATUS_FIXTURE);

    const snapshotsDir = resolve(TMP_DIR, "snapshots");
    const result = readDateSnapshots(snapshotsDir, "2026-02-02");

    expect(result.statuses).toHaveLength(3);
    expect(result.statuses[0]!.fetched_at).toBe("2026-02-02T14:30:00Z");
    expect(result.statuses[1]!.fetched_at).toBe("2026-02-02T14:35:00Z");
    expect(result.statuses[2]!.fetched_at).toBe("2026-02-02T14:40:00Z");
  });

  it("reads from multiple systems", () => {
    writeSnapshotFile("2026-02-02", "14-30", "paris.status.json", STATUS_FIXTURE);
    writeSnapshotFile("2026-02-02", "14-30", "london.status.json", STATUS_FIXTURE);

    const snapshotsDir = resolve(TMP_DIR, "snapshots");
    const result = readDateSnapshots(snapshotsDir, "2026-02-02");

    expect(result.statuses).toHaveLength(2);
    const sysIds = result.statuses.map((s) => s.system_id).sort();
    expect(sysIds).toEqual(["london", "paris"]);
  });

  it("returns empty arrays for non-existent date", () => {
    const snapshotsDir = resolve(TMP_DIR, "snapshots");
    const result = readDateSnapshots(snapshotsDir, "2026-01-01");

    expect(result.statuses).toHaveLength(0);
    expect(result.vehicles).toHaveLength(0);
    expect(result.stationInfos).toHaveLength(0);
  });
});

// ── extractAvailabilityRows ─────────────────────────────────────────

describe("extractAvailabilityRows", () => {
  it("extracts rows from status data", () => {
    const rows = extractAvailabilityRows([
      { system_id: "paris", fetched_at: "2026-02-02T14:30:00Z", data: STATUS_FIXTURE },
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      station_id: "station-1",
      system_id: "paris",
      fetched_at: "2026-02-02T14:30:00Z",
      bikes_available: 5,
      docks_available: 10,
      is_renting: true,
      is_returning: true,
    });
    expect(rows[1]!.bikes_available).toBe(0);
    expect(rows[1]!.is_renting).toBe(false);
  });
});

// ── extractStationRows ──────────────────────────────────────────────

describe("extractStationRows", () => {
  it("extracts station metadata rows", () => {
    const rows = extractStationRows([
      { system_id: "paris", data: STATION_INFO_FIXTURE },
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      station_id: "station-1",
      system_id: "paris",
      name: "Main St & 1st Ave",
      lat: 40.7128,
      lon: -74.006,
      capacity: 15,
    });
  });

  it("deduplicates by system_id + station_id", () => {
    const rows = extractStationRows([
      { system_id: "paris", data: STATION_INFO_FIXTURE },
      { system_id: "paris", data: STATION_INFO_FIXTURE },
    ]);

    expect(rows).toHaveLength(2); // not 4
  });
});

// ── extractVehicleRows ──────────────────────────────────────────────

describe("extractVehicleRows", () => {
  it("extracts vehicle rows", () => {
    const rows = extractVehicleRows([
      { system_id: "dott-paris", fetched_at: "2026-02-02T14:30:00Z", data: VEHICLES_FIXTURE },
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      vehicle_id: "v-001",
      system_id: "dott-paris",
      fetched_at: "2026-02-02T14:30:00Z",
      lat: 48.856,
      lon: 2.352,
      is_reserved: false,
      is_disabled: false,
    });
  });
});

// ── Parquet round-trip ──────────────────────────────────────────────

describe("parquet writing", () => {
  it("writes availability to parquet buffer", async () => {
    const rows = extractAvailabilityRows([
      { system_id: "paris", fetched_at: "2026-02-02T14:30:00Z", data: STATUS_FIXTURE },
    ]);

    const buffer = await availabilityToParquet(rows);
    expect(buffer).toBeInstanceOf(ArrayBuffer);
    expect(buffer.byteLength).toBeGreaterThan(0);

    // Verify it's a valid parquet file (starts with PAR1 magic)
    const view = new Uint8Array(buffer);
    expect(view[0]).toBe(0x50); // P
    expect(view[1]).toBe(0x41); // A
    expect(view[2]).toBe(0x52); // R
    expect(view[3]).toBe(0x31); // 1
  });

  it("writes stations to parquet buffer", async () => {
    const rows = extractStationRows([
      { system_id: "paris", data: STATION_INFO_FIXTURE },
    ]);

    const buffer = await stationsToParquet(rows);
    expect(buffer).toBeInstanceOf(ArrayBuffer);
    expect(buffer.byteLength).toBeGreaterThan(0);

    // Verify it's a valid parquet file
    const view = new Uint8Array(buffer);
    expect(view[0]).toBe(0x50); // P
    expect(view[1]).toBe(0x41); // A
    expect(view[2]).toBe(0x52); // R
    expect(view[3]).toBe(0x31); // 1
  });

  it("round-trips availability through parquet read", async () => {
    const rows = extractAvailabilityRows([
      { system_id: "paris", fetched_at: "2026-02-02T14:30:00Z", data: STATUS_FIXTURE },
    ]);

    const buffer = await availabilityToParquet(rows);

    // Read it back with hyparquet
    const { parquetRead } = await import("hyparquet");

    let readRows: Record<string, unknown>[] = [];
    await parquetRead({
      file: { byteLength: buffer.byteLength, slice: (s: number, e: number) => buffer.slice(s, e) },
      rowFormat: "object",
      onComplete: (data: Record<string, unknown>[]) => {
        readRows = data;
      },
    });

    expect(readRows).toHaveLength(2);
    expect(readRows[0]!.station_id).toBe("station-1");
    expect(readRows[0]!.system_id).toBe("paris");
    expect(readRows[0]!.bikes_available).toBe(5);
    expect(readRows[0]!.docks_available).toBe(10);
    expect(readRows[0]!.is_renting).toBe(true);
  });

  it("round-trips stations through parquet read", async () => {
    const rows = extractStationRows([
      { system_id: "paris", data: STATION_INFO_FIXTURE },
    ]);

    const buffer = await stationsToParquet(rows);

    const { parquetRead } = await import("hyparquet");

    let readRows: Record<string, unknown>[] = [];
    await parquetRead({
      file: { byteLength: buffer.byteLength, slice: (s: number, e: number) => buffer.slice(s, e) },
      rowFormat: "object",
      onComplete: (data: Record<string, unknown>[]) => {
        readRows = data;
      },
    });

    expect(readRows).toHaveLength(2);
    expect(readRows[0]!.station_id).toBe("station-1");
    expect(readRows[0]!.name).toBe("Main St & 1st Ave");
    expect(readRows[0]!.lat).toBeCloseTo(40.7128, 4);
    expect(readRows[0]!.lon).toBeCloseTo(-74.006, 3);
    expect(readRows[0]!.capacity).toBe(15);
  });
});

// ── cleanSnapshots ──────────────────────────────────────────────────

describe("cleanSnapshots", () => {
  it("removes all snapshot files for a date", () => {
    writeSnapshotFile("2026-02-02", "14-30", "paris.status.json", STATUS_FIXTURE);
    writeSnapshotFile("2026-02-02", "14-35", "paris.status.json", STATUS_FIXTURE);

    const snapshotsDir = resolve(TMP_DIR, "snapshots");
    const cleaned = cleanSnapshots(snapshotsDir, "2026-02-02");

    expect(cleaned).toBe(2);
    expect(existsSync(resolve(snapshotsDir, "2026-02-02"))).toBe(false);
  });

  it("returns 0 for non-existent date", () => {
    const snapshotsDir = resolve(TMP_DIR, "snapshots");
    mkdirSync(snapshotsDir, { recursive: true });
    const cleaned = cleanSnapshots(snapshotsDir, "2026-01-01");
    expect(cleaned).toBe(0);
  });
});
