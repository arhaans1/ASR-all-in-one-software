"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import { Download, LogOut, UserRound } from "lucide-react";
import { InstallSteps, useInstall } from "./install-app";
import { usePortalRoot } from "./portal-root";

/**
 * The header's avatar (docs/COURSES.md "Portal on phones"): a menu with the member's name, My profile, Install app (until
 * it's installed) and Sign out (no theme switch: the portal has one theme, docs/PORTAL-THEME.md), so the header stays one row on a phone. Sign out's form sits outside the menu:
 * choosing an item closes (unmounts) the menu, and a form removed mid-click is never submitted.
 */

const wrapEmail = "truncate sm:overflow-visible sm:break-all sm:whitespace-normal";
export function AccountMenu({
  sub,
  base,
  name,
  email,
  color,
  business,
  signOut,
}: {
  sub: string;
  base: string;
  name: string;
  email: string | null;
  color: string;
  business: string;
  signOut: () => Promise<void>;
}) {
  const { s, installed, install, help, setHelp } = useInstall(base);
  const [root, rootRef] = usePortalRoot();
  const formId = `portal-sign-out-${sub}`;
  const initial = (name || email || "?").trim().charAt(0).toUpperCase();
  const item =
    "flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 text-[15px] text-[var(--text-soft)] outline-none select-none data-[highlighted]:bg-black/[0.05] data-[highlighted]:text-black [&_svg]:size-[18px] [&_svg]:shrink-0 [&_svg]:text-[var(--muted)]";
  return (
    <>
      <Menu.Root modal={false}>
        <Menu.Trigger asChild>
          <button ref={rootRef} type="button" aria-label="Account menu" data-portal-account className="group flex size-11 shrink-0 items-center justify-center rounded-full outline-none">
            <span
              className="flex size-8 items-center justify-center rounded-full text-sm font-semibold text-white ring-2 ring-transparent transition group-hover:ring-black/10 group-focus-visible:ring-black/30 group-data-[state=open]:ring-black/15"
              style={{ backgroundColor: color }}
            >
              {initial}
            </span>
          </button>
        </Menu.Trigger>
        <Menu.Portal container={root}>
          <Menu.Content
            align="end"
            sideOffset={4}
            collisionPadding={8}
            className="z-50 w-64 max-w-[calc(100vw-16px)] rounded-2xl bg-white p-1.5 text-[var(--portal-ink,#0b0b10)] shadow-xl ring-1 ring-black/10"
          >
            <div className="flex items-center gap-3 px-3 pt-2 pb-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full font-semibold text-white" style={{ backgroundColor: color }}>
                {initial}
              </span>
              <span className="min-w-0">
                {/* The email: one line with "…" on phones, the full address on hover (and under My profile); on wider screens it
                    wraps rather than being cut off. */}
                <span className={`block font-semibold ${name ? "truncate" : wrapEmail}`} title={name || email || undefined}>
                  {name || email}
                </span>
                {name && email ? (
                  <span data-account-email className={`block text-[13px] leading-snug text-[var(--muted)] ${wrapEmail}`} title={email}>
                    {email}
                  </span>
                ) : null}
              </span>
            </div>
            <Menu.Separator className="mx-1.5 mb-1 h-px bg-black/[0.07]" />
            <Menu.Item asChild className={item}>
              <a href={`${base}/account`}>
                <UserRound aria-hidden="true" /> My profile
              </a>
            </Menu.Item>
            {installed ? null : (
              <Menu.Item className={item} onSelect={() => void install()}>
                <Download aria-hidden="true" /> Install app
              </Menu.Item>
            )}
            <Menu.Separator className="mx-1.5 my-1 h-px bg-black/[0.07]" />
            <Menu.Item className={item} onSelect={() => (document.getElementById(formId) as HTMLFormElement | null)?.requestSubmit()}>
              <LogOut aria-hidden="true" /> Sign out
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      <form id={formId} action={signOut} hidden />
      <InstallSteps open={help} onOpenChange={setHelp} ios={s.ios} name={business} color={color} />
    </>
  );
}
