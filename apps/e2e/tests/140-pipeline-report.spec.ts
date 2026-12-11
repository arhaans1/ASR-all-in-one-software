import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/REPORTING.md "Pipeline": deals reaching each stage, moving on, time in stage, open now, won and win rate.
test("Pipeline report: per-stage reached, moved on and conversion from the stage history, with pipeline tabs", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Pipes");
  const [p] = await db<{ id: string }[]>`insert into pipelines (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'IVF leads') returning id`;
  const stage = async (name: string, position: number) => {
    const [s] = await db<{ id: string }[]>`insert into pipeline_stages (agency_id, sub_account_id, pipeline_id, name, position)
      values (${agencyId}, ${subAccountId}, ${p!.id}, ${name}, ${position}) returning id`;
    return s!.id;
  };
  const fresh = await stage("Enquiry", 0);
  const booked = await stage("Consult booked", 1);
  const paid = await stage("Paid", 2);
  const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name) values (${agencyId}, ${subAccountId}, 'Meera') returning id`;
  const deal = async (title: string, value: number) => {
    const [o] = await db<{ id: string }[]>`insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value)
      values (${agencyId}, ${subAccountId}, ${p!.id}, ${fresh}, ${c!.id}, ${title}, ${value}) returning id`;
    return o!.id;
  };
  const a = await deal("Cycle 1", 150000);
  const b = await deal("Cycle 2", 90000);
  await deal("Cycle 3", 60000);
  await deal("Cycle 4", 60000);
  await db`update opportunities set stage_id = ${booked} where id in (${a}, ${b})`;
  await db`update opportunities set stage_id = ${paid} where id = ${a}`;
  await db`update opportunities set status = 'won' where id = ${a}`;

  await page.goto(`/s/${subAccountId}/reporting`);
  await page.locator("[data-pipeline-report-link]").click();
  await expect(page).toHaveURL(/\/reporting\/pipeline/);
  // The first pipeline that has deals opens first (the default Sales pipeline is empty); the tabs switch.
  await expect(page.getByRole("link", { name: "IVF leads" })).toHaveAttribute("aria-current", "page");
  await page.getByRole("link", { name: "Sales pipeline" }).click();
  await expect(page.getByRole("link", { name: "Sales pipeline" })).toHaveAttribute("aria-current", "page");
  await page.getByRole("link", { name: "IVF leads" }).click();
  await expect(page).toHaveURL(new RegExp(`pipeline=${p!.id}`));

  const row = (name: string) => page.locator(`[data-pipeline-stage="${name}"] td`);
  // Stage, reached, value, moved on, conversion, avg. time, open now, open value.
  await expect(row("Enquiry")).toHaveText(["Enquiry", "4", "₹3,60,000.00", "2", "50.0%", /day/, "2", "₹1,20,000.00"]);
  await expect(row("Consult booked")).toHaveText(["Consult booked", "2", "₹2,40,000.00", "1", "50.0%", /day/, "1", "₹90,000.00"]);
  await expect(row("Paid")).toHaveText(["Paid", "1", "₹1,50,000.00", "1", "100.0%", "—", "0", "₹0.00"]);
  const totals = page.locator("[data-pipeline-totals]");
  await expect(totals).toContainText("New deals4");
  await expect(totals).toContainText("Won1₹1,50,000.00");
  await expect(totals).toContainText("Win rate25.0%");
  await expect(totals).toContainText("Open deals now3");

  // The range tabs keep the pipeline.
  await page.getByRole("link", { name: "Last 7 days" }).click();
  await expect(page).toHaveURL(new RegExp(`days=7&pipeline=${p!.id}`));
  await expect(row("Enquiry").nth(1)).toHaveText("4");
});
