"use client";

import { Building2, Check, ChevronsUpDown, CircleHelp, LayoutGrid, Lock, LogOut, Search, ShieldCheck, UserRound } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useState } from "react";
import { Avatar } from "../ui/display";
import type { ThemeChoice } from "@/lib/theme";
import { DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator } from "../ui/overlay";
import { InstallAppDialog, InstallAppMenuItem } from "./install-app";
import { ThemeMenuItems } from "./theme-menu";
import { accountHome } from "@/lib/account-home";

export type SwitcherData = {
  current: { name: string; subtitle: string; logoUrl?: string | null; logoUrlDark?: string | null };
  currentHref?: string;
  /** The "All workspaces" / "All accounts" link for their level; none for someone with a single client account. */
  home: { href: string; label: string } | null;
  /** They only work in client accounts: one flat list of their accounts, no agency names or wording. */
  accountOnly: boolean;
  agencies: { id: string; name: string; role?: "owner" | "staff" | "support"; visitEndsAt?: Date }[];
  subAccounts: { id: string; name: string; agencyId?: string; agencyName: string }[];
  /** Client accounts left out of the list (there are many): found with the search on the `home` page. */
  moreAccounts?: number;
};

const timeIn = (d: Date) => new Date(d).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

/** Client accounts grouped under their agency, the current agency's first (GHL-style switcher). */
function groupByAgency(subs: SwitcherData["subAccounts"], currentHref?: string) {
  const groups = new Map<string, { name: string; subs: SwitcherData["subAccounts"] }>();
  for (const s of subs) {
    const key = s.agencyId ?? s.agencyName;
    const g = groups.get(key) ?? { name: s.agencyName, subs: [] };
    g.subs.push(s);
    groups.set(key, g);
  }
  const list = [...groups.entries()];
  const here = list.findIndex(([key, g]) => currentHref === `/agency/${key}` || g.subs.some((s) => currentHref === `/s/${s.id}`));
  if (here > 0) list.unshift(...list.splice(here, 1));
  return list.map(([key, g]) => ({ key, ...g }));
}

