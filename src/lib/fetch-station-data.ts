/**
 * Given a GbfsSystem, fetches its auto-discovery file, then fetches
 * station_information, station_status, and free_bike_status.
 *
 * Pure library function — no file I/O, no side effects.
 */

import type {
  GbfsSystem,
  GbfsDiscovery,
  StationInformationResponse,
  StationStatusResponse,
  FreeBikeStatusResponse,
  SystemStationData,
} from "../types/gbfs.js";
import { fetchJson, findFeedUrl } from "./gbfs-fetch.js";

export interface FetchStationDataOptions {
  /** Override the fetch implementation. */
  fetch?: typeof globalThis.fetch;
  /** Timeout in ms per HTTP request (default 15 000). */
  timeout?: number;
}

const DEFAULT_TIMEOUT = 15_000;

export async function fetchStationData(
  system: GbfsSystem,
  opts: FetchStationDataOptions = {},
): Promise<SystemStationData> {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const timeout = opts.timeout ?? DEFAULT_TIMEOUT;
  const errors: string[] = [];

  const result: SystemStationData = {
    system,
    fetched_at: new Date().toISOString(),
    discovery: null,
    station_information: null,
    station_status: null,
    free_bike_status: null,
    errors,
  };

  // Step 1: Fetch the auto-discovery file
  const discovery = await fetchJson<GbfsDiscovery>(
    system.auto_discovery_url,
    errors,
    fetchFn,
    timeout,
  );
  if (!discovery) return result;
  result.discovery = discovery;

  // Step 2: Resolve feed URLs from discovery
  const stationInfoUrl = findFeedUrl(discovery, "station_information");
  const stationStatusUrl = findFeedUrl(discovery, "station_status");

  // v2.x uses "free_bike_status", v3.0 uses "vehicle_status"
  const freeBikeUrl =
    findFeedUrl(discovery, "free_bike_status") ??
    findFeedUrl(discovery, "vehicle_status");

  // Step 3: Fetch all available feeds in parallel
  const [stationInfo, stationStatus, freeBike] = await Promise.all([
    stationInfoUrl
      ? fetchJson<StationInformationResponse>(
          stationInfoUrl,
          errors,
          fetchFn,
          timeout,
        )
      : null,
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

  result.station_information = stationInfo;
  result.station_status = stationStatus;
  result.free_bike_status = freeBike;

  return result;
}
