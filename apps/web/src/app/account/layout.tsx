import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { PageHeader } from "@/components/ui";
import { homeAgency, homeAppMetadata } from "@/lib/app-brand";
import { appViewport } from "@/lib/pwa";
import { requireUser } from "@/lib/session";
import { AccountNav } from "./account-nav";

export const generateMetadata = homeAppMetadata;
export const viewport = appViewport;

/**
 * My profile (docs/ARCHITECTURE.md "My profile"): everything that belongs to the person rather than to a business, in
 * one place with sections. Business-wide setup (sending domains, WhatsApp, payments) stays in each account's Settings.
 * People who work for one agency keep its white-label look here too.
 */
export default async function AccountLayout({ children }: { children: ReactNode }) {
  await requireUser();
  const agency = await homeAgency().catch(() => null);
  return (
    <AppShell sections="home" current={{ name: agency?.name ?? "ASR All-in-One", subtitle: "My profile" }} branding={agency?.branding}>
      <PageHeader title="My profile" description="Your own details and settings. They go with you into every account you work in." />
      <div className="grid gap-6 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-8">
        <AccountNav />
        <div className="min-w-0">{children}</div>
      </div>
    </AppShell>
  );
}
