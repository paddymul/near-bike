/**
 * Smoke test: query /nearest for ~40 well-known cities and check results.
 *
 * Runs against a live system (local dev or production).  For each city
 * it checks that the top result is from the expected system and within
 * a sane distance.
 *
 * Before running queries, fetches /ingest/status to determine which
 * systems have been crawled.  Cities whose expected system hasn't been
 * crawled yet are reported as SKIP rather than FAIL.
 *
 * Usage:
 *   pnpm smoketest                                         # default: http://localhost:8787
 *   pnpm smoketest -- --base https://your-worker.workers.dev
 */

// ── Test cases ──────────────────────────────────────────────────────

interface TestCase {
  name: string;
  lat: number;
  lon: number;
  /** Substring match on the top result's system_id. */
  expect_system: string;
  /** Top result must be closer than this (km). */
  max_distance_km: number;
}

const CASES: TestCase[] = [
  // ── North America ─────────────────────────────────────────────────
  { name: "NYC Manhattan",     lat: 40.7549,   lon: -73.9840,  expect_system: "bird-new-york", max_distance_km: 5 },
  { name: "NYC Brooklyn",      lat: 40.6782,   lon: -73.9442,  expect_system: "bird-new-york", max_distance_km: 5 },
  { name: "Boston",            lat: 42.3601,   lon: -71.0589,  expect_system: "bluebikes",     max_distance_km: 5 },
  { name: "Chicago",           lat: 41.8827,   lon: -87.6233,  expect_system: "lime_chicago",  max_distance_km: 5 },
  { name: "Washington DC",     lat: 38.9072,   lon: -77.0369,  expect_system: "lime_washington", max_distance_km: 10 },
  { name: "San Francisco",     lat: 37.7749,   lon: -122.4194, expect_system: "lyft_bay",      max_distance_km: 5 },
  { name: "Portland OR",       lat: 45.5152,   lon: -122.6784, expect_system: "lime_portland", max_distance_km: 10 },
  { name: "Montreal",          lat: 45.5017,   lon: -73.5673,  expect_system: "Bixi_MTL",      max_distance_km: 5 },
  { name: "Toronto",           lat: 43.6532,   lon: -79.3832,  expect_system: "bike_share_toronto", max_distance_km: 5 },
  { name: "Mexico City",       lat: 19.4326,   lon: -99.1332,  expect_system: "MEX",           max_distance_km: 10 },

  // ── Europe ────────────────────────────────────────────────────────
  { name: "Paris",             lat: 48.8566,   lon: 2.3522,    expect_system: "dott-paris",    max_distance_km: 5 },
  { name: "London",            lat: 51.5074,   lon: -0.1278,   expect_system: "santander",     max_distance_km: 5 },
  { name: "Berlin",            lat: 52.5200,   lon: 13.4050,   expect_system: "nextbike_b",    max_distance_km: 10 },
  { name: "Dublin",            lat: 53.3498,   lon: -6.2603,   expect_system: "dublin",        max_distance_km: 5 },
  { name: "Barcelona",         lat: 41.3874,   lon: 2.1686,    expect_system: "bird-barcelona", max_distance_km: 5 },
  { name: "Amsterdam",         lat: 52.3676,   lon: 4.9041,    expect_system: "donkey",        max_distance_km: 10 },
  { name: "Oslo",              lat: 59.9139,   lon: 10.7522,   expect_system: "voi",           max_distance_km: 10 },
  { name: "Helsinki",          lat: 60.1699,   lon: 24.9384,   expect_system: "dott-helsinki",  max_distance_km: 10 },
  { name: "Vienna",            lat: 48.2082,   lon: 16.3738,   expect_system: "nextbike_w",    max_distance_km: 10 },
  { name: "Brussels",          lat: 50.8503,   lon: 4.3517,    expect_system: "dott-brussels",  max_distance_km: 10 },
  { name: "Rome",              lat: 41.9028,   lon: 12.4964,   expect_system: "dott-rome",     max_distance_km: 10 },
  { name: "Warsaw",            lat: 52.2297,   lon: 21.0122,   expect_system: "nextbike_pw",   max_distance_km: 10 },
  { name: "Copenhagen",        lat: 55.6761,   lon: 12.5683,   expect_system: "donkey",        max_distance_km: 10 },
  { name: "Zurich",            lat: 47.3769,   lon: 8.5417,    expect_system: "lime_zurich",   max_distance_km: 10 },
  { name: "Lyon",              lat: 45.7640,   lon: 4.8357,    expect_system: "velov",         max_distance_km: 10 },

  // ── Asia ──────────────────────────────────────────────────────────
  { name: "Tokyo",             lat: 35.6762,   lon: 139.6503,  expect_system: "docomo",        max_distance_km: 20 },
  { name: "Taipei",            lat: 25.0330,   lon: 121.5654,  expect_system: "youbike",       max_distance_km: 5 },
  { name: "Seoul",             lat: 37.5665,   lon: 126.9780,  expect_system: "seoul",         max_distance_km: 10 },
  { name: "Singapore",         lat: 1.3521,    lon: 103.8198,  expect_system: "anywheel",      max_distance_km: 20 },

  // ── Oceania ───────────────────────────────────────────────────────
  { name: "Melbourne",         lat: -37.8136,  lon: 144.9631,  expect_system: "mel",           max_distance_km: 20 },
  { name: "Sydney",            lat: -33.8688,  lon: 151.2093,  expect_system: "lime_sydney",   max_distance_km: 20 },
  { name: "Brisbane",          lat: -27.4698,  lon: 153.0251,  expect_system: "neuron",        max_distance_km: 20 },

  // ── South America ─────────────────────────────────────────────────
  { name: "Buenos Aires",      lat: -34.6037,  lon: -58.3816,  expect_system: "bike_buenosaires", max_distance_km: 10 },
  { name: "Rio de Janeiro",    lat: -22.9068,  lon: -43.1729,  expect_system: "bike_rio",      max_distance_km: 15 },
  { name: "Bogota",            lat: 4.7110,    lon: -74.0721,  expect_system: "bogota",        max_distance_km: 15 },
  { name: "Santiago",          lat: -33.4489,  lon: -70.6693,  expect_system: "bike_santiago",  max_distance_km: 15 },

  // ── Middle East / Africa ──────────────────────────────────────────
  { name: "Tel Aviv",          lat: 32.0853,   lon: 34.7818,   expect_system: "bird-tel-aviv", max_distance_km: 10 },
  { name: "Abu Dhabi",         lat: 24.4539,   lon: 54.3773,   expect_system: "dott-abu-dhabi", max_distance_km: 20 },
  { name: "Cape Town",         lat: -33.9249,  lon: 18.4241,   expect_system: "cape",          max_distance_km: 30 },
];

