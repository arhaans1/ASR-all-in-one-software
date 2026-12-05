import { describe, expect, it } from "vitest";
import { finishedWaits, localizeUntil } from "../src/lib/workflow-activity";
import { zoneTime } from "../src/lib/zone-time";

describe("workflow activity", () => {
  it("shows a Wait's end in the account's time zone, not UTC", () => {
    expect(localizeUntil("Wait 1 hour (until 2026-12-05 11:04 UTC)", "Asia/Kolkata")).toBe("Wait 1 hour (until 5 Dec, 4:34 pm)");
    expect(localizeUntil("Send email", "Asia/Kolkata")).toBe("Send email");
  });

  it("marks a wait as over once the same run has a newer event", () => {
    const recent = [
      { id: "e3", kind: "completed", enrollmentId: "a" },
      { id: "e2", kind: "waiting", enrollmentId: "b" },
      { id: "e1", kind: "waiting", enrollmentId: "a" },
    ];
    expect([...finishedWaits(recent)]).toEqual(["e1"]);
  });

  it("formats in the account's time zone and falls back to India", () => {
    const at = "2026-12-05T07:58:00Z";
    expect(zoneTime(at, "Asia/Kolkata", { hour: "numeric", minute: "2-digit" })).toBe("1:28 pm");
    expect(zoneTime(at, null, { hour: "numeric", minute: "2-digit" })).toBe("1:28 pm");
    expect(zoneTime(at, "Europe/London", { hour: "numeric", minute: "2-digit" })).toBe("7:58 am");
  });
});
