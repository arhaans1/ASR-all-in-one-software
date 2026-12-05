import { describe, expect, it } from "vitest";
import { oneByOne } from "../src/one-by-one";

describe("oneByOne", () => {
  it("runs the steps one after another (never two at once on a transaction) and keeps their order", async () => {
    const log: string[] = [];
    let running = 0;
    const step = (name: string, ms: number) => async () => {
      running++;
      expect(running).toBe(1);
      log.push(`start ${name}`);
      await new Promise((r) => setTimeout(r, ms));
      log.push(`end ${name}`);
      running--;
      return name;
    };
    const out = await oneByOne(step("a", 15), step("b", 1), () => Promise.resolve(3));
    expect(out).toEqual(["a", "b", 3]);
    expect(log).toEqual(["start a", "end a", "start b", "end b"]);
  });

  it("stops at the first failure, like awaiting the queries in turn", async () => {
    let ran = false;
    await expect(oneByOne(() => Promise.reject(new Error("boom")), async () => (ran = true))).rejects.toThrow("boom");
    expect(ran).toBe(false);
  });
});
