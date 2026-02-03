/**
 * Per-box tile builder for Cloudflare Workers.
 *
 * Handles messages from the TILE_QUEUE. Each message specifies one
 * box to build (boxId + list of system_ids). The builder:
 *   1. Loads station data for each system in the box from KV
 *   2. Extracts points and builds a KDBush tile (existing pure functions)
 *   3. Writes the binary tile to KV
 *
 * A special "__finalize__" message triggers box-index rebuild.
 *
 * Memory budget: ~5 systems × ~200KB JSON ≈ 1MB source + ~600KB tile output.
 * CPU budget: extractPoints + buildTile on ~6500 points ≈ 10-50ms.
 * Both well within Worker limits (128MB / 30s).
 */

import { extractPoints, buildTile, buildBoxIndex } from "../src/lib/geo-tile.js";
import type { BoxAssignment } from "../src/lib/box-assign.js";
import type { MetaBoxAssignment } from "../src/lib/box-assign-meta.js";
import type { SystemStationData, StationPoint } from "../src/types/gbfs.js";
import type { TileBuildMessage } from "./planner.js";

// ── Types ────────────────────────────────────────────────────────────

export interface TileBuilderEnv {
  GBFS_KV: KVNamespace;
}

// ── KV keys ──────────────────────────────────────────────────────────

const kvStationKey = (id: string) => `station:${id}`;
const kvTileKey = (key: string) => `tile:${key}`;
const KV_BOX_INDEX = "tile:box-index";
const PLAN_BOXES = "plan:boxes";

// ── Tile build handler ───────────────────────────────────────────────

/**
 * Build a single tile from a TILE_QUEUE message.
 *
 * If the message is the special "__finalize__" marker, rebuilds the
 * box-index instead.
 */
export async function handleTileBuildMessage(
  msg: TileBuildMessage,
  env: TileBuilderEnv,
): Promise<void> {
  if (msg.boxId === "__finalize__") {
    await rebuildBoxIndex(env);
    return;
  }

  await buildSingleTile(msg.boxId, msg.system_ids, env);
}

/**
 * Build one box's tile from its constituent systems.
 *
 * Loads each system's station data from KV, extracts geographic points,
 * builds a KDBush tile, and writes it to KV.
 */
export async function buildSingleTile(
  boxId: string,
  systemIds: string[],
  env: TileBuilderEnv,
): Promise<void> {
  const allPoints: StationPoint[] = [];

  // Load station data for each system in this box
  for (const systemId of systemIds) {
    const raw = await env.GBFS_KV.get(kvStationKey(systemId));
    if (!raw) continue; // System not yet fetched — skip

    const data = JSON.parse(raw) as SystemStationData;
    const points = extractPoints(data);
    allPoints.push(...points);
  }

  if (allPoints.length === 0) return;

  // Build the tile (pure function — KDBush + metadata serialization)
  const tileBuffer = buildTile(allPoints);

  // Write to KV as binary
  await env.GBFS_KV.put(kvTileKey(boxId), tileBuffer);
}

/**
 * Rebuild the box-index tile from the current plan.
 *
 * Reads plan:boxes from KV, constructs BoxAssignment-shaped objects
 * (the buildBoxIndex function needs boxId, center, bbox, points.length),
 * and writes the index tile to KV.
 */
export async function rebuildBoxIndex(env: TileBuilderEnv): Promise<void> {
  const planRaw = await env.GBFS_KV.get(PLAN_BOXES);
  if (!planRaw) return;

  const plan = JSON.parse(planRaw) as MetaBoxAssignment[];
  if (plan.length === 0) return;

  // Convert MetaBoxAssignment[] to the shape buildBoxIndex expects.
  // buildBoxIndex needs: boxId, center, bbox, points (only .length used),
  // and systems (for metadata).
  const boxes: BoxAssignment[] = plan.map((meta) => ({
    boxId: meta.boxId,
    center: meta.center,
    bbox: meta.bbox,
    systems: meta.system_ids,
    // buildBoxIndex only reads points.length for the `n` field.
    // Provide a correctly-sized but empty array.
    points: new Array(meta.point_count) as StationPoint[],
  }));

  const indexBuffer = buildBoxIndex(boxes);
  await env.GBFS_KV.put(KV_BOX_INDEX, indexBuffer);
}
