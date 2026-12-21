import { expect, test, type Page } from "@playwright/test";
import { newWorkspace } from "./helpers";

// docs/CONVERSATIONS.md "The Channels page".

/** Nothing on the page may be wider than the screen (no sideways page scroll). */
async function expectFits(page: Page, what: string) {
  const { scroll, width, widest } = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    let widest = "";
    let right = width;
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      const r = el.getBoundingClientRect();
      if (r.width && r.right > right) [right, widest] = [r.right, `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 80)}`];
    }
    return { scroll: document.documentElement.scrollWidth, width, widest };
  });
  expect(scroll, `${what} is ${scroll}px wide on a ${width}px screen (widest: ${widest})`).toBeLessThanOrEqual(width);
}

const tabs = (page: Page) => page.getByRole("tablist", { name: "Channels" });
const tab = (page: Page, name: RegExp) => tabs(page).getByRole("tab", { name });

test("Channels: one tab per kind of channel, kept in ?tab=, with status on each tab; fits at 1280px and 390px", async ({ page, browser }) => {
  const { email, subAccountId } = await newWorkspace(page, "ChanTabs");
  const url = `/s/${subAccountId}/conversations/channels`;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(url);

  // WhatsApp is open first; the other sections are on their own tabs.
  await expect(tabs(page).getByRole("tab")).toHaveCount(3);
  await expect(tab(page, /^WhatsApp/)).toHaveAttribute("aria-selected", "true");
  await expect(tab(page, /^Email/)).toHaveAttribute("aria-selected", "false");
  await expect(page.getByRole("tabpanel", { name: /WhatsApp/ }).getByText("WhatsApp Business API", { exact: true })).toBeVisible();
  await expect(page.getByText("Your own email (SMTP)")).toBeHidden();
  await expect(page.getByRole("button", { name: "Set up chat" })).toBeHidden();
  // Nothing connected yet: each tab says so to screen readers, and shows no count.
  await expect(tab(page, /^Email/)).toContainText("not connected");
  await expect(tab(page, /chat and AI/i)).toContainText("off");
  await expect(tabs(page).locator("[data-tab-count]")).toHaveCount(0);
  await expectFits(page, "Channels at 1280px");

  // A click shows only that section and puts it in the address.
  await tab(page, /^Email/).click();
  await expect(tab(page, /^Email/)).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/\?tab=email$/);
  await expect(page.getByText("Your own email (SMTP)")).toBeVisible();
  await expect(page.getByText("Two-way email (IMAP)")).toBeVisible();
  await expect(page.getByRole("link", { name: "Email sending settings" })).toBeVisible();
  await expect(page.getByText("WhatsApp Business API", { exact: true })).toBeHidden();
  await expectFits(page, "Channels → Email at 1280px");

  // The keyboard moves between tabs (arrows, Home, End) and opens them.
  await tab(page, /^Email/).press("ArrowRight");
  await expect(tab(page, /chat and AI/i)).toBeFocused();
  await expect(tab(page, /chat and AI/i)).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/\?tab=chat$/);
  await tab(page, /chat and AI/i).press("Home");
  await expect(tab(page, /^WhatsApp/)).toHaveAttribute("aria-selected", "true");
  await tab(page, /^WhatsApp/).press("End");
  await expect(tab(page, /chat and AI/i)).toHaveAttribute("aria-selected", "true");

  // The tab survives a reload, and a save on it (the page refreshes) stays on it; its count shows what's on.
  await page.reload();
  await expect(tab(page, /chat and AI/i)).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Set up chat" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill("Talk to us");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\?tab=chat$/);
  await expect(tab(page, /chat and AI/i)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Edit" }).first()).toBeVisible();
  await expect(tab(page, /chat and AI/i).locator("[data-tab-count]")).toHaveText("1");
  await expect(tab(page, /chat and AI/i)).toContainText("1 on");

  // A link straight to a tab, an old #section link, and an unknown tab (which opens WhatsApp).
  await page.goto(`${url}?tab=email`);
  await expect(tab(page, /^Email/)).toHaveAttribute("aria-selected", "true");
  await page.goto(`${url}#chat`);
  await expect(tab(page, /chat and AI/i)).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/\?tab=chat$/);
  await page.goto(`${url}?tab=nope`);
  await expect(tab(page, /^WhatsApp/)).toHaveAttribute("aria-selected", "true");

  // On a phone (390px): every tab fits or scrolls inside its own row, and no tab makes the page scroll sideways.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p = await phone.newPage();
  await p.goto("/login?method=password");
  await p.getByLabel("Email").fill(email);
  await p.getByLabel("Password").fill("e2e-password-1");
  await p.getByRole("button", { name: "Sign in" }).click();
  await p.waitForURL((u) => !u.pathname.startsWith("/login"));
  await p.goto(url);
  await expect(tab(p, /^WhatsApp/)).toHaveAttribute("aria-selected", "true");
  await expectFits(p, "Channels → WhatsApp at 390px");
  for (const [name, param, shows] of [
    [/^Email/, "email", "Your own email (SMTP)"],
    [/chat and AI/i, "chat", "AI replies"],
    [/^WhatsApp/, "whatsapp", "WhatsApp Business API"],
  ] as const) {
    await tab(p, name).tap();
    await expect(tab(p, name)).toHaveAttribute("aria-selected", "true");
    await expect(p).toHaveURL(new RegExp(`\\?tab=${param}$`));
    await expect(p.getByText(shows, { exact: true })).toBeVisible();
    await expectFits(p, `Channels → ${param} at 390px`);
  }
  await phone.close();
});
