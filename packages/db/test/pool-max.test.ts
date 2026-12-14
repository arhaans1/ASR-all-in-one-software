import { describe, expect, it } from "vitest";
import { DEFAULT_IDLE_TIMEOUT, DEFAULT_POOL_MAX, idleTimeout, poolMax } from "../src/client";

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

// Connections close after 2 minutes unused: long enough that a click after reading a page reuses one, short enough
// that a burst's instances give theirs back. DB_IDLE_TIMEOUT (5–600 s) changes it.
describe("idleTimeout", () => {
  it("defaults to 120 s and takes DB_IDLE_TIMEOUT between 5 and 600", () => {
    expect(DEFAULT_IDLE_TIMEOUT).toBe(120);
    expect(idleTimeout(undefined)).toBe(120);
    expect(idleTimeout("20")).toBe(20);
    expect(idleTimeout("5")).toBe(5);
    expect(idleTimeout("600")).toBe(600);
    for (const bad of ["", "0", "4", "601", "-1", "forever"]) expect(idleTimeout(bad)).toBe(120);
  });
});
