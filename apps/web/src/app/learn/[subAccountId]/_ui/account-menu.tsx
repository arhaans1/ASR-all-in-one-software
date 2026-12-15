"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, Download, LogOut, Monitor, Moon, Sun, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { InstallSteps, useInstall } from "./install-app";
import { usePortalRoot } from "./portal-root";
import { isPortalTheme, portalThemeCookie, type PortalThemeChoice } from "./theme";

const THEMES: { key: PortalThemeChoice; label: string; icon: typeof Sun }[] = [
  { key: "light", label: "Light", icon: Sun },
  { key: "dark", label: "Dark", icon: Moon },
  { key: "system", label: "Match device", icon: Monitor },
];

/**
 * The header's avatar (docs/COURSES.md "Portal on phones"): a menu with the member's name, My profile, Install app (until
 * it's installed), Theme and Sign out, so the header stays one row on a phone. Sign out's form sits outside the menu:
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
  // The theme the page is drawn in: the member's own choice, else the business's default (layout.tsx).
  const [choice, setChoice] = useState<PortalThemeChoice>("light");
  useEffect(() => {
    const now = root?.getAttribute("data-portal-theme");
    if (isPortalTheme(now)) setChoice(now);
  }, [root]);
  const formId = `portal-sign-out-${sub}`;
  const pickTheme = (t: string) => {
    const next = t as PortalThemeChoice;
    setChoice(next);
    document.cookie = `${portalThemeCookie(sub)}=${next}; path=/; max-age=31536000; samesite=lax`;
    document.querySelectorAll("[data-portal-theme]").forEach((el) => el.setAttribute("data-portal-theme", next));
  };
  const initial = (name || email || "?").trim().charAt(0).toUpperCase();
  const item =
    "flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 text-[15px] text-black/80 outline-none select-none data-[highlighted]:bg-black/[0.05] data-[highlighted]:text-black [&_svg]:size-[18px] [&_svg]:shrink-0 [&_svg]:text-black/45";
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
                  <span data-account-email className={`block text-[13px] leading-snug text-black/50 ${wrapEmail}`} title={email}>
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
            <Menu.Label className="px-3 pt-1.5 pb-1 text-xs font-medium text-black/45">Theme</Menu.Label>
            <Menu.RadioGroup value={choice} onValueChange={pickTheme}>
              {THEMES.map(({ key, label, icon: Icon }) => (
                <Menu.RadioItem key={key} value={key} className={item} onSelect={(e) => e.preventDefault()}>
                  <Icon aria-hidden="true" /> <span className="flex-1">{label}</span>
                  <Menu.ItemIndicator>
                    <Check className="!text-current" style={{ color }} aria-hidden="true" />
                  </Menu.ItemIndicator>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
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
