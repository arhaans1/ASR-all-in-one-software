import { Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { baileysRetryLine, describeRetryReceipt, deviceOf, RETRY_LOG_MAX, RetryLog } from "../src/retry-log";
import { baileysLogger } from "../src/sessions";

describe("retry diagnostics", () => {
  it("describes who asked without the number: kind of id and device", () => {
    expect(deviceOf("58287185756286@lid")).toBe("lid device 0");
    expect(deviceOf("58287185756286:15@lid")).toBe("lid device 15");
    expect(deviceOf("918928264659:3@s.whatsapp.net")).toBe("pn device 3");
    expect(deviceOf(undefined)).toBe("other");
    const receipt = describeRetryReceipt({
      tag: "receipt",
      attrs: { from: "58287185756286:8@lid", id: "3EB0A", type: "retry" },
      content: [{ tag: "retry", attrs: { count: "2", id: "3EB0A" } }, { tag: "list", attrs: {}, content: [{ tag: "item", attrs: { id: "3EB0B" } }] }],
    });
    expect(receipt).toEqual({ id: "3EB0A", detail: "from lid device 8, count 2, no keys, 2 messages" });
  });

  it("turns Baileys' retry log lines into steps (an unpatched fan-out is called out)", () => {
    expect(baileysRetryLine([{ participant: "5828@lid", sendToAll: true, shouldRecreateSession: false, injectedFromBundle: false }, "prepared session for retry resend"])).toEqual({
      step: "resend",
      detail: "to EVERY device of the chat as a new fan-out (unpatched Baileys), existing session",
    });
    expect(baileysRetryLine([{ participant: "5828:10@lid", sendToAll: false, shouldRecreateSession: true, recreateReason: "no session" }, "prepared session for retry resend"])?.detail).toBe(
      "to lid device 10 only, session recreated (no session)",
    );
    expect(baileysRetryLine([{ attrs: { id: "3EB0A" }, key: {} }, "will not send message again, as sent too many times"])).toEqual({ step: "skipped", id: "3EB0A", detail: "resend limit reached" });
    expect(baileysRetryLine([{ key: {}, ids: ["3EB0A"], trace: "Error: boom\n    at x" }, "error in sending message again"])).toEqual({ step: "error", id: "3EB0A", detail: "Error: boom" });
    expect(baileysRetryLine([{ jid: "x@lid", id: "3EB0A" }, "recv retry request, but message not available"])?.step).toBe("skipped");
    expect(baileysRetryLine([{}, "sending message to 2 devices"])).toBeNull();
    expect(baileysRetryLine(["just text"])).toBeNull();
  });

  it("keeps the newest events per channel, fills in the id Baileys' lines leave out, and forgets on logout", () => {
    const print = vi.fn();
    const log = new RetryLog(print, 3);
    log.add("a", "receipt", "ID1", "from lid device 0, count 1, no keys");
    log.add("a", "resend", undefined, "to lid device 0 only, existing session");
    log.add("b", "receipt", "ID2", "x");
    expect(log.list("a").map((e) => [e.step, e.id])).toEqual([["resend", "ID1"], ["receipt", "ID1"]]);
    expect(print).toHaveBeenCalledWith("retry ID1 resend: to lid device 0 only, existing session");
    for (let i = 0; i < 5; i++) log.add("a", "lookup", `L${i}`, "x");
    expect(log.list("a").map((e) => e.id)).toEqual(["L4", "L3", "L2"]);
    log.forget("a");
    expect(log.list("a")).toEqual([]);
    expect(log.list("b")).toHaveLength(1);
    expect(RETRY_LOG_MAX).toBeGreaterThan(50);
  });

  it("Baileys' logger: retry lines reach the diagnostics at any level, other debug lines are dropped", () => {
    const onRetry = vi.fn();
    const out: string[] = [];
    const sink = new Writable({ write: (chunk, _enc, done) => (out.push(String(chunk)), done()) });
    const logger = baileysLogger(onRetry, "warn", sink);
    logger.debug({ participant: "5828@lid", sendToAll: false, injectedFromBundle: true }, "prepared session for retry resend");
    logger.child({ class: "baileys" }).debug({ key: { participant: "5828@lid" }, ids: ["3EB0A"] }, "recv retry request");
    logger.debug({ x: 1 }, "some other debug line");
    logger.info({ x: 1 }, "some info line");
    logger.warn({ x: 1 }, "a warning");
    expect(onRetry.mock.calls).toEqual([
      ["resend", undefined, "to lid device 0 only, session from the receipt's keys"],
      ["accepted", "3EB0A", "from lid device 0"],
    ]);
    const printed = out.join("");
    expect(printed).toContain("a warning");
    expect(printed).not.toMatch(/some other debug line|some info line|prepared session|recv retry/);
  });
});
