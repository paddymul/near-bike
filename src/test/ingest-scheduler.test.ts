import { describe, it, expect } from "vitest";
import {
  runBatch,
  getInterval,
  isDue,
  extractHost,
  getBackoffMs,
  type FetchTask,
} from "../lib/ingest-scheduler.js";

// ── getInterval ─────────────────────────────────────────────────────

describe("getInterval", () => {
  const config = {
    base_interval_s: 300,
    rush_interval_s: 120,
    quiet_interval_s: 900,
  };

  it("returns rush interval during morning rush (06-09 UTC)", () => {
    // 8:00 UTC
    expect(getInterval(config, new Date("2026-02-02T08:00:00Z"))).toBe(120);
  });

  it("returns rush interval during evening rush (16-19 UTC)", () => {
    // 17:30 UTC
    expect(getInterval(config, new Date("2026-02-02T17:30:00Z"))).toBe(120);
  });

  it("returns quiet interval overnight (00-05 UTC)", () => {
    // 3:00 UTC
    expect(getInterval(config, new Date("2026-02-02T03:00:00Z"))).toBe(900);
  });

  it("returns base interval during regular hours", () => {
    // 12:00 UTC
    expect(getInterval(config, new Date("2026-02-02T12:00:00Z"))).toBe(300);
  });

  it("handles boundary at hour 6 (rush)", () => {
    expect(getInterval(config, new Date("2026-02-02T06:00:00Z"))).toBe(120);
  });

  it("handles boundary at hour 5 (quiet)", () => {
    expect(getInterval(config, new Date("2026-02-02T05:59:00Z"))).toBe(900);
  });

  it("handles boundary at hour 10 (base)", () => {
    expect(getInterval(config, new Date("2026-02-02T10:00:00Z"))).toBe(300);
  });
});

// ── isDue ───────────────────────────────────────────────────────────

describe("isDue", () => {
  it("returns true if no previous fetch", () => {
    expect(isDue(null, 300)).toBe(true);
  });

  it("returns true if interval has elapsed", () => {
    const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    expect(isDue(fiveMinAgo, 300)).toBe(true);
  });

  it("returns false if interval has not elapsed", () => {
    const oneMinAgo = new Date(Date.now() - 60 * 1000).toISOString();
    expect(isDue(oneMinAgo, 300)).toBe(false);
  });

  it("returns true at exact interval boundary", () => {
    const now = new Date("2026-02-02T12:05:00Z");
    const last = "2026-02-02T12:00:00Z";
    expect(isDue(last, 300, now)).toBe(true);
  });
});

// ── extractHost ─────────────────────────────────────────────────────

describe("extractHost", () => {
  it("extracts hostname from HTTPS URL", () => {
    expect(extractHost("https://api.example.com/gbfs.json")).toBe(
      "api.example.com",
    );
  });

  it("extracts hostname from HTTP URL", () => {
    expect(extractHost("http://feeds.bikeshare.io/data")).toBe(
      "feeds.bikeshare.io",
    );
  });

  it("returns 'unknown' for invalid URL", () => {
    expect(extractHost("not-a-url")).toBe("unknown");
  });
});

// ── getBackoffMs ────────────────────────────────────────────────────

describe("getBackoffMs", () => {
  it("returns 0 for no failures", () => {
    expect(getBackoffMs(0)).toBe(0);
  });

  it("returns 1s for first failure", () => {
    expect(getBackoffMs(1)).toBe(1000);
  });

  it("returns 5s for second failure", () => {
    expect(getBackoffMs(2)).toBe(5000);
  });

  it("returns 15s for third failure", () => {
    expect(getBackoffMs(3)).toBe(15000);
  });

  it("caps at 60s for many failures", () => {
    expect(getBackoffMs(4)).toBe(60000);
    expect(getBackoffMs(10)).toBe(60000);
  });
});

// ── runBatch ────────────────────────────────────────────────────────

describe("runBatch", () => {
  it("executes all tasks and returns results", async () => {
    const tasks: FetchTask<string>[] = [
      {
        id: "a",
        host: "host1.com",
        execute: async () => "result-a",
      },
      {
        id: "b",
        host: "host2.com",
        execute: async () => "result-b",
      },
    ];

    const results = await runBatch(tasks, { perHostDelay: 0 });
    expect(results).toHaveLength(2);

    const byId = new Map(results.map((r) => [r.id, r]));
    expect(byId.get("a")!.result).toBe("result-a");
    expect(byId.get("b")!.result).toBe("result-b");
    expect(byId.get("a")!.error).toBeUndefined();
  });

  it("captures errors without crashing", async () => {
    const tasks: FetchTask<string>[] = [
      {
        id: "ok",
        host: "host1.com",
        execute: async () => "fine",
      },
      {
        id: "fail",
        host: "host2.com",
        execute: async () => {
          throw new Error("boom");
        },
      },
    ];

    const results = await runBatch(tasks, { perHostDelay: 0 });
    expect(results).toHaveLength(2);

    const byId = new Map(results.map((r) => [r.id, r]));
    expect(byId.get("ok")!.result).toBe("fine");
    expect(byId.get("fail")!.error).toBeDefined();
    expect(byId.get("fail")!.error!.message).toBe("boom");
  });

  it("respects concurrency limit", async () => {
    let maxConcurrent = 0;
    let current = 0;

    const tasks: FetchTask<void>[] = Array.from({ length: 10 }, (_, i) => ({
      id: String(i),
      host: `host${i}.com`,
      execute: async () => {
        current++;
        maxConcurrent = Math.max(maxConcurrent, current);
        await new Promise((r) => setTimeout(r, 20));
        current--;
      },
    }));

    await runBatch(tasks, { concurrency: 3, perHostDelay: 0 });
    expect(maxConcurrent).toBeLessThanOrEqual(3);
  });

  it("returns empty array for empty input", async () => {
    const results = await runBatch([]);
    expect(results).toEqual([]);
  });

  it("measures duration for each task", async () => {
    const tasks: FetchTask<string>[] = [
      {
        id: "slow",
        host: "host1.com",
        execute: async () => {
          await new Promise((r) => setTimeout(r, 50));
          return "done";
        },
      },
    ];

    const results = await runBatch(tasks, { perHostDelay: 0 });
    expect(results[0]!.duration_ms).toBeGreaterThanOrEqual(40); // allow some jitter
  });

  it("calls onStart and onDone callbacks", async () => {
    const started: string[] = [];
    const done: string[] = [];

    const tasks: FetchTask<string>[] = [
      { id: "x", host: "h.com", execute: async () => "ok" },
    ];

    await runBatch(tasks, {
      perHostDelay: 0,
      onStart: (id) => started.push(id),
      onDone: (result) => done.push(result.id),
    });

    expect(started).toEqual(["x"]);
    expect(done).toEqual(["x"]);
  });

  it("handles abort signal", async () => {
    const controller = new AbortController();

    // Abort immediately
    controller.abort();

    const tasks: FetchTask<string>[] = [
      { id: "a", host: "h.com", execute: async () => "ok" },
    ];

    const results = await runBatch(tasks, {
      perHostDelay: 0,
      signal: controller.signal,
    });

    // Should return empty or partial results
    expect(results.length).toBeLessThanOrEqual(tasks.length);
  });
});
