import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchSystemsCatalog } from "../lib/fetch-systems-catalog.js";
import { SUPPLEMENTAL_SYSTEMS } from "../lib/supplemental-systems.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(__dirname, "fixtures");

/** Create a mock fetch that returns the fixture CSV */
function mockFetch(body: string, status = 200): typeof globalThis.fetch {
  return async () =>
    new Response(body, {
      status,
      statusText: status === 200 ? "OK" : "Not Found",
    });
}

const fixtureCSV = readFileSync(resolve(FIXTURES, "systems.csv"), "utf-8");

describe("fetchSystemsCatalog", () => {
  it("parses the CSV into structured system objects", async () => {
    const catalog = await fetchSystemsCatalog({
      url: "https://fake.test/systems.csv",
      fetch: mockFetch(fixtureCSV),
    });

    expect(catalog.source_url).toBe("https://fake.test/systems.csv");
    expect(catalog.fetched_at).toBeTruthy();
    // 5 from fixture CSV + supplemental systems
    expect(catalog.systems).toHaveLength(5 + SUPPLEMENTAL_SYSTEMS.length);
  });

  it("parses all fields correctly for a basic system", async () => {
    const catalog = await fetchSystemsCatalog({
      fetch: mockFetch(fixtureCSV),
    });

    const dublin = catalog.systems.find((s) => s.system_id === "dublin");
    expect(dublin).toBeDefined();
    expect(dublin!.country_code).toBe("IE");
    expect(dublin!.name).toBe("Dublinbikes");
    expect(dublin!.location).toBe("Dublin");
    expect(dublin!.url).toBe("https://www.dublinbikes.ie/");
    expect(dublin!.auto_discovery_url).toBe(
      "https://api.cyclocity.fr/contracts/dublin/gbfs/v3/gbfs.json",
    );
    expect(dublin!.auth_info_url).toBeNull();
    expect(dublin!.auth_type).toBeNull();
    expect(dublin!.auth_param_name).toBeNull();
  });

  it("parses semicolon-delimited version strings", async () => {
    const catalog = await fetchSystemsCatalog({
      fetch: mockFetch(fixtureCSV),
    });

    const dublin = catalog.systems.find((s) => s.system_id === "dublin")!;
    expect(dublin.supported_versions).toEqual(["2.3", "3.0"]);

    const lime = catalog.systems.find((s) => s.system_id === "lime_paris")!;
    expect(lime.supported_versions).toEqual(["2.2"]);
  });

  it("parses auth fields when present", async () => {
    const catalog = await fetchSystemsCatalog({
      fetch: mockFetch(fixtureCSV),
    });

    const secure = catalog.systems.find((s) => s.system_id === "secure_bikes");
    expect(secure).toBeDefined();
    expect(secure!.auth_info_url).toBe("https://secure.example.com/auth");
    expect(secure!.auth_type).toBe("API_KEY");
    expect(secure!.auth_param_name).toBe("api_key");
  });

  it("handles quoted CSV fields (comma in location)", async () => {
    const catalog = await fetchSystemsCatalog({
      fetch: mockFetch(fixtureCSV),
    });

    const citi = catalog.systems.find((s) => s.system_id === "lyft_nyc")!;
    expect(citi.location).toBe("New York, NY");
  });

  it("throws on HTTP error", async () => {
    await expect(
      fetchSystemsCatalog({ fetch: mockFetch("Not Found", 404) }),
    ).rejects.toThrow("Failed to fetch systems.csv: 404");
  });

  it("returns a valid ISO-8601 fetched_at timestamp", async () => {
    const catalog = await fetchSystemsCatalog({
      fetch: mockFetch(fixtureCSV),
    });

    const date = new Date(catalog.fetched_at);
    expect(date.getTime()).not.toBeNaN();
  });

  it("handles empty CSV (header only)", async () => {
    const headerOnly =
      "Country Code,Name,Location,System ID,URL,Auto-Discovery URL,Supported Versions,Authentication Info URL,Authentication Type,Authentication Parameter Name\n";
    const catalog = await fetchSystemsCatalog({
      fetch: mockFetch(headerOnly),
    });

    // Even an empty CSV gets supplemental systems merged in
    expect(catalog.systems).toHaveLength(SUPPLEMENTAL_SYSTEMS.length);
  });

  it("merges supplemental systems into the catalog", async () => {
    const catalog = await fetchSystemsCatalog({
      fetch: mockFetch(fixtureCSV),
    });

    const london = catalog.systems.find(
      (s) => s.system_id === "santander-cycles",
    );
    expect(london).toBeDefined();
    expect(london!.country_code).toBe("GB");
    expect(london!.name).toBe("Santander Cycles");
    expect(london!.auto_discovery_url).toContain("citybik.es");
  });

  it("CSV entries take precedence over supplemental duplicates", async () => {
    // Build a CSV that already contains a system_id from the supplemental list
    const csvWithDupe = [
      "Country Code,Name,Location,System ID,URL,Auto-Discovery URL,Supported Versions,Authentication Info URL,Authentication Type,Authentication Parameter Name",
      `GB,CSV Santander,London,santander-cycles,https://example.com,https://example.com/gbfs.json,2.3,,,`,
    ].join("\n");

    const catalog = await fetchSystemsCatalog({
      fetch: mockFetch(csvWithDupe),
    });

    const matches = catalog.systems.filter(
      (s) => s.system_id === "santander-cycles",
    );
    expect(matches).toHaveLength(1);
    expect(matches[0].name).toBe("CSV Santander"); // CSV wins
  });
});
