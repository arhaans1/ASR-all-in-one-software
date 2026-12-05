import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { formatMoney } from "@asr/core";

const { DailyBars } = await import("../src/components/charts");
const money = (v: number) => formatMoney(v, "INR");
const render = (values: number[]) =>
  renderToStaticMarkup(createElement(DailyBars, { points: values.map((value, i) => ({ day: `2026-12-0${i + 1}`, value })), format: money, label: "Revenue per day" }));

describe("DailyBars", () => {
  it("shows no axis label when every day is zero (it used to say ₹0.01)", () => {
    const html = render([0, 0, 0]);
    expect(html).not.toContain(money(1));
    expect(html).toContain(`Revenue per day: ${money(0)} in total`);
  });

  it("labels the top of the axis with the highest day", () => {
    expect(render([0, 250000, 100000])).toContain(`>${money(250000)}</span>`);
  });
});
