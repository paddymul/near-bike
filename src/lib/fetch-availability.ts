/**
 * Fetches real-time availability for a system whose station data
 * has already been fetched (i.e. we already have the discovery response).
 *
 * Reads the cached discovery from a SystemStationData object to resolve
 * the station_status and free_bike_status / vehicle_status feed URLs,
 * then fetches only those two feeds.
 *
 * Pure library function — no file I/O, no side effects.
 */

import type {
  GbfsSystem,
  GbfsDiscovery,
  StationStatusResponse,
  FreeBikeStatusResponse,
  SystemStationData,
  SystemAvailabilityData,
} from "../types/gbfs.js";
import { fetchJson, findFeedUrl } from "./gbfs-fetch.js";

export interface FetchAvailabilityOptions {
  /** Override the fetch implementation. */
  fetch?: typeof globalThis.fetch;
  /** Timeout in ms per HTTP request (default 15 000). */
  timeout?: number;
}

const DEFAULT_TIMEOUT = 15_000;

/**
 * Re-fetch just the availability feeds for a system.
 *
 * Accepts either:
 *   - A full SystemStationData (reuses its cached discovery)
 *   - A { system, discovery } pair if you have them separately
 */
export async function fetchAvailability(
  input: {
    system: GbfsSystem;
    discovery: GbfsDiscovery | null;
  },
  opts: FetchAvailabilityOptions = {},
): Promise<SystemAvailabilityData> {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const timeout = opts.timeout ?? DEFAULT_TIMEOUT;
  const errors: string[] = [];

  const result: SystemAvailabilityData = {
    system: input.system,
    fetched_at: new Date().toISOString(),
    station_status: null,
    free_bike_status: null,
    errors,
  };

  const discovery = input.discovery;
  if (!discovery) {
    errors.push("No discovery data available — run fetch-station first");
    return result;
  }

  // Resolve feed URLs from cached discovery
  const stationStatusUrl = findFeedUrl(discovery, "station_status");
  const freeBikeUrl =
    findFeedUrl(discovery, "free_bike_status") ??
    findFeedUrl(discovery, "vehicle_status");

  if (!stationStatusUrl && !freeBikeUrl) {
    errors.push("No station_status or free_bike_status/vehicle_status feed found in discovery");
    return result;
  }

  // Fetch both in parallel
  const [stationStatus, freeBike] = await Promise.all([
    stationStatusUrl
      ? fetchJson<StationStatusResponse>(
          stationStatusUrl,
          errors,
          fetchFn,
          timeout,
        )
      : null,
    freeBikeUrl
      ? fetchJson<FreeBikeStatusResponse>(
          freeBikeUrl,
          errors,
          fetchFn,
          timeout,
        )
      : null,
  ]);

  result.station_status = stationStatus;
  result.free_bike_status = freeBike;

  return result;
}

/**
 * Convenience: extract the { system, discovery } pair from a
 * previously-fetched SystemStationData file.
 */
export function stationDataToAvailabilityInput(
  stationData: SystemStationData,
): { system: GbfsSystem; discovery: GbfsDiscovery | null } {
  return {
    system: stationData.system,
    discovery: stationData.discovery,
  };
}
