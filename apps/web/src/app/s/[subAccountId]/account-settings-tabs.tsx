import { aiAgentProducts, canManage, type SubAccountAccess } from "@asr/core";
import { LinkTabs } from "@/components/ui/tabs";
import { asUser } from "@/lib/session";

export type AccountSettingsTab = "account" | "brand" | "email" | "ai" | "assistant" | "values" | "team" | "notifications" | "gst" | "billing";

/**
 * The tabs of a client account's Settings (one Settings item in the sidebar): Account, Brand and GST are views of the
 * business profile page; Email sending, AI, Custom values and Team their own pages. Only tabs the person can open.
 */
export async function AccountSettingsTabs({ subAccountId, active, ctx }: { subAccountId: string; active: AccountSettingsTab; ctx: Pick<SubAccountAccess, "level" | "modules" | "permissions"> & { subAccount?: { kind: string } } }) {
  const base = `/s/${subAccountId}`;
  const manage = canManage(ctx.level);
  // Only for accounts that have the Assistant or the voice Account Manager (docs/AI-BRAIN.md).
  const ai = manage ? await asUser((tx) => aiAgentProducts(tx, subAccountId)) : null;
  const tabs: { key: AccountSettingsTab; href: string; label: string; show: boolean }[] = [
    { key: "account", href: `${base}/profile`, label: "Account", show: true },
    { key: "brand", href: `${base}/profile?tab=brand`, label: "Brand", show: true },
    { key: "email", href: `${base}/settings/email`, label: "Email", show: manage && ctx.modules.includes("conversations") },
    { key: "ai", href: `${base}/settings/ai`, label: "AI", show: manage },
    { key: "assistant", href: `${base}/settings/assistant`, label: "Assistant", show: Boolean(ai?.assistant || ai?.voice) },
    { key: "values", href: `${base}/custom-values`, label: "Custom values", show: manage },
    { key: "team", href: `${base}/team`, label: "Team", show: manage || ctx.permissions.includes("users.view") },
    { key: "notifications", href: `${base}/settings/notifications`, label: "Notifications", show: manage },
    { key: "gst", href: `${base}/profile?tab=gst`, label: "GST", show: true },
    // The account's plan with its agency (docs/HIERARCHY.md "Paying for an existing account"): client accounts only.
    { key: "billing", href: `${base}/settings/billing`, label: "Billing", show: ctx.subAccount?.kind === "client" && ctx.permissions.includes("settings.billing") },
  ];
  return <LinkTabs label="Settings" tabs={tabs.filter((t) => t.show).map((t) => ({ key: t.key, href: t.href, label: t.label, on: t.key === active }))} />;
}