/** The block at the top of the sidebar: current workspace, click to switch. */
export function WorkspaceSwitcher({ data }: { data: SwitcherData }) {
  const { current } = data;
  return (
    <DropdownMenu
      align="start"
      className="max-h-[70vh] w-64 overflow-y-auto"
      trigger={
        <button title={current.name} className="flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left hover:bg-surface-muted">
          {current.logoUrl ? (
            // The dark-mode logo when one is uploaded; else the logo on a white tile in dark mode (globals.css [data-logo]).
            <>
              <img src={current.logoUrl} alt="" data-logo={current.logoUrlDark ? "light" : "only"} className="size-8 shrink-0 rounded-md object-contain" />
              {current.logoUrlDark ? <img src={current.logoUrlDark} alt="" data-logo="dark" className="size-8 shrink-0 rounded-md object-contain" /> : null}
            </>
          ) : current.logoUrlDark ? (
            <img src={current.logoUrlDark} alt="" className="size-8 shrink-0 rounded-md object-contain" />
          ) : (
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-brand text-sm font-semibold text-on-brand">
              {current.name.slice(0, 1).toUpperCase()}
            </span>
          )}
          <span className="min-w-0 flex-1">
            {/* Long account names wrap onto a second line in the sidebar instead of being cut off. */}
            <span className="block truncate text-sm leading-snug font-semibold text-ink lg:line-clamp-2 lg:whitespace-normal lg:break-words">{current.name}</span>
            <span className="block truncate text-xs text-muted">{current.subtitle}</span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-subtle" />
        </button>
      }
    >
      {data.home ? (
        <DropdownItem asChild>
          <Link href={data.home.href}>
            <LayoutGrid /> {data.home.label}
          </Link>
        </DropdownItem>
      ) : null}
      {data.agencies.length ? (
        <>
          {data.home ? <DropdownSeparator /> : null}
          <DropdownLabel>Agencies</DropdownLabel>
          {data.agencies.map((a) => (
            <DropdownItem key={a.id} asChild>
              <Link href={`/agency/${a.id}`}>
                <Building2 />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{a.name}</span>
                  {a.role === "support" && a.visitEndsAt ? <span className="block truncate text-xs text-muted">Support visit · ends {timeIn(a.visitEndsAt)}</span> : null}
                </span>
                {data.currentHref === `/agency/${a.id}` ? <Check className="!text-brand" /> : null}
              </Link>
            </DropdownItem>
          ))}
        </>
      ) : null}
      {(data.accountOnly ? [{ key: "mine", name: "", subs: data.subAccounts }] : groupByAgency(data.subAccounts, data.currentHref)).map((g, i, all) => (
        <div key={g.key}>
          {data.home || data.agencies.length || i > 0 ? <DropdownSeparator /> : null}
          <DropdownLabel>{data.accountOnly ? (data.subAccounts.length > 1 ? "Your accounts" : "Your account") : all.length > 1 ? g.name : "Client accounts"}</DropdownLabel>
          {g.subs.map((s) => (
            <DropdownItem key={s.id} asChild>
              <Link href={accountHome(s.id)}>
                <span className="flex size-4 items-center justify-center rounded bg-surface-muted text-[10px] font-semibold text-muted">
                  {s.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                {data.currentHref === `/s/${s.id}` ? <Check className="!text-brand" /> : null}
              </Link>
            </DropdownItem>
          ))}
        </div>
      ))}
      {data.moreAccounts && data.home ? (
        <DropdownItem asChild>
          <Link href={data.home.href}>
            <Search /> Search all accounts ({data.moreAccounts.toLocaleString("en-IN")} more)
          </Link>
        </DropdownItem>
      ) : null}
    </DropdownMenu>
  );
}

/** The signed-in user at the bottom of the sidebar, with sign out. */
const SIGN_OUT_FORM = "sign-out-form";

export function UserMenu({
  name,
  email,
  superAdmin,
  home,
  helpHref = null,
  theme = "system",
  lockedHref = null,
}: {
  name: string;
  email: string;
  superAdmin: boolean;
  home: { href: string; label: string } | null;
  /** Help articles for where they are (or their workspace); none when there's nowhere to send them. */
  helpHref?: string | null;
  theme?: ThemeChoice;
  /**
   * While the account is locked until onboarding is complete (docs/ONBOARDING-REVAMP.md "Onboarding lock"): My profile
   * and Help show a lock and open Onboarding with the note, like the rest of the menu. Sign out, the theme and
   * Install app stay.
   */
  lockedHref?: string | null;
}) {
  const lockMark = <Lock className="ml-auto !size-3.5 text-subtle" aria-label="(locked until onboarding is complete)" />;
  const [installHelp, setInstallHelp] = useState(false);
  return (
    <>
    <DropdownMenu
      align="start"
      className="w-60"
      trigger={
        <button className="flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left hover:bg-surface-muted">
          <Avatar name={name || email} size="sm" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-ink">{name || email}</span>
            {name ? <span className="block truncate text-xs text-muted">{email}</span> : null}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-subtle" />
        </button>
      }
    >
      <DropdownLabel>
        {name ? <span className="block truncate font-medium text-ink normal-case">{name}</span> : null}
        <span className="block truncate">{email}</span>
      </DropdownLabel>
      <DropdownSeparator />
      {/* Everything that belongs to the person (details, email signature, calendar, notifications, sign-in, AI apps)
          is one page with sections; business settings stay in each account (docs/ARCHITECTURE.md "My profile"). */}
      <DropdownItem asChild>
        <Link href={lockedHref ?? "/account"}>
          <UserRound /> My profile
          {lockedHref ? lockMark : null}
        </Link>
      </DropdownItem>
      {home ? (
        <DropdownItem asChild>
          <Link href={home.href}>
            <LayoutGrid /> {home.label}
          </Link>
        </DropdownItem>
      ) : null}
      {superAdmin ? (
        <DropdownItem asChild>
          <Link href="/admin">
            <ShieldCheck /> Super admin
          </Link>
        </DropdownItem>
      ) : null}
      {helpHref ? (
        <DropdownItem asChild>
          <Link href={lockedHref ?? helpHref}>
            <CircleHelp /> Help
            {lockedHref ? lockMark : null}
          </Link>
        </DropdownItem>
      ) : null}
      <InstallAppMenuItem onHelp={() => setInstallHelp(true)} />
      <DropdownSeparator />
      <ThemeMenuItems saved={theme} />
      <DropdownSeparator />
      {/* The form lives outside the menu: choosing an item closes (unmounts) the menu, and a form removed from the
          page mid-click is never submitted, so "Sign out" used to do nothing. */}
      <DropdownItem danger onSelect={() => (document.getElementById(SIGN_OUT_FORM) as HTMLFormElement | null)?.requestSubmit()}>
        <LogOut className="!text-danger" /> Sign out
      </DropdownItem>
    </DropdownMenu>
    <form id={SIGN_OUT_FORM} action="/auth/signout" method="post" hidden />
    <InstallAppDialog open={installHelp} onOpenChange={setInstallHelp} />
    </>
  );
}
