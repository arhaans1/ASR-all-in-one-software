import { expect, test, type Locator, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

async function newCourse(page: Page, subAccountId: string, name: string, lessons: string[]) {
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  for (const title of lessons) {
    await page.getByRole("button", { name: "Add lesson" }).first().click();
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel("Title").fill(title);
    await sheet.getByRole("button", { name: "Save lesson" }).click();
    await expect(sheet).toBeHidden();
  }
  return /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

const order = async (courseId: string) =>
  (
    await db<{ module: string; lessons: string[] | null }[]>`
      select m.title as module, array_remove(array_agg(l.title order by l.position), null) as lessons
      from course_modules m left join course_lessons l on l.module_id = m.id
      where m.course_id = ${courseId} group by m.id, m.title, m.position order by m.position`
  ).map((r) => [r.module, r.lessons ?? []]);

/** A mouse drag, in small steps so the drag starts and the list follows. */
async function mouseDrag(page: Page, from: Locator, to: Locator, below = false) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + 6, { steps: 3 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + (below ? b.height / 2 : -b.height / 4), { steps: 15 });
  await page.mouse.up();
}

/** A real finger drag (touch events through Chrome's DevTools protocol), as on a phone. */
async function touchDrag(page: Page, from: Locator, to: Locator) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const x = a.x + a.width / 2;
  const y = a.y + a.height / 2;
  const ty = b.y + b.height / 2 - b.height / 4;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let i = 1; i <= 20; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + ((ty - y) * i) / 20 }] });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

// The course builder (docs/COURSES.md "Course builder"): drag and drop on desktop and phone, lessons into another
// module, collapse and expand, the lesson type icon, duplicate, and import a lesson from another course.
test("course builder: drag and drop, collapse, duplicate and import lessons", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Builder");
  await newCourse(page, subAccountId, "Stretching", ["Warm up"]);
  const courseId = await newCourse(page, subAccountId, "Yoga", ["Breathing", "Posture", "Flow"]);
  const first = await page.getByLabel("Module name").first().inputValue();
  await page.getByRole("button", { name: "Add module" }).click();
  await expect(page.getByLabel("Module name")).toHaveCount(2);
  await page.getByLabel("Module name").nth(1).fill("Week 2");
  await page.getByLabel("Module name").nth(1).blur();
  await expect.poll(() => order(courseId)).toEqual([[first, ["Breathing", "Posture", "Flow"]], ["Week 2", []]]);
  await page.reload();

  // The lesson type shows as an icon.
  await expect(page.locator('[data-lesson="Breathing"]').getByRole("img", { name: "Text lesson" })).toBeVisible();

  // Desktop: drag Flow to the top, then Posture into the empty Week 2.
  await mouseDrag(page, page.getByRole("button", { name: "Drag Flow" }), page.getByRole("button", { name: "Drag Breathing" }));
  await expect.poll(() => order(courseId)).toEqual([[first, ["Flow", "Breathing", "Posture"]], ["Week 2", []]]);
  await mouseDrag(page, page.getByRole("button", { name: "Drag Posture" }), page.getByText("No lessons yet. Add one, or drag one here."));
  await expect.poll(() => order(courseId)).toEqual([[first, ["Flow", "Breathing"]], ["Week 2", ["Posture"]]]);

  // Collapse a module: its lessons hide, and it stays collapsed after a reload.
  await page.getByRole("button", { name: `Collapse ${first}` }).click();
  await expect(page.locator('[data-lesson="Flow"]')).toHaveCount(0);
  await expect(page.locator(`[data-module="${first}"]`).getByText("2 lessons")).toBeVisible();
  await page.reload();
  await expect(page.locator('[data-lesson="Flow"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Expand all" }).click();
  await expect(page.locator('[data-lesson="Flow"]')).toBeVisible();

  // Duplicate: a copy right below.
  await page.getByRole("button", { name: "Duplicate Flow" }).click();
  await expect.poll(() => order(courseId)).toEqual([[first, ["Flow", "Flow (copy)", "Breathing"]], ["Week 2", ["Posture"]]]);

  // Import a lesson from the other course into Week 2.
  await page.getByRole("button", { name: "Import a lesson into Week 2" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Lesson to import").selectOption({ label: `${first} · Warm up` });
  await dialog.getByRole("button", { name: "Import" }).click();
  await expect(page.getByText("Lesson imported into “Week 2”.")).toBeVisible();
  await expect.poll(() => order(courseId)).toEqual([[first, ["Flow", "Flow (copy)", "Breathing"]], ["Week 2", ["Posture", "Warm up"]]]);

  // Phone: drag Week 2 above the first module with a finger.
  const phone = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const p = await phone.newPage();
  await p.goto(`/s/${subAccountId}/learning/courses/${courseId}`);
  await touchDrag(p, p.getByRole("button", { name: "Drag Week 2" }), p.getByRole("button", { name: `Drag ${first}` }));
  await expect.poll(() => order(courseId)).toEqual([["Week 2", ["Posture", "Warm up"]], [first, ["Flow", "Flow (copy)", "Breathing"]]]);
  // And a lesson within a module (scrolled into view first, as a person would).
  await p.getByRole("button", { name: "Drag Breathing" }).scrollIntoViewIfNeeded();
  await touchDrag(p, p.getByRole("button", { name: "Drag Breathing" }), p.getByRole("button", { name: "Drag Flow", exact: true }));
  await expect.poll(() => order(courseId)).toEqual([["Week 2", ["Posture", "Warm up"]], [first, ["Breathing", "Flow", "Flow (copy)"]]]);
  await phone.close();
});
