"use client";

import { ChevronsUpDown, CircleHelp, LayoutGrid, Lock, LogOut, ShieldCheck, UserRound } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useState } from "react";
import { Avatar } from "../ui/display";
import type { ThemeChoice } from "@/lib/theme";
import { DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator } from "../ui/overlay";
import { InstallAppDialog, InstallAppMenuItem } from "./install-app";
import { ThemeMenuItems } from "./theme-menu";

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
