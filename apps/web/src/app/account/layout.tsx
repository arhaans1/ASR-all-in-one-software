import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { PageHeader } from "@/components/ui";
import { homeAgency, homeAppMetadata } from "@/lib/app-brand";
import { appViewport } from "@/lib/pwa";
import { cookies } from "next/headers";
import { LAST_WORKSPACE_COOKIE, readLastWorkspace } from "@/lib/app-brand-cookie";
import { workspaceTabs } from "@/lib/home-tabs";
import { getShellData, requireNotOnboardingHeld, requireUser } from "@/lib/session";
import { AccountNav } from "./account-nav";

export const generateMetadata = homeAppMetadata;
export const viewport = appViewport;

/**
 * My profile (docs/ARCHITECTURE.md "My profile"): everything that belongs to the person rather than to a business, in
 * one place with sections. Business-wide setup (sending domains, WhatsApp, payments) stays in each account's Settings.
 * People who work for one agency keep its white-label look here too. The agency or client account they came from (the
 * last one open in this browser, if it's still theirs) is first in the menu, to go back to, and gives the phone's bottom tabs. Someone whose every account
 * is locked until onboarding is complete is sent to Onboarding instead (requireNotOnboardingHeld).
 */
export default async function AccountLayout({ children }: { children: ReactNode }) {
  await requireUser();
  // A client held by onboarding locks everywhere they work: nothing but onboarding until it's done.
  await requireNotOnboardingHeld();
  const [agency, last, { workspaces: ws }] = await Promise.all([homeAgency().catch(() => null), cookies().then((c) => readLastWorkspace(c.get(LAST_WORKSPACE_COOKIE)?.value)), getShellData()]);
  const lastName = last ? (last.kind === "agency" ? ws.agencies : ws.subAccounts).find((w) => w.id === last.id)?.name : undefined;
  const back = last && lastName ? { href: last.href, label: `Back to ${lastName}` } : null;
  const tabs = await workspaceTabs(back ? last : null);
  return (
    <AppShell sections="home" current={{ name: agency?.name ?? "ASR All-in-One", subtitle: "My profile" }} branding={agency?.branding} back={back} tabs={tabs}>
      <PageHeader title="My profile" description="Your own details and settings. They go with you into every account you work in." />
      <div className="grid gap-6 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-8">
        <AccountNav />
        <div className="min-w-0">{children}</div>
      </div>
    </AppShell>
  );
}
