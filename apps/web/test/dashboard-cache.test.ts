import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetDashboards, rememberDashboard } from "../src/lib/dashboard-cache";

const A = "11111111-2222-4333-8444-555555555555";
const B = "22222222-2222-4333-8444-555555555555";
let reads = 0;
const read = async () => ++reads;

describe("the Dashboard's short cache", () => {
  beforeEach(() => {
    reads = 0;
    vi.useFakeTimers();
    forgetDashboards(`/s/${A}`);
    forgetDashboards(`/s/${B}`);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("keeps a read for 30 seconds, for that person, account and range only", async () => {
    expect(await rememberDashboard(A, ["ann", 30], read)).toBe(1);
    expect(await rememberDashboard(A, ["ann", 30], read)).toBe(1);
    expect(await rememberDashboard(A, ["ben", 30], read)).toBe(2);
    expect(await rememberDashboard(A, ["ann", 7], read)).toBe(3);
    expect(await rememberDashboard(B, ["ann", 30], read)).toBe(4);
    vi.advanceTimersByTime(30_001);
    expect(await rememberDashboard(A, ["ann", 30], read)).toBe(5);
  });

  it("an action in the account forgets it for everyone there, and no other account", async () => {
    await rememberDashboard(A, ["ann"], read);
    await rememberDashboard(B, ["ann"], read);
    forgetDashboards(`/s/${A}/contacts?q=x`);
    expect(await rememberDashboard(A, ["ann"], read)).toBe(3);
    expect(await rememberDashboard(B, ["ann"], read)).toBe(2);
    forgetDashboards("/agency/x");
    forgetDashboards(null);
    expect(await rememberDashboard(A, ["ann"], read)).toBe(3);
  });

  it("doesn't keep a read that a change overtook, or a failed one", async () => {
    await rememberDashboard(A, ["ann"], async () => {
      forgetDashboards(`/s/${A}/contacts`);
      return read();
    });
    expect(await rememberDashboard(A, ["ann"], read)).toBe(2);
    await expect(rememberDashboard(A, ["ben"], () => Promise.reject(new Error("busy")))).rejects.toThrow("busy");
    expect(await rememberDashboard(A, ["ben"], read)).toBe(3);
  });

  it("DASHBOARD_CACHE_SECONDS=0 turns it off", async () => {
    vi.stubEnv("DASHBOARD_CACHE_SECONDS", "0");
    await rememberDashboard(A, ["ann"], read);
    expect(await rememberDashboard(A, ["ann"], read)).toBe(2);
  });
});
