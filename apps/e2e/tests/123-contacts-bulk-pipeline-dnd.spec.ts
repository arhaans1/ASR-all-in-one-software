import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

test("contacts list: Add to pipeline makes a deal per ticked contact; Do not disturb turns on and off in bulk", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BulkMore");
  const [sub] = await db`select agency_id from sub_accounts where id = ${subAccountId}`;
  const ids = { agency_id: sub!.agency_id as string, sub_account_id: subAccountId };
  const [pipeline] = await db<{ id: string }[]>`insert into pipelines ${db({ ...ids, name: "Clinic leads" })} returning id`;
  await db`insert into pipeline_stages ${db({ ...ids, pipeline_id: pipeline!.id, name: "New", position: 0 })}`;
  const [booked] = await db<{ id: string }[]>`insert into pipeline_stages ${db({ ...ids, pipeline_id: pipeline!.id, name: "Booked", position: 1 })} returning id`;
  const tag = unique("bulk");
  const people = ["Anil Kumar", "Bina Shah", "Chitra Iyer"];
  for (const name of people) {
    const [first, last] = name.split(" ");
    await db`insert into contacts ${db({ ...ids, first_name: first!, last_name: last!, email: `${unique(first!.toLowerCase())}@gmail.com`, tags: [tag] })}`;
  }

  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("checkbox", { name: "Select Anil Kumar" }).check();
  await page.getByRole("checkbox", { name: "Select Bina Shah" }).check();

  // Add to pipeline: one deal each, in the chosen stage.
  await page.getByRole("button", { name: "Add to pipeline" }).click();
  const pick = page.getByRole("dialog", { name: "Add 2 contacts to a pipeline" });
  await pick.getByRole("combobox").selectOption({ label: "Clinic leads · Booked" });
  await pick.getByRole("button", { name: "Add deals" }).click();
  await expect(page.getByText("Added 2 deals.")).toBeVisible();
  const deals = await db`select title, stage_id, status from opportunities where pipeline_id = ${pipeline!.id} order by title`;
  expect(deals.map((d) => [d.title, d.stage_id, d.status])).toEqual([
    ["Anil Kumar", booked!.id, "open"],
    ["Bina Shah", booked!.id, "open"],
  ]);

  // Everyone on the page: Anil and Bina already have an open deal there, so only Chitra gets one.
  await page.getByRole("checkbox", { name: "Select all on this page" }).check();
  await page.getByRole("button", { name: "Add to pipeline" }).click();
  const pickAll = page.getByRole("dialog", { name: "Add 3 contacts to a pipeline" });
  await pickAll.getByRole("combobox").selectOption({ label: "Clinic leads · Booked" });
  await pickAll.getByRole("button", { name: "Add deals" }).click();
  await expect(page.getByText("Added 1 deal. 2 contacts with an open deal in that pipeline were skipped.")).toBeVisible();

  // Do not disturb on for WhatsApp, for all three.
  await page.getByRole("checkbox", { name: "Select all on this page" }).check();
  await page.getByRole("button", { name: "Do not disturb" }).click();
  const dnd = page.getByRole("dialog", { name: "Do not disturb for 3 contacts" });
  await dnd.getByRole("combobox").selectOption({ label: "Turn on for WhatsApp" });
  await dnd.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Do not disturb turned on for 3 contacts.")).toBeVisible();
  await eventually(async () => {
    const rows = await db`select dnd_channels from contacts where sub_account_id = ${subAccountId}`;
    return rows.length === 3 && rows.every((r) => (r.dnd_channels as string[]).join() === "whatsapp") ? rows : undefined;
  }, "WhatsApp Do not disturb on everyone");

  // Off again for one: the change is noted on the contact.
  await page.getByRole("checkbox", { name: "Select Bina Shah" }).check();
  await page.getByRole("button", { name: "Do not disturb" }).click();
  await page.getByRole("dialog", { name: "Do not disturb for 1 contact" }).getByRole("combobox").selectOption({ label: "Turn off for email and WhatsApp" });
  await page.getByRole("dialog", { name: "Do not disturb for 1 contact" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Do not disturb turned off for 1 contact.")).toBeVisible();
  const [bina] = await db`select id, dnd_channels from contacts where sub_account_id = ${subAccountId} and first_name = 'Bina'`;
  expect(bina!.dnd_channels).toEqual([]);
  await page.goto(`/s/${subAccountId}/contacts/${bina!.id}`);
  await expect(page.getByText("Do not disturb turned off for WhatsApp.").first()).toBeVisible();
});
