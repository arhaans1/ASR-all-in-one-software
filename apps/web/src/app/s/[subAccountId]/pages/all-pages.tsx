"use client";

import { ExternalLink, EyeOff, Filter, Globe, Rocket, Search, Trash2, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { QrButton } from "@/components/qr-code";
import { Badge, Button, formatDate, Input, Label, Select, table } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { addExistingPagesAction, deletePagesAction, publishPagesAction, unpublishPagesAction } from "../websites/actions";
import { deletedPagesText, unpublishConfirm, unpublishedText } from "../websites/[websiteId]/website-forms";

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
export function AllPages({
  subAccountId,
  pages,
  pageOrigin,
  edit = false,
  sites = [],
}: {
  subAccountId: string;
  pages: ListedPage[];
  /** The address before a page's own: https://<the client's domain>/, else the app's /p/<account>/. */
  pageOrigin: string;
  /** Tick pages to add them to a website or publish them (people who can change pages). */
  edit?: boolean;
  sites?: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  // The search box says all it looks through only where that fits (not on a phone, or next to the filters on a narrow window).
  const searchBox = useRef<HTMLInputElement>(null);
  const [roomy, setRoomy] = useState(false);
  useEffect(() => {
    const el = searchBox.current;
    if (!el) return;
    const size = new ResizeObserver(() => setRoomy(el.offsetWidth >= 400));
    size.observe(el);
    return () => size.disconnect();
  }, []);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [siteId, setSiteId] = useState("");
  const [inMenu, setInMenu] = useState(true);
  const toggle = (id: string) => setSelected((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set(s).add(id)));
  const run = <T,>(fn: () => Promise<{ ok?: boolean; error?: string; data?: T }>, done: (d: T) => string, after?: () => void) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error ?? "Something went wrong.");
      toast.success(done(res.data as T));
      setSelected(new Set());
      after?.();
      router.refresh();
    });
  const picked = pages.filter((p) => selected.has(p.id));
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
          <Input value={search} onChange={(e) => setSearch(e.target.value)} ref={searchBox} placeholder={roomy ? "Search by page name, address, funnel or website" : "Search pages"} className="pl-8" type="search" />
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
      {edit && picked.length ? (
        <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm shadow-sm" data-bulk-bar>
          <span className="font-medium text-ink">{picked.length} selected</span>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => (setSiteId(sites[0]?.id ?? ""), setAdding(true))}>
            <Globe /> Add to website…
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => run(() => publishPagesAction(subAccountId, picked.map((p) => p.id)), (n) => `${n} page${n === 1 ? "" : "s"} published.`)}
          >
            <Rocket /> Publish
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              if (window.confirm(unpublishConfirm(picked.length))) run(() => unpublishPagesAction(subAccountId, picked.map((p) => p.id)), unpublishedText);
            }}
          >
            <EyeOff /> Unpublish
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setDeleting(true)}>
            <Trash2 /> Delete…
          </Button>
          <button type="button" className="ml-auto inline-flex items-center gap-1 text-muted hover:text-ink" onClick={() => setSelected(new Set())}>
            <X className="size-4" /> Clear
          </button>
        </div>
      ) : null}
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
                {edit ? (
                  <th className={`${table.th} w-8`}>
                    <input
                      type="checkbox"
                      className="size-4 accent-brand"
                      aria-label={`Select every page in ${g.name}`}
                      checked={g.pages.every((p) => selected.has(p.id))}
                      onChange={(e) => {
                        const on = e.target.checked;
                        setSelected((s) => {
                          const n = new Set(s);
                          for (const p of g.pages) {
                            if (on) n.add(p.id);
                            else n.delete(p.id);
                          }
                          return n;
                        });
                      }}
                    />
                  </th>
                ) : null}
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
                <tr data-click-row="" key={p.id} className={table.row} data-page-row={p.title}>
                  {edit ? (
                    <td className={`${table.td} w-8`}>
                      <input type="checkbox" className="size-4 accent-brand" aria-label={`Select ${p.title}`} checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
                    </td>
                  ) : null}
                  <td className={table.td}>
                    <RowLink href={`/s/${subAccountId}/pages/${p.id}`} className="font-medium text-ink hover:underline">
                      {p.title}
                    </RowLink>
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
                        <QrButton url={`${pageOrigin}${p.slug}`} name={p.title} iconOnly />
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

      <Dialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${picked.length} page${picked.length === 1 ? "" : "s"}?`}
        description="They're deleted for good and their addresses stop working. Pages that are a funnel step are kept: remove them from the funnel first."
      >
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => setDeleting(false)}>
            Cancel
          </Button>
          <Button variant="danger" disabled={busy} onClick={() => run(() => deletePagesAction(subAccountId, picked.map((p) => p.id)), deletedPagesText, () => setDeleting(false))}>
            Delete pages
          </Button>
        </div>
      </Dialog>
      <Dialog open={adding} onOpenChange={setAdding} title={`Add ${picked.length} page${picked.length === 1 ? "" : "s"} to a website`} description="Pages already in another website move to this one. Funnel steps stay in their funnel too.">
        {sites.length === 0 ? (
          <p className="text-sm text-muted">
            No websites yet.{" "}
            <Link href={`/s/${subAccountId}/websites`} className="text-brand hover:underline">
              Create one under Websites
            </Link>
            , then come back.
          </p>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!siteId) return;
              const name = sites.find((w) => w.id === siteId)?.name ?? "the website";
              run(() => addExistingPagesAction(subAccountId, siteId, picked.map((p) => p.id), { inMenu }), (n) => `${n} page${n === 1 ? "" : "s"} added to ${name}.`, () => setAdding(false));
            }}
          >
            <div>
              <Label htmlFor="bulk-site">Website</Label>
              <Select id="bulk-site" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                {sites.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-brand" checked={inMenu} onChange={(e) => setInMenu(e.target.checked)} /> Show them in the website&apos;s menu
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setAdding(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !siteId}>
                Add to website
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
