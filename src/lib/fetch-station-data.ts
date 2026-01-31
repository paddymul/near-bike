/**
 * Given a GbfsSystem, fetches its auto-discovery file, then fetches
 * station_information, station_status, and free_bike_status.
 *
 * Pure library function — no file I/O, no side effects.
 */

import type {
  GbfsSystem,
  GbfsDiscovery,
  GbfsFeed,
  StationInformationResponse,
  StationStatusResponse,
  FreeBikeStatusResponse,
  SystemStationData,
} from "../types/gbfs.js";

export interface FetchStationDataOptions {
  /** Override the fetch implementation. */
  fetch?: typeof globalThis.fetch;
  /** Timeout in ms per HTTP request (default 15 000). */
  timeout?: number;
}

const DEFAULT_TIMEOUT = 15_000;

/**
 * Fetch JSON with a timeout. Returns null and appends to `errors` on failure.
 */
async function fetchJson<T>(
  url: string,
  errors: string[],
  fetchFn: typeof globalThis.fetch,
  timeout: number,
): Promise<T | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    const resp = await fetchFn(url, { signal: controller.signal });
    clearTimeout(timer);

    if (!resp.ok) {
      errors.push(`${url} → ${resp.status} ${resp.statusText}`);
      return null;
    }

    return (await resp.json()) as T;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errors.push(`${url} → ${msg}`);
    return null;
  }
}

/**
 * From a gbfs.json discovery response, find a feed URL by name.
 *
 * Handles both layouts:
 *   v2.x:  data.{lang}.feeds[]   (e.g. data.en.feeds)
 *   v3.0:  data.feeds[]           (feeds directly under data)
 */
function findFeedUrl(
  discovery: GbfsDiscovery,
  feedName: string,
): string | null {
  const data = discovery.data as Record<string, unknown>;

  // v3.0: data.feeds is an array directly
  if (Array.isArray(data["feeds"])) {
    const feed = (data["feeds"] as GbfsFeed[]).find((f) => f.name === feedName);
    if (feed) return feed.url;
    return null;
  }

  // v2.x: data.{lang}.feeds is nested under language keys
  for (const val of Object.values(data)) {
    if (val && typeof val === "object" && "feeds" in val) {
      const langData = val as { feeds: GbfsFeed[] };
      const feed = langData.feeds.find((f) => f.name === feedName);
      if (feed) return feed.url;
    }
  }

  return null;
}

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
