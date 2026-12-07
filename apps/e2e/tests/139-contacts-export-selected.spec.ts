import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("contacts list: Export in the selection bar downloads only the ticked contacts", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "ExportPick");
  const [sub] = await db`select agency_id from sub_accounts where id = ${subAccountId}`;
  const ids = { agency_id: sub!.agency_id as string, sub_account_id: subAccountId };
  for (const name of ["Anil Kumar", "Bina Shah", "Chitra Iyer"]) {
    const [first, last] = name.split(" ");
    await db`insert into contacts ${db({ ...ids, first_name: first!, last_name: last!, email: `${unique(first!.toLowerCase())}@gmail.com` })}`;
  }

  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("checkbox", { name: "Select Anil Kumar" }).check();
  await page.getByRole("checkbox", { name: "Select Chitra Iyer" }).check();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export", exact: true }).click()]);
  expect(download.suggestedFilename()).toMatch(/^exportpick.*-contacts-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = (await readFile((await download.path())!, "utf8")).replace(/^﻿/, "");
  const lines = csv.split("\r\n");
  expect(lines[0]).toContain("First name,Last name,Email");
  expect(lines.slice(1).map((l) => l.split(",")[0]).sort()).toEqual(["Anil", "Chitra"]);
  // The page stays on the list with the selection bar.
  await expect(page.getByText("2 selected")).toBeVisible();
});
