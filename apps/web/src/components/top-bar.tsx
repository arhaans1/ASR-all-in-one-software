import Link from "next/link";
import type { ReactNode } from "react";

export function TopBar({ title, email, logoUrl, actions }: { title?: string; email?: string; logoUrl?: string | null; actions?: ReactNode }) {
  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
        <Link href="/" className="flex min-w-0 items-center gap-3 font-semibold">
          {logoUrl ? <img src={logoUrl} alt="" className="h-8 max-w-[140px] object-contain" /> : null}
          <span className="truncate">{title ?? "ASR All-in-One"}</span>
        </Link>
        <div className="flex items-center gap-3 text-sm text-muted">
          {actions}
          {email ? <span className="hidden sm:inline">{email}</span> : null}
          <form action="/auth/signout" method="post">
            <button className="rounded-md border border-line px-3 py-1.5 hover:bg-canvas">Sign out</button>
          </form>
        </div>
      </div>
    </header>
  );
}
