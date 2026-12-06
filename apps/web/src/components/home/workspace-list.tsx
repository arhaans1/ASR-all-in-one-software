"use client";

import { ArrowUpRight, Building2, Search } from "lucide-react";
import Link from "next/link";
import { useDeferredValue, useState } from "react";
import { inputClass } from "@/components/ui";

export type WorkspaceAgency = { id: string; name: string; subtitle: string };
export type WorkspaceClient = { id: string; name: string; agencyName: string };

function Tile({ href, title, subtitle, icon }: { href: string; title: string; subtitle: string; icon: "agency" | "client" }) {
  return (
    <Link href={href} className="group flex items-center gap-4 rounded-xl border border-line bg-surface p-4 shadow-xs transition hover:border-line-strong hover:shadow-sm">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand-soft font-semibold text-brand">
        {icon === "agency" ? <Building2 className="size-5" /> : title.slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-ink">{title}</span>
        <span className="block truncate text-xs text-muted">{subtitle}</span>
      </span>
      <ArrowUpRight className="size-4 shrink-0 text-subtle transition group-hover:text-ink" />
    </Link>
  );
}

/** The agencies and client accounts on the home page, with a search box (name or agency). */
export function WorkspaceList({ agencies, clients }: { agencies: WorkspaceAgency[]; clients: WorkspaceClient[] }) {
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query).trim().toLowerCase();
  const shownAgencies = q ? agencies.filter((a) => a.name.toLowerCase().includes(q)) : agencies;
  const shownClients = q ? clients.filter((c) => c.name.toLowerCase().includes(q) || c.agencyName.toLowerCase().includes(q)) : clients;
  return (
    <>
      <div className="relative mb-6 max-w-sm">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search agencies and client accounts"
          aria-label="Search workspaces"
          className={`${inputClass} h-9 pl-9`}
        />
      </div>

      {shownAgencies.length > 0 ? (
        <section className="mb-8">
          <h2 className="mb-3 text-sm font-semibold text-ink">Agencies</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {shownAgencies.map((a) => (
              <Tile key={a.id} href={`/agency/${a.id}`} title={a.name} subtitle={a.subtitle} icon="agency" />
            ))}
          </div>
        </section>
      ) : null}

      {shownClients.length > 0 ? (
        <section>
          <h2 className="mb-3 text-sm font-semibold text-ink">Client accounts</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {shownClients.map((s) => (
              <Tile key={s.id} href={`/s/${s.id}`} title={s.name} subtitle={s.agencyName} icon="client" />
            ))}
          </div>
        </section>
      ) : null}

      {q && !shownAgencies.length && !shownClients.length ? <p className="text-sm text-muted">Nothing matches “{query.trim()}”.</p> : null}
    </>
  );
}
