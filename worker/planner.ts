/**
 * Box assignment planner for Cloudflare Workers.
 *
 * Reads system metadata from KV, runs the metadata-based box assignment
 * algorithm, and enqueues tile build jobs for changed boxes.
 *
 * Triggered by cron (every 10 min) when the plan:dirty flag is set,
 * or manually via /planner/run.
 */

import {
  assignBoxesFromMeta,
  type SystemMeta,
  type MetaBoxAssignment,
} from "../src/lib/box-assign-meta.js";

// ── Types ────────────────────────────────────────────────────────────

export interface PlannerEnv {
  GBFS_KV: KVNamespace;
  TILE_QUEUE: Queue;
}

export interface TileBuildMessage {
  boxId: string;
  system_ids: string[];
}

// ── KV keys ──────────────────────────────────────────────────────────

const PLAN_DIRTY = "plan:dirty";
const PLAN_BOXES = "plan:boxes";

// ── KV helpers ──────────────────────────────────────────────────────

/**
 * List all keys with a given prefix, paginating through the full result.
 * KVNamespace.list() returns up to 1000 keys per call.
 */
async function listAllKeys(
  kv: KVNamespace,
  prefix: string,
): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const result = await kv.list({ prefix, cursor });
    for (const key of result.keys) {
      keys.push(key.name);
    }
    cursor = result.list_complete ? undefined : result.cursor;
  } while (cursor);
  return keys;
}

// ── Planner ──────────────────────────────────────────────────────────

/**
 * Run the planner if the dirty flag is set.
 * Returns true if the planner ran, false if skipped (not dirty).
 */
export async function runPlannerIfDirty(env: PlannerEnv): Promise<boolean> {
  const dirty = await env.GBFS_KV.get(PLAN_DIRTY);
  if (!dirty) return false;

  await runPlanner(env);
  return true;
}

/**
 * Run the box assignment planner unconditionally.
 *
 * 1. Load all system metadata from KV
 * 2. Run assignBoxesFromMeta()
 * 3. Diff against previous plan
 * 4. Enqueue tile builds for changed boxes
 * 5. Save new plan and clear dirty flag
 */
export async function runPlanner(env: PlannerEnv): Promise<{
  total_boxes: number;
  changed_boxes: number;
  total_systems: number;
  changed: MetaBoxAssignment[];
}> {
  // Step 1: Load all system metadata using KV list (avoids 1000-subrequest limit)
  const metaKeys = await listAllKeys(env.GBFS_KV, "meta:");
  const metas: SystemMeta[] = [];

  // Read meta values in parallel batches
  const BATCH = 50;
  for (let i = 0; i < metaKeys.length; i += BATCH) {
    const batch = metaKeys.slice(i, i + BATCH);
    const results = await Promise.all(
      batch.map((key) => env.GBFS_KV.get(key)),
    );
    for (const raw of results) {
      if (raw) metas.push(JSON.parse(raw) as SystemMeta);
    }
  }

  if (metas.length === 0) {
    return { total_boxes: 0, changed_boxes: 0, total_systems: 0, changed: [] };
  }

  // Step 2: Run box assignment
  const newPlan = assignBoxesFromMeta(metas);

  // Step 3: Load previous plan and diff
  const prevRaw = await env.GBFS_KV.get(PLAN_BOXES);
  const prevPlan: MetaBoxAssignment[] = prevRaw
    ? (JSON.parse(prevRaw) as MetaBoxAssignment[])
    : [];

  const changedBoxes = diffPlans(prevPlan, newPlan);

  // Step 4: Enqueue tile builds for changed boxes
  for (const box of changedBoxes) {
    const msg: TileBuildMessage = {
      boxId: box.boxId,
      system_ids: box.system_ids,
    };
    await env.TILE_QUEUE.send(msg);
  }

  // Also enqueue a special "finalize" message to rebuild the box-index
  // after all tile builds complete (sent last, processed last due to FIFO)
  if (changedBoxes.length > 0) {
    await env.TILE_QUEUE.send({
      boxId: "__finalize__",
      system_ids: [],
    } satisfies TileBuildMessage);
  }

  // Step 5: Save new plan and clear dirty flag
  await env.GBFS_KV.put(PLAN_BOXES, JSON.stringify(newPlan));
  await env.GBFS_KV.delete(PLAN_DIRTY);

  return {
    total_boxes: newPlan.length,
    changed_boxes: changedBoxes.length,
    total_systems: metas.length,
    changed: changedBoxes,
  };
}

// ── Plan diffing ─────────────────────────────────────────────────────

/**
 * Compare old and new plans, returning boxes that need rebuilding.
 *
 * A box is "changed" if:
 * - It's new (doesn't exist in old plan)
 * - Its system membership changed
 * - It was removed (old boxes not in new plan also need cleanup)
 *
 * For simplicity, if the number of boxes changed at all we rebuild
 * everything — box IDs are sequential so any insertion/removal
 * shifts all subsequent IDs.
 */
function diffPlans(
  oldPlan: MetaBoxAssignment[],
  newPlan: MetaBoxAssignment[],
): MetaBoxAssignment[] {
  // If box count changed, all boxes are potentially affected
  if (oldPlan.length !== newPlan.length) {
    return newPlan;
  }

  // Same count: compare per-box system membership
  const changed: MetaBoxAssignment[] = [];
  const oldMap = new Map<string, string[]>();
  for (const box of oldPlan) {
    oldMap.set(box.boxId, box.system_ids);
  }

  for (const box of newPlan) {
    const oldSystems = oldMap.get(box.boxId);
    if (!oldSystems || !arraysEqual(oldSystems, box.system_ids)) {
      changed.push(box);
    }
  }

  return changed;
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
