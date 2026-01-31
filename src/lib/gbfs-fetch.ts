/**
 * Shared fetch helpers for GBFS feeds.
 *
 * Used by both fetch-station-data and fetch-availability.
 */

import type { GbfsDiscovery, GbfsFeed } from "../types/gbfs.js";

/**
 * Fetch JSON with a timeout. Returns null and appends to `errors` on failure.
 */
export async function fetchJson<T>(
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
export function findFeedUrl(
  discovery: GbfsDiscovery,
  feedName: string,
): string | null {
  const data = discovery.data as Record<string, unknown>;

  // v3.0: data.feeds is an array directly
  if (Array.isArray(data["feeds"])) {
    const feed = (data["feeds"] as GbfsFeed[]).find(
      (f) => f.name === feedName,
    );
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
