import { STEP_TYPES, TRIGGER_TYPES } from "@asr/core/workflow-schema";
import { describe, expect, it } from "vitest";
import { ACTION_GROUPS, TRIGGER_GROUPS } from "@/app/s/[subAccountId]/automations/[workflowId]/step-catalog";

// The builder's "Add an action" and "Choose a trigger" panes: every step and trigger sits in exactly one category, so
// a new one can't be added to the schema and silently go missing from the panes.
describe("automation builder catalog", () => {
  it("lists every step type once (WhatsApp templates are part of Send WhatsApp message)", () => {
    const keys = ACTION_GROUPS.flatMap((g) => g.items.map((i) => i.key));
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual(Object.keys(STEP_TYPES).filter((k) => k !== "send_whatsapp_template").sort());
  });

  it("lists every trigger once", () => {
    const keys = TRIGGER_GROUPS.flatMap((g) => g.items.map((i) => i.key));
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual(Object.keys(TRIGGER_TYPES).sort());
  });
});
