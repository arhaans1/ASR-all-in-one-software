import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("contacts list: clicking a column header sorts the table, again reverses it, and the sort is remembered", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "SortPick");
  const [sub] = await db`select agency_id from sub_accounts where id = ${subAccountId}`;
  const ids = { agency_id: sub!.agency_id as string, sub_account_id: subAccountId };
  // Added oldest to newest: Bina, Anil, Chitra.
  for (const [i, name] of ["Bina Shah", "Anil Kumar", "Chitra Iyer"].entries()) {
    const [first, last] = name.split(" ");
    await db`insert into contacts ${db({ ...ids, first_name: first!, last_name: last!, email: `${unique(first!.toLowerCase())}@gmail.com`, created_at: new Date(Date.UTC(2026, 11, 1 + i)) })}`;
  }
  const order = async () => (await page.getByRole("checkbox", { name: /^Select (?!all)/ }).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")!.slice(7))));

  await page.goto(`/s/${subAccountId}/contacts`);
  await expect.poll(order).toEqual(["Chitra Iyer", "Anil Kumar", "Bina Shah"]);

  await page.getByRole("button", { name: "Name", exact: true }).click();
  await expect.poll(order).toEqual(["Anil Kumar", "Bina Shah", "Chitra Iyer"]);
  await expect(page.getByRole("columnheader", { name: "Name" })).toHaveAttribute("aria-sort", "ascending");

  await page.getByRole("button", { name: "Name", exact: true }).click();
  await expect.poll(order).toEqual(["Chitra Iyer", "Bina Shah", "Anil Kumar"]);

  // Remembered on the next visit; "Added" goes back to newest first, then oldest first.
  await page.reload();
  await expect.poll(order).toEqual(["Chitra Iyer", "Bina Shah", "Anil Kumar"]);
  await page.getByRole("button", { name: "Added", exact: true }).click();
  await expect.poll(order).toEqual(["Chitra Iyer", "Anil Kumar", "Bina Shah"]);
  await page.getByRole("button", { name: "Added", exact: true }).click();
  await expect.poll(order).toEqual(["Bina Shah", "Anil Kumar", "Chitra Iyer"]);
});
