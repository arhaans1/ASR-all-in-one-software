import { describe, expect, it } from "vitest";
import { checkExitGoals, checkTrigger, checkWorkflowSteps, STEP_EXAMPLES, STEP_TYPES, stepReference, TRIGGER_EXAMPLES } from "../src";

let n = 0;
const withIds = (s: Record<string, unknown>): Record<string, unknown> => ({
  ...s,
  id: `x${++n}`,
  ...(Array.isArray(s.yes) ? { yes: (s.yes as Record<string, unknown>[]).map(withIds) } : {}),
  ...(Array.isArray(s.no) ? { no: (s.no as Record<string, unknown>[]).map(withIds) } : {}),
});

describe("workflow step checks (MCP create_workflow)", () => {
  it("documents every step type, and every documented example is a valid step", () => {
    expect(Object.keys(STEP_EXAMPLES).sort()).toEqual(Object.keys(STEP_TYPES).sort());
    // send_email's example is the MCP shape (text + preheader), turned into a stored step by the tool.
    const examples = Object.values(STEP_EXAMPLES).filter((s) => s.type !== "send_email").map(withIds);
    const stored = checkWorkflowSteps(examples);
    expect(stored.map((s) => s.type)).toEqual(examples.map((s) => s.type));
    // Defaults are filled.
    expect(stored.find((s) => s.type === "send_whatsapp")).toMatchObject({ channel: "qr", template: "", params: [], urlButtons: [] });
    for (const t of Object.keys(STEP_TYPES)) expect(stepReference()).toContain(`${t} (`);
  });

  it("names the step, its type and the field", () => {
    expect(() => checkWorkflowSteps([{ id: "a", type: "wait", amount: 2, unit: "weeks" }])).toThrow(/Step 1 \(wait\) unit:/);
    expect(() => checkWorkflowSteps([{ id: "a", type: "add_tag", tag: "x" }, { id: "b", type: "send_whatsapp", channel: "api", template: "Bad Name" }])).toThrow(/Step 2 \(send_whatsapp\) template: Template names are lowercase/);
    expect(() => checkWorkflowSteps([{ id: "a", type: "send_sms", body: "hi" }])).toThrow(/Step 1: unknown step type "send_sms". Types: wait, /);
    expect(() => checkWorkflowSteps([{ id: "a", type: "if_else", condition: "has_tag", tag: "vip", yes: [{ id: "b", type: "add_tag" }], no: [] }])).toThrow(/Step 1 yes 1 \(add_tag\) tag:/);
    expect(() => checkWorkflowSteps([{ id: "a", type: "if_else", condition: "has_tag", tag: "vip", yes: [{ id: "b", type: "if_else", condition: "paid" }] }])).toThrow(/can't go inside another one/);
    // Several problems in one message.
    expect(() => checkWorkflowSteps([{ id: "a", type: "wait" }, { id: "b", type: "add_tag" }])).toThrow(/Step 1 \(wait\).*\| Step 2 \(add_tag\)/);
  });

  it("checks triggers and exit goals, filling the single-id key", () => {
    for (const t of TRIGGER_EXAMPLES) expect(checkTrigger(t).type).toBe(t.type);
    expect(checkTrigger({ type: "form_submitted", formIds: ["f1"] })).toMatchObject({ formId: null, formIds: ["f1"] });
    expect(() => checkTrigger({ type: "form_sent" })).toThrow(/Unknown trigger type "form_sent". Types: form_submitted/);
    expect(() => checkTrigger({ type: "tag_added" })).toThrow(/Trigger \(tag_added\) tag:/);
    expect(checkExitGoals([{ type: "replied" }, { type: "tag_added", tag: "buyer" }])).toHaveLength(2);
    expect(() => checkExitGoals([{ type: "bought" }])).toThrow(/Exit goal 1 \(bought\)/);
  });
});
