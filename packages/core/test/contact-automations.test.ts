import { describe, expect, it } from "vitest";
import { nextStepOf, shownNextRun } from "../src/contact-automations";
import type { WorkflowStep } from "../src/workflow-schema";

// The contact page's Automations card: which step an active run does next, past the jumps at the end of a branch.
const steps = [
  { id: "a", type: "add_tag", tag: "Lead" },
  { id: "b", type: "wait", amount: 2, unit: "days" },
  { id: "c", type: "if_else", condition: "has_tag", tag: "VIP", field: "", value: "", yes: [{ id: "d", type: "add_tag", tag: "Gold" }], branches: [], no: [{ id: "e", type: "remove_tag", tag: "Gold" }] },
  { id: "f", type: "wait", amount: 1, unit: "hours" },
] as unknown as WorkflowStep[];

describe("nextStepOf", () => {
  it("names the next step and its place among the steps", () => {
    expect(nextStepOf(steps, 0)).toEqual({ label: "Add tag “Lead”", step: 1, total: 6 });
    expect(nextStepOf(steps, 1)).toEqual({ label: "Wait 2 days", step: 2, total: 6 });
    expect(nextStepOf(steps, 2)).toMatchObject({ label: "If / else check", step: 3 });
  });

  it("follows the jump at the end of the yes branch to the step after the If / else", () => {
    // Program: 0 add_tag, 1 wait, 2 if, 3 d, 4 goto 6, 5 e, 6 wait 1 hour.
    expect(nextStepOf(steps, 4)).toEqual({ label: "Wait 1 hour", step: 6, total: 6 });
    expect(nextStepOf(steps, 5)).toEqual({ label: "Remove tag “Gold”", step: 5, total: 6 });
  });

  it("is null past the last step", () => {
    expect(nextStepOf(steps, 7)).toBeNull();
    expect(nextStepOf([], 0)).toBeNull();
  });
});

describe("shownNextRun", () => {
  const at = (before: string, due: string) => shownNextRun([{ id: "w", type: before, amount: 1, unit: "hours" }, { id: "t", type: "add_tag", tag: "x" }] as unknown as WorkflowStep[], 1, new Date(due)).toISOString();

  it("gives the set moment, not the runner's 5 seconds before it", () => {
    expect(at("wait_event", "2027-01-05T03:29:55.000Z")).toBe("2027-01-05T03:30:00.000Z");
    expect(at("wait_window", "2027-01-05T03:29:55.000Z")).toBe("2027-01-05T03:30:00.000Z");
    expect(at("drip", "2027-01-05T03:29:57.120Z")).toBe("2027-01-05T03:30:02.120Z");
    expect(at("add_tag", "2027-01-05T03:29:55.000Z")).toBe("2027-01-05T03:30:00.000Z"); // held for the time window
  });

  it("leaves a plain Wait and a step that's due as they are", () => {
    expect(at("wait", "2027-01-05T03:29:57.120Z")).toBe("2027-01-05T03:29:57.120Z");
    expect(at("add_tag", "2027-01-05T03:29:57.120Z")).toBe("2027-01-05T03:29:57.120Z");
  });
});
