import { expect, it } from "vitest";
import { formsScript } from "../src";

// The script is one long template string: a lost backslash would stop every pop-up and custom form. What Back does in a
// real browser is in apps/e2e/tests/358-popup-back.spec.ts.
it("the forms script parses", () => {
  expect(() => new Function(formsScript("https://crm.example.test"))).not.toThrow();
});
