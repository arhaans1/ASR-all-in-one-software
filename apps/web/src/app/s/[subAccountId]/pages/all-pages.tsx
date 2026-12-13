"use client";

import { ExternalLink, Filter, Globe, Search } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { QrButton } from "@/components/qr-code";
import { Badge, formatDate, Input, table } from "@/components/ui";

export type ListedPage = {
  id: string;
  title: string;
  slug: string;
  updatedAt: string;
  publishedAt: string | null;
  hasUnpublishedChanges: boolean;
  isHtml: boolean;
  funnel: { id: string; name: string; steps?: number; nonPageSteps?: string[] } | null;
  website: { id: string; name: string } | null;
};

/** "Checkout isn't a page" / "Checkout and Offer aren't pages": why a funnel lists fewer pages than it has steps. */
function nonPageNote(names: string[]): string {
  const list = names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${list} ${names.length === 1 ? "isn't a page" : "aren't pages"}`;
}

type Group = { key: string; kind: "funnel" | "website" | "none"; name: string; href: string | null; funnel?: ListedPage["funnel"]; pages: ListedPage[] };

/**
 * All pages (docs/FUNNELS.md "All pages"): every page of the account grouped by the funnel it's a step of, the website
 * it belongs to, or neither, with one search over names and addresses.
 */
export function AllPages({ subAccountId, pages, origin }: { subAccountId: string; pages: ListedPage[]; origin: string }) {
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<"all" | "funnel" | "website" | "none">("all");
  const groups = useMemo(() => {
    const needle = search.trim().toLowerCase().replace(/^\/+/, "");
    const hits = pages.filter((p) => !needle || p.title.toLowerCase().includes(needle) || p.slug.includes(needle) || (p.funnel?.name ?? p.website?.name ?? "").toLowerCase().includes(needle));
    const by = new Map<string, Group>();
    for (const p of hits) {
      const g: Omit<Group, "pages"> = p.funnel
        ? { key: `f:${p.funnel.id}`, kind: "funnel", name: p.funnel.name, href: `/s/${subAccountId}/funnels/${p.funnel.id}`, funnel: p.funnel }
        : p.website
          ? { key: `w:${p.website.id}`, kind: "website", name: p.website.name, href: `/s/${subAccountId}/websites/${p.website.id}` }
          : { key: "none", kind: "none", name: "Not in a funnel or website", href: null };
      if (show !== "all" && g.kind !== show) continue;
      if (!by.has(g.key)) by.set(g.key, { ...g, pages: [] });
      by.get(g.key)!.pages.push(p);
    }
    const order = { funnel: 0, website: 1, none: 2 };
    return [...by.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
  }, [pages, search, show, subAccountId]);
  const count = (k: "funnel" | "website" | "none") => pages.filter((p) => (k === "funnel" ? p.funnel : k === "website" ? !p.funnel && p.website : !p.funnel && !p.website)).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-48 flex-1">
          <span className="sr-only">Search pages</span>
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by page name, address, funnel or website" className="pl-8" type="search" />
        </label>
        <div className="flex flex-wrap gap-1 rounded-lg border border-line p-0.5 text-sm" role="group" aria-label="Show">
          {(
            [
              ["all", `All · ${pages.length}`],
              ["funnel", `In funnels · ${count("funnel")}`],
              ["website", `In websites · ${count("website")}`],
              ["none", `Unassigned · ${count("none")}`],
            ] as const
          ).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)} className={show === k ? "rounded-md bg-surface-muted px-2 py-1 font-medium text-ink" : "rounded-md px-2 py-1 text-muted hover:text-ink"}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {groups.length === 0 ? <div className="rounded-xl border border-dashed border-line px-5 py-10 text-center text-sm text-muted">No pages match.</div> : null}
      {groups.map((g) => (
        <section key={g.key} className={table.wrap} data-page-group={g.kind} aria-label={g.name}>
          <div className="flex items-center gap-2 border-b border-line bg-surface-muted/50 px-4 py-2 text-sm">
            {g.kind === "funnel" ? <Filter className="size-4 text-muted" /> : g.kind === "website" ? <Globe className="size-4 text-muted" /> : null}
            <span className="text-xs text-muted">{g.kind === "funnel" ? "Funnel" : g.kind === "website" ? "Website" : ""}</span>
            {g.href ? (
              <Link href={g.href} className="font-medium text-ink hover:underline">
                {g.name}
              </Link>
            ) : (
              <span className="font-medium text-ink">{g.name}</span>
            )}
            <span className="text-xs text-muted" data-group-count>
              · {g.pages.length} {g.pages.length === 1 ? "page" : "pages"}
              {g.funnel?.steps && g.funnel.nonPageSteps?.length ? ` of ${g.funnel.steps} steps (${nonPageNote(g.funnel.nonPageSteps)})` : ""}
            </span>
          </div>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Page</th>
                <th className={table.th}>Status</th>
                <th className={table.th}>Last edited</th>
                <th className={`${table.th} text-right`}>
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {g.pages.map((p) => (
                <tr key={p.id} className={table.row}>
                  <td className={table.td}>
                    <Link href={`/s/${subAccountId}/pages/${p.id}`} className="font-medium text-ink hover:underline">
                      {p.title}
                    </Link>
                    <div className="text-xs text-muted">
                      /{p.slug}
                      {p.isHtml ? " · HTML" : ""}
                    </div>
                  </td>
                  <td className={table.td}>
                    {p.publishedAt ? <Badge tone={p.hasUnpublishedChanges ? "warning" : "success"}>{p.hasUnpublishedChanges ? "Live · unpublished edits" : "Live"}</Badge> : <Badge>Draft</Badge>}
                  </td>
                  <td className={`${table.td} text-muted`}>{formatDate(new Date(p.updatedAt))}</td>
                  <td className={`${table.td} text-right`}>
                    {p.publishedAt ? (
                      <span className="inline-flex items-center gap-3 text-sm">
                        <QrButton url={`${origin}/p/${subAccountId}/${p.slug}`} name={p.title} iconOnly />
                        <a href={`/p/${subAccountId}/${p.slug}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted hover:text-ink">
                          View <ExternalLink className="size-3.5" />
                        </a>
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}
