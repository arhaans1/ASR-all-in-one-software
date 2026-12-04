"use client";

import { Bot, Building2, CalendarDays, Check, ChevronsUpDown, KeyRound, LayoutGrid, LogOut, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { Avatar } from "../ui/display";
import type { ThemeChoice } from "@/lib/theme";
import { DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator } from "../ui/overlay";
import { ThemeMenuItems } from "./theme-menu";

export type SwitcherData = {
  current: { name: string; subtitle: string; logoUrl?: string | null };
  currentHref?: string;
  agencies: { id: string; name: string }[];
  subAccounts: { id: string; name: string; agencyName: string }[];
};

/** The block at the top of the sidebar: current workspace, click to switch. */
export function WorkspaceSwitcher({ data }: { data: SwitcherData }) {
  const { current } = data;
  return (
    <DropdownMenu
      align="start"
      className="max-h-[70vh] w-64 overflow-y-auto"
      trigger={
        <button className="flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left hover:bg-surface-muted">
          {current.logoUrl ? (
            <img src={current.logoUrl} alt="" className="size-8 shrink-0 rounded-md object-contain" />
          ) : (
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-brand text-sm font-semibold text-white">
              {current.name.slice(0, 1).toUpperCase()}
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-ink">{current.name}</span>
            <span className="block truncate text-xs text-muted">{current.subtitle}</span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-subtle" />
        </button>
      }
    >
      <DropdownItem asChild>
        <Link href="/">
          <LayoutGrid /> All workspaces
        </Link>
      </DropdownItem>
      {data.agencies.length ? (
        <>
          <DropdownSeparator />
          <DropdownLabel>Agencies</DropdownLabel>
          {data.agencies.map((a) => (
            <DropdownItem key={a.id} asChild>
              <Link href={`/agency/${a.id}`}>
                <Building2 /> <span className="flex-1 truncate">{a.name}</span>
                {data.currentHref === `/agency/${a.id}` ? <Check className="!text-brand" /> : null}
              </Link>
            </DropdownItem>
          ))}
        </>
      ) : null}
      {data.subAccounts.length ? (
        <>
          <DropdownSeparator />
          <DropdownLabel>Client accounts</DropdownLabel>
          {data.subAccounts.map((s) => (
            <DropdownItem key={s.id} asChild>
              <Link href={`/s/${s.id}`}>
                <span className="flex size-4 items-center justify-center rounded bg-surface-muted text-[10px] font-semibold text-muted">
                  {s.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{s.name}</span>
                  <span className="block truncate text-xs text-muted">{s.agencyName}</span>
                </span>
                {data.currentHref === `/s/${s.id}` ? <Check className="!text-brand" /> : null}
              </Link>
            </DropdownItem>
          ))}
        </>
      ) : null}
    </DropdownMenu>
  );
}

/** The signed-in user at the bottom of the sidebar, with sign out. */
export function UserMenu({ name, email, superAdmin, theme = "system" }: { name: string; email: string; superAdmin: boolean; theme?: ThemeChoice }) {
  return (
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
        <span className="block truncate">{email}</span>
      </DropdownLabel>
      <DropdownSeparator />
      <DropdownItem asChild>
        <Link href="/">
          <LayoutGrid /> All workspaces
        </Link>
      </DropdownItem>
      {superAdmin ? (
        <DropdownItem asChild>
          <Link href="/admin">
            <ShieldCheck /> Super admin
          </Link>
        </DropdownItem>
      ) : null}
      <DropdownItem asChild>
        <Link href="/account/calendar">
          <CalendarDays /> Your calendar
        </Link>
      </DropdownItem>
      <DropdownItem asChild>
        <Link href="/account/apps">
          <Bot /> Connected AI apps
        </Link>
      </DropdownItem>
      <DropdownItem asChild>
        <Link href="/account/security">
          <KeyRound /> Two-step sign-in
        </Link>
      </DropdownItem>
      <DropdownSeparator />
      <ThemeMenuItems saved={theme} />
      <DropdownSeparator />
      <form action="/auth/signout" method="post">
        <DropdownItem asChild danger>
          <button type="submit" className="w-full">
            <LogOut className="!text-danger" /> Sign out
          </button>
        </DropdownItem>
      </form>
    </DropdownMenu>
  );
}
