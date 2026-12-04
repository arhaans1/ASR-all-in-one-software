import { describe, expect, it } from "vitest";
import { startSocialPublisher } from "../src/social";

const counts = (claimed: number) => ({ claimed, posted: claimed, waiting: 0, retrying: 0, failed: 0 });
const until = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe("social publisher loop", () => {
  it("publishes on start and every interval, keeps going while batches are full, and never overlaps", async () => {
    const results = [10, 10, 3, 0, 0, 0];
    let calls = 0;
    let running = 0;
    let overlapped = false;
    const publish = (async () => {
      calls++;
      running++;
      if (running > 1) overlapped = true;
      await new Promise((r) => setTimeout(r, 15));
      running--;
      return counts(results.shift() ?? 0);
    }) as never;
    const stop = startSocialPublisher({ db: {} as never, everyMs: 5, publish });
    await until(() => calls >= 5);
    stop();
    const after = calls;
    await new Promise((r) => setTimeout(r, 40));
    expect(overlapped).toBe(false);
    expect(calls - after).toBeLessThanOrEqual(1); // a pass already running may finish its batch
  });

  it("keeps running after a failed pass, and can be turned off", async () => {
    let calls = 0;
    const publish = (async () => {
      calls++;
      if (calls === 1) throw new Error("database is down");
      return counts(0);
    }) as never;
    const stop = startSocialPublisher({ db: {} as never, everyMs: 5, publish });
    await until(() => calls >= 3);
    stop();
    process.env.SOCIAL_PUBLISHER = "off";
    let offCalls = 0;
    const stopOff = startSocialPublisher({ db: {} as never, everyMs: 5, publish: (async () => (offCalls++, counts(0))) as never });
    await new Promise((r) => setTimeout(r, 30));
    stopOff();
    delete process.env.SOCIAL_PUBLISHER;
    expect(offCalls).toBe(0);
  });
});
