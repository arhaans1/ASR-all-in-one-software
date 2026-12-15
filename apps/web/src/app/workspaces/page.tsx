import { homeLevel, soleAgency } from "@asr/core";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { redirect } from "next/navigation";
import { WorkspaceList } from "@/components/home/workspace-list";
import { AppShell } from "@/components/shell/app-shell";
import { PageHeader } from "@/components/ui";
import { getShellData } from "@/lib/session";
import { appViewport } from "@/lib/pwa";
import { homeAppMetadata } from "@/lib/app-brand";

export const generateMetadata = homeAppMetadata;
export const viewport = appViewport;

/**
 * The chooser, worded for the person's level (docs/HIERARCHY.md "Where people land"). Agency people and the super
 * admin see their agencies and client accounts; people who only work in client accounts see just theirs, with no
 * agency wording. Someone with a single client account (or nothing) never sees it: "/" sends them on; someone in a
 * single agency (and not platform staff) is sent to its dashboard.
 */
export default async function WorkspacesPage() {
  const { workspaces: ws, superAdmin, profile } = await getShellData();
  const level = homeLevel(ws, superAdmin);
  if (level === "none" || (level === "account" && ws.subAccounts.length < 2)) redirect("/");
  // One agency: its dashboard (Client accounts) is the list; no chooser with a single agency in it.
  const sole = soleAgency(ws, superAdmin);
  if (sole) redirect(`/agency/${sole.id}`);
  const firstName = (profile?.fullName ?? "").split(" ")[0];
  const accountOnly = level === "account";

  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: accountOnly ? "Your accounts" : "All workspaces" }}>
      <PageHeader
        title={firstName ? `Welcome back, ${firstName}` : "Welcome back"}
        description={accountOnly ? "Choose an account to open." : "Pick up where you left off."}
      />

      {superAdmin ? (
        <Link href="/admin" className="mb-8 flex items-center gap-4 rounded-xl border border-warning/30 bg-warning/5 p-4 transition hover:bg-warning/10">
          <span className="flex size-10 items-center justify-center rounded-lg bg-warning/15 text-warning">
            <ShieldCheck className="size-5" />
          </span>
          <span className="flex-1">
            <span className="block font-medium text-ink">Super admin</span>
            <span className="block text-sm text-muted">See every agency on the platform and create new ones.</span>
          </span>
          <ArrowUpRight className="size-4 text-subtle" />
        </Link>
      ) : null}

      <WorkspaceList
        accountOnly={accountOnly}
        agencies={accountOnly ? [] : ws.agencies.map((a) => ({
          id: a.id,
          name: a.name,
          subtitle: a.role === "owner" ? "Owner" : a.role === "support" ? `Support visit · ends ${a.visitEndsAt?.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}` : "Admin",
        }))}
        clients={ws.subAccounts.map((s) => ({ id: s.id, name: s.name, agencyName: s.agencyName }))}
      />
    </AppShell>
  );
}
