import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Only bound by the card, never called.
vi.mock("@/app/s/[subAccountId]/calendars/actions", () => ({ disconnectCalendarSyncAction: async () => ({}) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: () => undefined, refresh: () => undefined }) }));

const { CalendarSyncCard } = await import("../src/components/calendar-sync-card");
type Props = ComponentProps<typeof CalendarSyncCard>;

const render = (over: Partial<Props> = {}) =>
  renderToStaticMarkup(
    createElement(CalendarSyncCard, { subAccountId: "sub", calendarId: "cal", connection: null, hosts: [], team: false, viewerId: "u1", switchedOn: true, ...over }),
  );
/** No link or button that starts connecting this booking calendar. */
const expectNoConnect = (html: string) => {
  expect(html).not.toContain("data-connect");
  expect(html).not.toContain("/api/calendar-oauth/");
};

describe("a booking calendar's sync card", () => {
  it("shows which hosts have connected and links to My profile → Calendar, with nothing to connect here", () => {
    const html = render({
      team: true,
      hosts: [
        { userId: "u1", name: "Asha Rao", provider: "google" },
        { userId: "u2", name: "Ravi Shah", provider: "microsoft" },
        { userId: "u3", name: "Meera Iyer", provider: null },
      ],
    });
    const rows = html.split("<li").slice(1).map((r) => r.replace(/^[^>]*>/, "").replace(/<[^>]+>/g, ""));
    expect(rows[0]).toMatch(/^Asha Rao \(you\)Google Calendar connected/);
    expect(rows[1]).toMatch(/^Ravi Shah(Outlook|Microsoft).* connected/);
    expect(rows[2]).toMatch(/^Meera IyerNot connected yet/);
    expect(html).toContain('href="/account/calendar"');
    expect(html).not.toContain("Disconnect");
    expectNoConnect(html);
  });

  it("keeps an older connection of the calendar itself, with its account and Disconnect", () => {
    const connection = { provider: "google", accountEmail: "clinic@example.com", lastError: "Google returned 401.", lastSyncedAt: null, createdAt: new Date() } as Props["connection"];
    const html = render({ connection, hosts: [{ userId: "u1", name: "Asha Rao", provider: null }] });
    for (const text of ["clinic@example.com", "Needs attention", "Last problem: Google returned 401. If", "Disconnect</", "Not connected yet"]) expect(html).toContain(text);
    expectNoConnect(html);
  });

  it("asks for a host or team first, and says when sync is off", () => {
    expect(render()).toContain("Choose a host");
    expect(render({ team: true })).toContain("Add team members");
    const off = render({ switchedOn: false });
    expect(off).toContain("switched on yet");
    expect(off).not.toContain('href="/account/calendar"');
    expectNoConnect(off);
  });
});
