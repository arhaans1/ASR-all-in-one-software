import { describe, expect, it } from "vitest";
import { bottomTabs, hidesBottomTabs } from "../src/components/shell/bottom-tabs-model";
import type { NavSection } from "../src/components/shell/icons";
import { activeNavHref } from "../src/components/shell/nav-active";

const ID = "11111111-2222-4333-8444-555555555555";
const S = `/s/${ID}`;
const A = `/agency/${ID}`;
const hides = (address: string) => {
  const [path, query] = address.split("?");
  return hidesBottomTabs(path!, new URLSearchParams(query));
};

describe("the phone's bottom tabs", () => {
  const agency: NavSection[] = [
    { items: [{ href: A, label: "Client accounts", icon: "clients", exact: true }, { href: `${A}/board`, label: "My board", icon: "board" }, { href: `${A}/chat`, label: "Client Hub", icon: "conversations" }] },
    { items: [{ href: `${A}/meta-ads`, label: "Meta Ads", icon: "meta_ads" }, { href: `${A}/settings`, label: "Agency settings", icon: "settings" }] },
  ];
  const account: NavSection[] = [
    { items: [{ href: `${S}/other`, label: "Something new", icon: "opportunities" }, { href: `${S}/opportunities`, label: "Opportunities", icon: "opportunities" }, { href: `${S}/conversations`, label: "Conversations", icon: "conversations" }] },
    { items: [{ href: `${S}/team-chat`, label: "Team Chat", icon: "team_chat" }, { href: `${S}/reporting`, label: "Reporting", icon: "reporting" }, { href: `${S}/profile`, label: "Settings", icon: "settings", also: [`${S}/team`] }] },
  ];

  it("are the menu's own items, in the tabs' order", () => {
    expect(bottomTabs("agency", agency).map((t) => [t.label, t.href])).toEqual([["Hub", `${A}/chat`], ["Board", `${A}/board`], ["Clients", A], ["Meta Ads", `${A}/meta-ads`]]);
    expect(bottomTabs("account", account).map((t) => [t.label, t.href])).toEqual([["Inbox", `${S}/conversations`], ["Opportunities", `${S}/opportunities`], ["Reporting", `${S}/reporting`], ["Chat", `${S}/team-chat`]]);
  });

  it("leave out what the menu doesn't list, and locked items", () => {
    expect(bottomTabs("agency", [{ items: agency[0]!.items.slice(1, 2) }]).map((t) => t.label)).toEqual(["Board"]);
    const locked: NavSection[] = [{ items: [{ href: S, label: "Conversations", icon: "conversations", locked: true }, { href: `${S}/team-chat`, label: "Team Chat", icon: "team_chat", highlight: true }] }];
    expect(bottomTabs("account", locked).map((t) => t.label)).toEqual(["Chat"]);
    expect(bottomTabs("account", [])).toEqual([]);
  });

  it("the assigned agency team's Chat tab goes to the Client Hub, without Team Chat's count", () => {
    const [chat] = bottomTabs("account", [{ items: [{ href: `${A}/chat?c=${ID}`, label: "Client Hub", icon: "team_chat" }] }]);
    expect(chat).toEqual({ href: `${A}/chat?c=${ID}`, label: "Chat", icon: "team_chat" });
    // A self-managed account has no chat with the agency: its Client Hub link isn't a Chat tab (docs/COMM-HUB.md "Self-managed accounts").
    expect(bottomTabs("account", [{ items: [{ href: `${A}/chat?c=${ID}`, label: "Client Hub", icon: "clients" }] }])).toEqual([]);
  });

  it("light the most specific menu item, and the one being opened", () => {
    expect(activeNavHref(agency, `${A}/board`, null)).toBe(`${A}/board`);
    expect(activeNavHref(agency, `${A}/team`, null)).toBeNull();
    expect(activeNavHref(agency, `${A}/board`, `${A}/meta-ads`)).toBe(`${A}/meta-ads`);
    expect(activeNavHref(agency, `${A}/board`, "/account")).toBe(`${A}/board`);
    expect(activeNavHref(account, `${S}/team`, null)).toBe(`${S}/profile`);
    expect(activeNavHref(account, `${S}/team-chat`, null)).toBe(`${S}/team-chat`);
  });

  it("are gone in open chats, not in their lists", () => {
    for (const a of [`${A}/chat?c=${ID}`, `${A}/chat?c=${ID}&tab=projects`, `${A}/chat?team=internal`, `${S}/conversations?c=${ID}&f=open`, `${S}/team-chat`, `${S}/team-chat?topic=${ID}`, `${S}/team-chat?dm=${ID}`, `${S}/team-chat?tab=team&channel=${ID}`, `${S}/team-chat?tab=team&with=${ID}`]) expect(hides(a), a).toBe(true);
    for (const a of [`${A}/chat`, `${S}/conversations`, `${S}/conversations?f=unread`, `${S}/conversations/snippets`, `${S}/team-chat?view=messages`, `${S}/team-chat?view=calls`, `${S}/team-chat?tab=team`]) expect(hides(a), a).toBe(false);
  });

  it("are gone in full-screen editors and a contact's record, not in their lists and side pages", () => {
    for (const p of ["pages", "docs", "sheets", "forms", "automations", "contacts", "build", "broadcasts/templates"]) {
      expect(hides(`${S}/${p}/${ID}`), p).toBe(true);
      expect(hides(`${S}/${p}`), p).toBe(false);
    }
    expect(hides(`${S}/broadcasts/templates/new`)).toBe(true);
    expect(hides(`${S}/webinars/${ID}/live`)).toBe(true);
    for (const p of [`forms/${ID}/submissions`, `pages/${ID}/history`, `webinars/${ID}`, "contacts/companies", "dashboard"]) expect(hides(`${S}/${p}`), p).toBe(false);
  });
});
