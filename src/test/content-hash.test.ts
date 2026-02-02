import { describe, it, expect } from "vitest";
import { sha256, hasChanged } from "../lib/content-hash.js";

describe("content-hash", () => {
  describe("sha256", () => {
    it("produces a 64-character hex string", () => {
      const hash = sha256("hello world");
      expect(hash).toHaveLength(64);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it("produces the same hash for the same input", () => {
      expect(sha256("test")).toBe(sha256("test"));
    });

    it("produces different hashes for different input", () => {
      expect(sha256("hello")).not.toBe(sha256("world"));
    });

    it("handles empty string", () => {
      const hash = sha256("");
      expect(hash).toHaveLength(64);
    });

    it("handles unicode content", () => {
      const hash = sha256("Châtelet — Hôtel de Ville 🚲");
      expect(hash).toHaveLength(64);
    });

    it("handles large content", () => {
      const content = "x".repeat(100_000);
      const hash = sha256(content);
      expect(hash).toHaveLength(64);
    });
  });

  describe("hasChanged", () => {
    it("returns changed=true when previousHash is null", () => {
      const result = hasChanged("content", null);
      expect(result.changed).toBe(true);
      expect(result.hash).toHaveLength(64);
    });

    it("returns changed=true when previousHash is undefined", () => {
      const result = hasChanged("content", undefined);
      expect(result.changed).toBe(true);
    });

    it("returns changed=false when content matches previous hash", () => {
      const { hash } = hasChanged("same content", null);
      const result = hasChanged("same content", hash);
      expect(result.changed).toBe(false);
      expect(result.hash).toBe(hash);
    });

    it("returns changed=true when content differs", () => {
      const { hash } = hasChanged("original", null);
      const result = hasChanged("modified", hash);
      expect(result.changed).toBe(true);
      expect(result.hash).not.toBe(hash);
    });
  });
});
