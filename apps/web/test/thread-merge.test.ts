import { describe, expect, it } from "vitest";
import { mergeThread, pageCaughtUp } from "@/app/s/[subAccountId]/conversations/thread-merge";

const msg = (id: string, at: string, status = "sent") => ({ id, createdAt: new Date(at), status });

describe("mergeThread (a sent message shows in the thread at once)", () => {
  it("shows what Send returned when the page still has no messages", () => {
    const sent = [msg("a", "2026-12-13T10:00:00Z")];
    expect(mergeThread([], sent).map((m) => m.id)).toEqual(["a"]);
  });

  it("keeps the page's list as it is when nothing was sent", () => {
    const page = [msg("a", "2026-12-13T10:00:00Z")];
    expect(mergeThread(page, [])).toBe(page);
  });

  it("adds the new message after the older ones, once", () => {
    const page = [msg("a", "2026-12-13T09:00:00Z")];
    const sent = [msg("a", "2026-12-13T09:00:00Z"), msg("b", "2026-12-13T10:00:00Z")];
    expect(mergeThread(page, sent).map((m) => m.id)).toEqual(["a", "b"]);
  });

  it("uses the refreshed page's copy once it has caught up (e.g. delivered later)", () => {
    const sent = [msg("a", "2026-12-13T09:00:00Z", "queued")];
    const page = [msg("a", "2026-12-13T09:00:00Z", "delivered"), msg("c", "2026-12-13T11:00:00Z")];
    const out = mergeThread(page, sent);
    expect(out.map((m) => [m.id, m.status])).toEqual([["a", "delivered"], ["c", "sent"]]);
  });

  it("accepts dates as strings", () => {
    const out = mergeThread([{ id: "x", createdAt: "2026-12-13T12:00:00Z" }], [{ id: "y", createdAt: "2026-12-13T08:00:00Z" }]);
    expect(out.map((m) => m.id)).toEqual(["y", "x"]);
  });
});

describe("pageCaughtUp (the sent copy is dropped once the page has it)", () => {
  it("is false while the page doesn't have the newest sent message yet", () => {
    const sent = [msg("a", "2026-12-13T09:00:00Z"), msg("b", "2026-12-13T10:00:00Z")];
    expect(pageCaughtUp([msg("a", "2026-12-13T09:00:00Z")], sent)).toBe(false);
  });

  it("is true once the page has it, so a message deleted afterwards isn't brought back", () => {
    const sent = [msg("a", "2026-12-13T09:00:00Z"), msg("b", "2026-12-13T10:00:00Z")];
    expect(pageCaughtUp([msg("a", "2026-12-13T09:00:00Z"), msg("b", "2026-12-13T10:00:00Z")], sent)).toBe(true);
  });

  it("is true when nothing was sent", () => {
    expect(pageCaughtUp([], [])).toBe(true);
  });
});
