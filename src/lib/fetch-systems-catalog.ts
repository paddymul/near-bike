/**
 * Fetches the master GBFS systems catalog from GitHub's systems.csv
 * and returns structured JSON.
 *
 * Pure library function — no file I/O, no side effects.
 * Can be called from a local CLI script or a Cloudflare Worker.
 */

import { parse } from "csv-parse/sync";
import type { GbfsSystem, SystemsCatalog } from "../types/gbfs.js";
import { SUPPLEMENTAL_SYSTEMS } from "./supplemental-systems.js";

const SYSTEMS_CSV_URL =
  "https://raw.githubusercontent.com/MobilityData/gbfs/master/systems.csv";

export interface FetchSystemsOptions {
  /** Override the CSV URL (useful for testing). */
  url?: string;
  /** Override the fetch implementation (useful for Cloudflare Workers or tests). */
  fetch?: typeof globalThis.fetch;
}

export async function fetchSystemsCatalog(
  opts: FetchSystemsOptions = {},
): Promise<SystemsCatalog> {
  const url = opts.url ?? SYSTEMS_CSV_URL;
  const fetchFn = opts.fetch ?? globalThis.fetch;

  const resp = await fetchFn(url);
  if (!resp.ok) {
    throw new Error(
      `Failed to fetch systems.csv: ${resp.status} ${resp.statusText}`,
    );
  }

  const csvText = await resp.text();

  const records: string[][] = parse(csvText, {
    skip_empty_lines: true,
  });

  // First row is the header
  const [_header, ...rows] = records;

  const systems: GbfsSystem[] = rows.map((row) => ({
    country_code: row[0]?.trim() ?? "",
    name: row[1]?.trim() ?? "",
    location: row[2]?.trim() ?? "",
    system_id: row[3]?.trim() ?? "",
    url: row[4]?.trim() ?? "",
    auto_discovery_url: row[5]?.trim() ?? "",
    supported_versions: (row[6] ?? "")
      .split(";")
      .map((v) => v.trim())
      .filter(Boolean),
    auth_info_url: row[7]?.trim() || null,
    auth_type: row[8]?.trim() || null,
    auth_param_name: row[9]?.trim() || null,
  }));

  // Merge supplemental systems (deduplicate by system_id)
  const csvIds = new Set(systems.map((s) => s.system_id));
  for (const sup of SUPPLEMENTAL_SYSTEMS) {
    if (!csvIds.has(sup.system_id)) {
      systems.push(sup);
    }
  }

  return {
    fetched_at: new Date().toISOString(),
    source_url: url,
    systems,
  };
}
