import { canManage, resolveBranding, visibleModules } from "@asr/core";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { requireSubAccount } from "@/lib/session";

const LEVEL_LABEL = {
  platform_admin: "Super admin",
  agency_owner: "Agency owner",
  agency_staff: "Agency staff",
  admin: "Admin",
  user: "Team member",
};

/** White-label shell for one client sub-account: agency colour, and a menu built from permissions. */
export default async function SubAccountLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ subAccountId: string }>;
}) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  const modules = visibleModules(ctx.level, ctx.modules);
  const brand = resolveBranding(ctx.agency.branding);
  const style = brand.primaryColor ? ({ "--brand": brand.primaryColor } as CSSProperties) : undefined;

  return (
    <div style={style} className="min-h-screen md:flex">
      <aside className="border-b border-line bg-surface md:w-60 md:shrink-0 md:border-r md:border-b-0">
        <div className="px-4 py-4">
          {brand.logoUrl ? (
            <img src={brand.logoUrl} alt={ctx.agency.name} className="mb-3 h-8 max-w-[160px] object-contain" />
          ) : null}
          <Link href="/" className="text-xs text-muted hover:text-ink">
            ← {ctx.agency.name}
          </Link>
          <p className="mt-1 font-semibold">{ctx.subAccount.name}</p>
          <p className="text-xs text-muted">{LEVEL_LABEL[ctx.level]}</p>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-3 md:flex-col md:pb-4">
          {modules.map((m) => (
            <Link
              key={m.key}
              href={`/s/${subAccountId}/${m.key}`}
              className="whitespace-nowrap rounded-md px-3 py-2 text-sm hover:bg-canvas"
            >
              {m.label}
            </Link>
          ))}
          {canManage(ctx.level) ? (
            <Link
              href={`/s/${subAccountId}/team`}
              className="whitespace-nowrap rounded-md px-3 py-2 text-sm text-muted hover:bg-canvas md:mt-4 md:border-t md:border-line md:pt-4"
            >
              Team
            </Link>
          ) : null}
        </nav>
      </aside>
      <main className="min-w-0 flex-1 px-4 py-6 md:px-8">{children}</main>
    </div>
  );
}