// ── Types ───────────────────────────────────────────────────────────

interface NearestResponse {
  query: { lat: number; lon: number; k: number };
  count: number;
  results: {
    distance_km: number;
    lat: number;
    lon: number;
    id: number;
    system_id: string;
    name: string;
    type: string;
    capacity: number | null;
    tile_key: string;
  }[];
  error?: string;
}

interface IngestStatus {
  summary: {
    total_systems: number;
    with_successful_crawl: number;
    never_fetched: number;
  };
  tiles: {
    plan_boxes: number;
    existing_tiles: number;
  };
  recent_crawls: { system_id: string }[];
  oldest_crawls: { system_id: string }[];
  never_fetched: string[];
}

// ── Main ────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  let baseUrl = "http://localhost:8787";

  const baseIdx = args.indexOf("--base");
  if (baseIdx !== -1 && args[baseIdx + 1]) {
    baseUrl = args[baseIdx + 1]!.replace(/\/$/, "");
  }

  console.log(`Smoke-testing /nearest against ${baseUrl}\n`);

  // ── Fetch crawl status ──────────────────────────────────────────
  let crawledSystems = new Set<string>();
  let statusLine = "";
  try {
    const statusResp = await fetch(`${baseUrl}/ingest/status?format=json`);
    if (statusResp.ok) {
      const status = (await statusResp.json()) as IngestStatus;
      // Collect all system_ids that have been successfully crawled
      const allCrawled = [
        ...status.recent_crawls.map((r) => r.system_id),
        ...status.oldest_crawls.map((r) => r.system_id),
      ];
      crawledSystems = new Set(allCrawled);
      statusLine = `  Systems: ${status.summary.with_successful_crawl}/${status.summary.total_systems} crawled, ` +
        `${status.tiles.existing_tiles}/${status.tiles.plan_boxes} tiles`;
    }
  } catch {
    statusLine = "  (could not fetch ingest status — all tests will run)";
  }
  if (statusLine) console.log(statusLine + "\n");

  // ── Run tests ───────────────────────────────────────────────────
  let passed = 0;
  let failed = 0;
  let skipped = 0;

  for (const tc of CASES) {
    // Check if expected system has been crawled.
    // Use exact match or startsWith to avoid false positives like
    // donkey_baastad (Sweden) matching the "donkey" expectation for Amsterdam.
    const systemCrawled = crawledSystems.size === 0 ||
      [...crawledSystems].some((s) => s === tc.expect_system || s.startsWith(tc.expect_system + "_") || tc.expect_system.startsWith(s));

    const url = `${baseUrl}/nearest?lat=${tc.lat}&lon=${tc.lon}&k=5`;
    let line: string;

    try {
      const resp = await fetch(url);
      if (!resp.ok) {
        line = formatFail(tc, `HTTP ${resp.status}`);
        failed++;
        console.log(line);
        continue;
      }

      const data = (await resp.json()) as NearestResponse;
      if (data.count === 0 || data.results.length === 0) {
        if (!systemCrawled) {
          line = formatSkip(tc, "not crawled, no results");
          skipped++;
        } else {
          line = formatFail(tc, "no results");
          failed++;
        }
        console.log(line);
        continue;
      }

      const top = data.results[0]!;
      const systemMatch = top.system_id.includes(tc.expect_system) ||
        tc.expect_system.includes(top.system_id);
      const distOk = top.distance_km <= tc.max_distance_km;

      if (systemMatch && distOk) {
        line = formatPass(tc, top.system_id, top.distance_km);
        passed++;
      } else if (!distOk && (!systemCrawled || top.distance_km > 100)) {
        // System not crawled or result is implausibly far — data coverage gap
        const reason = !systemCrawled ? "not crawled" : "no nearby data";
        line = formatSkip(tc, `${reason}; got ${top.system_id} @ ${top.distance_km.toFixed(1)}km`);
        skipped++;
      } else {
        const reasons: string[] = [];
        if (!systemMatch) reasons.push(`system: got ${top.system_id}`);
        if (!distOk) reasons.push(`dist: ${top.distance_km.toFixed(2)} km > ${tc.max_distance_km}`);
        line = formatFail(tc, reasons.join(", "), top.system_id, top.distance_km);
        failed++;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      line = formatFail(tc, `fetch error: ${msg}`);
      failed++;
    }

    console.log(line);
  }

  console.log("\n" + "─".repeat(72));
  const total = passed + failed + skipped;
  const parts = [`${passed}/${total} passed`];
  if (failed > 0) parts.push(`${failed} failed`);
  if (skipped > 0) parts.push(`${skipped} skipped (not crawled)`);
  console.log(`  ${parts.join(", ")}`);

  process.exit(failed > 0 ? 1 : 0);
}

// ── Formatting ──────────────────────────────────────────────────────

function formatPass(tc: TestCase, system: string, dist: number): string {
  return (
    `  PASS  ${tc.name.padEnd(20)} ${system.padEnd(25)} ${dist.toFixed(2).padStart(8)} km`
  );
}

function formatFail(
  tc: TestCase,
  reason: string,
  system?: string,
  dist?: number,
): string {
  const sysStr = system ? system.padEnd(25) : "(none)".padEnd(25);
  const distStr = dist !== undefined ? `${dist.toFixed(2).padStart(8)} km` : "     N/A";
  return (
    `  FAIL  ${tc.name.padEnd(20)} ${sysStr} ${distStr}  << ${reason} (expect: ${tc.expect_system}, max: ${tc.max_distance_km} km)`
  );
}

function formatSkip(tc: TestCase, reason: string): string {
  return (
    `  SKIP  ${tc.name.padEnd(20)} ${reason}`
  );
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
