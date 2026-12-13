import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// The room picks up the host's changes on a slow poll in tests (no Realtime): every 8 seconds.
const ROOM = { timeout: 20_000 };

test("live webinar host console: go live, chat and Q&A with an attendee, banner, offer, poll, handout, mute, end and an evergreen copy", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Live");
  await page.goto(`/s/${subAccountId}/webinars`);
  await page.getByRole("button", { name: "New webinar" }).first().click();
  await page.getByRole("dialog").getByLabel("Title").fill("Smile Live Night");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/webinars\/[0-9a-f-]{36}/);
  const webinarId = /webinars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const base = `/s/${subAccountId}/webinars/${webinarId}`;

  // Live, tomorrow at 7 pm, open for registration, with the host's YouTube live link. A channel page is refused.
  await page.getByLabel("Type").selectOption("live");
  await page.getByLabel("Registration", { exact: true }).selectOption("published");
  await page.getByLabel(/^YouTube live link/).fill("https://www.youtube.com/@smileclinic/live");
  await expect(page.getByText("That's your channel's page, not the stream.")).toBeVisible();
  await page.getByLabel(/^YouTube live link/).fill("https://www.youtube.com/live/aqz-KE-bpKQ");
  await page.getByRole("button", { name: "How do I get this link?" }).click();
  await expect(page.getByRole("dialog").getByText("Do it a day early.")).toBeVisible();
  await page.keyboard.press("Escape");
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  await page.getByLabel("Live session").fill(`${tomorrow}T19:00`);
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect.poll(async () => (await db`select kind, status, starts_at is not null s, video_url from webinars where id = ${webinarId}`)[0]).toMatchObject({ kind: "live", status: "published", s: true, video_url: "https://www.youtube.com/live/aqz-KE-bpKQ" });

  // Moments to push: an offer, a poll and a handout.
  await page.goto(`${base}?tab=moments`);
  await page.getByRole("button", { name: "Offer", exact: true }).click();
  await page.getByLabel("Headline").fill("Smile Makeover Program");
  await page.getByLabel("Button link").fill("https://example.com/join");
  await page.getByRole("button", { name: "Poll", exact: true }).click();
  await page.getByRole("button", { name: "Handout", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Care checklist");
  await page.getByLabel("Link", { exact: true }).fill("https://example.com/checklist.pdf");
  // Each moment's controls say which moment they belong to.
  await expect(page.getByRole("button", { name: 'Remove handout "Care checklist"' })).toBeVisible();
  await expect(page.getByLabel('Time of poll "Where are you watching from? (2 options, 60s)"')).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect.poll(async () => (await db`select jsonb_array_length(interactions) n from webinars where id = ${webinarId}`)[0]!.n).toBe(3);
  // CI's headless browser can't play YouTube; Vimeo's player counts a viewer as joined on arrival, so the room uses it from here.
  await db`update webinars set video_url = 'https://vimeo.com/76979871' where id = ${webinarId}`;

  // An attendee saves a seat and waits in the room.
  const v = await browser.newPage();
  await v.goto(`/w/${webinarId}`);
  await v.getByLabel("Your name").fill("Deepa Menon");
  await v.getByLabel("Email").fill(`${unique("deepa")}@gmail.com`);
  await v.getByLabel("WhatsApp number").fill("98450 77777");
  await v.getByRole("button", { name: /Save my seat/ }).click();
  await v.waitForURL(/\/w\/room\//);
  await expect(v.getByText("Keep this page open. It starts by itself.")).toBeVisible();

  // The host console: not live yet, one registered. Push buttons wait for Go live.
  await page.goto(`${base}/live`);
  await expect(page.getByText("Not live yet")).toBeVisible();
  await expect(page.getByText(/· 1 registered/)).toBeVisible();
  await expect(page.getByRole("button", { name: 'Show "Smile Makeover Program"' })).toBeDisabled();
  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.getByRole("button", { name: "End webinar" })).toBeVisible();
  await expect(page.getByText("Not live yet")).toHaveCount(0);

  // The room goes live by itself.
  await expect(v.getByText("LIVE", { exact: true })).toBeVisible(ROOM);

  // Chat: the attendee says hello; the host sees it and pins it; the room shows it pinned.
  await v.getByRole("button", { name: "Chat" }).click();
  await v.getByLabel("Message").fill("Hello from Bengaluru!");
  await v.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("button", { name: "Chat (1)" })).toBeVisible();
  await expect(page.getByText("Hello from Bengaluru!")).toBeVisible();
  await page.getByRole("button", { name: "Pin Deepa M's message" }).click();
  await expect(page.getByRole("button", { name: "Unpin Deepa M's message" })).toBeVisible();
  await expect(v.getByText("📌 Pinned · Deepa M")).toBeVisible(ROOM);

  // The host writes to everyone.
  await page.getByLabel("Host message").fill("Welcome, everyone!");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Welcome, everyone!")).toBeVisible();
  await expect(v.getByText("Welcome, everyone!")).toBeVisible(ROOM);

  // Q&A: a question, answered privately; only she sees the answer.
  await v.getByRole("button", { name: "Q&A" }).click();
  await v.getByLabel("Question").fill("Is there an EMI option?");
  await v.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByRole("button", { name: /^Q&A \(1\)/ }).click();
  await page.getByRole("button", { name: "Privately answer Deepa M's question" }).click();
  await expect(page.getByText(/Answering privately: “Is there an EMI option\?”/)).toBeVisible();
  await page.getByLabel("Host message").fill("Yes, 3 monthly instalments.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Yes, 3 monthly instalments.")).toBeVisible();
  await expect(page.getByText("(private)")).toBeVisible();
  await expect(v.getByText("Yes, 3 monthly instalments.")).toBeVisible(ROOM);

  // On screen: a banner, the offer, the poll and the handout.
  await page.getByLabel("Banner text").fill("Doors close in 10 minutes!");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(page.getByText("Showing: Doors close in 10 minutes!")).toBeVisible();
  await page.getByRole("button", { name: 'Show "Smile Makeover Program"' }).click();
  await expect(page.getByRole("button", { name: 'Hide "Smile Makeover Program"' })).toBeVisible();
  await page.getByRole("button", { name: 'Open the poll "Where are you watching from?"' }).click();
  await expect(page.getByRole("button", { name: 'Close the poll "Where are you watching from?"' })).toBeVisible();
  await page.getByRole("button", { name: 'Share "Care checklist"' }).click();
  await expect(page.getByText("Shared", { exact: true })).toBeVisible();

  await expect(v.getByText("Doors close in 10 minutes!")).toBeVisible(ROOM);
  await expect(v.getByRole("link", { name: "Enroll now" })).toHaveAttribute("href", "https://example.com/join");
  const poll = v.getByRole("dialog", { name: "Poll" });
  await expect(poll.getByText("Where are you watching from?")).toBeVisible();
  await poll.getByRole("button", { name: "India", exact: true }).click();
  await v.getByRole("button", { name: "Handouts" }).click();
  await expect(v.getByRole("link", { name: "Care checklist" })).toHaveAttribute("href", "https://example.com/checklist.pdf");
  // Her vote reaches the host's poll count.
  await expect(page.locator("li").filter({ hasText: /^India/ }).locator("span").last()).toHaveText("1", ROOM);

  // Mute: her next message is refused with a reason that fits; unmute from People lets her write again.
  await page.getByRole("button", { name: "Chat (2)" }).click();
  await page.getByRole("button", { name: "Mute Deepa M" }).click();
  await expect(page.getByText(/· muted/)).toBeVisible();
  await v.getByRole("button", { name: "Chat" }).click();
  await v.getByLabel("Message").fill("Can I bring my mother?");
  await v.getByRole("button", { name: "Send" }).click();
  await expect(v.getByText("You can't send messages in this webinar.")).toBeVisible();
  // What she typed stays, so she can send it later; a question gets the same reason in the Q&A panel.
  await expect(v.getByLabel("Message")).toHaveValue("Can I bring my mother?");
  await v.getByRole("button", { name: "Q&A" }).click();
  await v.getByLabel("Question").fill("Will the replay stay up?");
  await v.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(v.getByText("You can't send messages in this webinar.")).toBeVisible();
  await expect(v.getByLabel("Question")).toHaveValue("Will the replay stay up?");
  await page.getByRole("button", { name: "Unmute Deepa M" }).first().click();
  await expect(page.getByText(/· muted/)).toHaveCount(0);
  await v.getByRole("button", { name: "Chat" }).click();
  await v.getByLabel("Message").fill("Can I bring my mother?");
  await v.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Can I bring my mother?")).toBeVisible();

  // Hiding a message takes it out of the room.
  await page.getByRole("button", { name: "Hide Deepa M's message" }).last().click();
  await expect(page.getByRole("button", { name: "Show Deepa M's message" })).toBeVisible();
  await expect(v.getByText("Can I bring my mother?")).toHaveCount(0, ROOM);

  // End: the room turns into the replay; the console offers an evergreen copy, which opens as its own webinar.
  await page.getByRole("button", { name: "End webinar" }).click();
  await page.getByRole("dialog", { name: "End the webinar for everyone?" }).getByRole("button", { name: "End webinar" }).click();
  await expect(page.getByText("Ended", { exact: true })).toBeVisible();
  await expect(v.getByText("REPLAY", { exact: true })).toBeVisible(ROOM);
  await page.getByRole("button", { name: "Make an evergreen copy of this session" }).click();
  await page.waitForURL((u) => /webinars\/[0-9a-f-]{36}/.test(u.pathname) && !u.pathname.includes(webinarId));
  const copyId = /webinars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const [copy] = await db<{ kind: string; n: number }[]>`select kind, jsonb_array_length(interactions) n from webinars where id = ${copyId}`;
  expect(copy!.kind).toBe("evergreen");
  expect(copy!.n).toBeGreaterThan(3);
});
