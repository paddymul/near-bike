/**
 * Fetch queue with concurrency limiting and per-host throttling.
 *
 * Manages parallel fetching of GBFS feeds while respecting:
 * - Global concurrency limit (default 20 parallel fetches)
 * - Per-host delay (default 1s between requests to same host)
 * - Exponential backoff on failures
 *
 * Pure library — no file I/O, no side effects beyond fetch calls.
 */

// ── Types ────────────────────────────────────────────────────────────

export interface FetchTask<T> {
  /** Unique identifier (usually system_id + feed_type). */
  id: string;
  /** Hostname for rate limiting (extracted from URL). */
  host: string;
  /** The async work to perform. */
  execute: () => Promise<T>;
}

export interface FetchResult<T> {
  id: string;
  result?: T;
  error?: Error;
  duration_ms: number;
}

export interface SchedulerOptions {
  /** Max parallel fetches (default 20). */
  concurrency?: number;
  /** Min ms between requests to the same host (default 1000). */
  perHostDelay?: number;
  /** Called when a task starts. */
  onStart?: (id: string) => void;
  /** Called when a task completes (success or failure). */
  onDone?: (result: FetchResult<unknown>) => void;
  /** AbortSignal for graceful shutdown. */
  signal?: AbortSignal;
}

// ── Scheduler ────────────────────────────────────────────────────────

/**
 * Execute a batch of fetch tasks with concurrency and per-host rate limiting.
 *
 * Returns results in completion order (not input order).
 */
export async function runBatch<T>(
  tasks: FetchTask<T>[],
  opts: SchedulerOptions = {},
): Promise<FetchResult<T>[]> {
  const concurrency = opts.concurrency ?? 20;
  const perHostDelay = opts.perHostDelay ?? 1000;
  const signal = opts.signal;

  const results: FetchResult<T>[] = [];
  const lastFetchByHost = new Map<string, number>();

  // Simple semaphore for concurrency limiting
  let running = 0;
  let taskIndex = 0;
  const queue = [...tasks];

  return new Promise((resolve) => {
    function tryNext() {
      // Check for abort
      if (signal?.aborted) {
        if (running === 0) resolve(results);
        return;
      }

      while (running < concurrency && taskIndex < queue.length) {
        const task = queue[taskIndex]!;
        taskIndex++;

        // Check per-host delay
        const lastTime = lastFetchByHost.get(task.host) ?? 0;
        const elapsed = Date.now() - lastTime;
        if (elapsed < perHostDelay) {
          // Delay this task, re-queue it
          const waitMs = perHostDelay - elapsed;
          setTimeout(() => {
            // Put it back and try again
            queue.push(task);
            tryNext();
          }, waitMs);
          continue;
        }

        // Mark host as busy
        lastFetchByHost.set(task.host, Date.now());
        running++;
        opts.onStart?.(task.id);

        const start = performance.now();
        task
          .execute()
          .then((result) => {
            const duration_ms = Math.round(performance.now() - start);
            const r: FetchResult<T> = { id: task.id, result, duration_ms };
            results.push(r);
            opts.onDone?.(r as FetchResult<unknown>);
          })
          .catch((error: unknown) => {
            const duration_ms = Math.round(performance.now() - start);
            const err =
              error instanceof Error ? error : new Error(String(error));
            const r: FetchResult<T> = { id: task.id, error: err, duration_ms };
            results.push(r);
            opts.onDone?.(r as FetchResult<unknown>);
          })
          .finally(() => {
            lastFetchByHost.set(task.host, Date.now());
            running--;
            if (results.length === tasks.length) {
              resolve(results);
            } else {
              tryNext();
            }
          });
      }

      // If nothing is running and we've exhausted the queue, we're done
      if (running === 0 && taskIndex >= queue.length) {
        resolve(results);
      }
    }

    if (tasks.length === 0) {
      resolve([]);
      return;
    }

    tryNext();
  });
}

// ── Time-of-day interval logic ───────────────────────────────────────

export interface IntervalConfig {
  base_interval_s: number;
  rush_interval_s: number;
  quiet_interval_s: number;
}

/**
 * Get the appropriate polling interval for a system based on time of day.
 *
 * Rush hours (06-09, 16-19 UTC): shorter interval (more frequent).
 * Overnight (00-05 UTC): longer interval (less frequent).
 * Default: base interval.
 */
export function getInterval(config: IntervalConfig, now?: Date): number {
  const d = now ?? new Date();
  const hour = d.getUTCHours();

  if ((hour >= 6 && hour <= 9) || (hour >= 16 && hour <= 19)) {
    return config.rush_interval_s;
  }
  if (hour >= 0 && hour <= 5) {
    return config.quiet_interval_s;
  }
  return config.base_interval_s;
}

/**
 * Check if a system is due for fetching.
 */
export function isDue(
  lastFetch: string | null,
  intervalSeconds: number,
  now?: Date,
): boolean {
  if (!lastFetch) return true;
  const last = new Date(lastFetch).getTime();
  const current = (now ?? new Date()).getTime();
  return current - last >= intervalSeconds * 1000;
}

// ── Host extraction ──────────────────────────────────────────────────

/**
 * Extract hostname from a URL for rate limiting.
 */
export function extractHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "unknown";
  }
}

// ── Backoff ──────────────────────────────────────────────────────────

const BACKOFF_SCHEDULE = [1000, 5000, 15000, 60000];

/**
 * Get the backoff delay in ms based on consecutive failure count.
 */
export function getBackoffMs(consecutiveFails: number): number {
  if (consecutiveFails <= 0) return 0;
  const idx = Math.min(consecutiveFails - 1, BACKOFF_SCHEDULE.length - 1);
  return BACKOFF_SCHEDULE[idx]!;
}
