import { describe, expect, it } from "vitest";
import { DEFAULT_POOL_MAX, poolMax } from "../src/client";

// docs/ARCHITECTURE.md "Database connections are few": each server instance holds at most 3 connections so a burst of
// instances stays under the pooler's 200 clients; DB_POOL_MAX (1–10) changes it.
describe("poolMax", () => {
  it("defaults to 3 and takes DB_POOL_MAX between 1 and 10", () => {
    expect(DEFAULT_POOL_MAX).toBe(3);
    expect(poolMax(undefined)).toBe(3);
    expect(poolMax("2")).toBe(2);
    expect(poolMax("10")).toBe(10);
    for (const bad of ["", "0", "11", "-1", "many"]) expect(poolMax(bad)).toBe(3);
  });
});
