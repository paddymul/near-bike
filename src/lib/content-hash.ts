/**
 * Content hashing for change detection.
 *
 * Uses SHA-256 to fingerprint feed responses so we can skip writing
 * unchanged data. Node's built-in crypto module — no extra deps.
 */

import { createHash } from "node:crypto";

/**
 * Compute a SHA-256 hex digest of a string.
 */
export function sha256(content: string): string {
  return createHash("sha256").update(content, "utf-8").digest("hex");
}

/**
 * Check if content has changed by comparing hashes.
 * Returns true if different (or if previousHash is null/undefined).
 */
export function hasChanged(
  content: string,
  previousHash: string | null | undefined,
): { changed: boolean; hash: string } {
  const hash = sha256(content);
  if (!previousHash) return { changed: true, hash };
  return { changed: hash !== previousHash, hash };
}
