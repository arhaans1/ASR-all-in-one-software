"use client";

import type { ResolvedLink, ResolvedSiteChrome } from "@asr/core";
import { ArrowDown, ArrowUp, GripVertical, IndentDecrease, IndentIncrease, Loader2, Plus, Rocket, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { SiteFooter, SiteHeader } from "@/components/site-chrome-view";
import { Badge, Button, Card, CardBody, CardHeader, Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { publishWebsiteAction, updateWebsiteAction } from "../actions";
import { useRun } from "./website-forms";

type Target = { pageId?: string | null; href?: string | null };
type NavChild = { id: string; label: string; newTab?: boolean } & Target;
type NavItem = NavChild & { children?: NavChild[] };
type Nav = { items: NavItem[]; cta?: ({ label: string } & Target) | null };
type Footer = { text?: string | null; links?: ({ id?: string; label: string } & Target)[]; showMenu?: boolean };
type PageOpt = { id: string; title: string; slug: string; status: "draft" | "live" | "changed"; isHome: boolean };
/** The menu as one list: sub-items (depth 1) belong to the closest top-level item above them. */
type Flat = NavChild & { depth: 0 | 1 };

const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10));
const flatten = (items: NavItem[]): Flat[] => items.flatMap((i) => [{ id: i.id, label: i.label, pageId: i.pageId ?? null, href: i.href ?? null, newTab: !!i.newTab, depth: 0 as const }, ...(i.children ?? []).map((c) => ({ id: c.id, label: c.label, pageId: c.pageId ?? null, href: c.href ?? null, newTab: !!c.newTab, depth: 1 as const }))]);
function build(flat: Flat[]): NavItem[] {
  const out: NavItem[] = [];
  for (const f of flat) {
    const { depth, ...item } = f;
    if (depth === 1 && out.length) out[out.length - 1]!.children!.push(item);
    else out.push({ ...item, children: [] });
  }
  return out;
}
/** The entry at `i` and, for a top-level item, its sub-items. */
const blockLen = (flat: Flat[], i: number) => {
  if (flat[i]?.depth === 1) return 1;
  let n = 1;
  while (flat[i + n]?.depth === 1) n++;
  return n;
};

export function MenuEditor({
  subAccountId,
  websiteId,
  name,
  nav,
  footer,
  theme,
  pages,
  edit,
  live,
  changed,
}: {
  subAccountId: string;
  websiteId: string;
  name: string;
  nav: Nav;
  footer: Footer;
  theme: { primaryColor?: string | null; style?: "light" | "dark" | null; logoUrl?: string | null; font?: "sans" | "serif" | null };
  pages: PageOpt[];
  edit: boolean;
  live: boolean;
  changed: boolean;
}) {
  const [flat, setFlat] = useState<Flat[]>(() => flatten(nav.items ?? []));
  const [cta, setCta] = useState<({ label: string } & Target) | null>(nav.cta ?? null);
  const [foot, setFoot] = useState<Footer>({ text: footer.text ?? "", links: (footer.links ?? []).map((l) => ({ ...l, id: l.id ?? newId() })), showMenu: footer.showMenu ?? true });
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const { busy, run } = useRun();
  const pageBy = useMemo(() => new Map(pages.map((p) => [p.id, p])), [pages]);

  const update = (fn: (f: Flat[]) => Flat[]) => {
    setFlat((f) => fn([...f]));
    setDirty(true);
  };
  const patch = (i: number, p: Partial<Flat>) => update((f) => ((f[i] = { ...f[i]!, ...p }), f));
  const remove = (i: number) => update((f) => (f.splice(i, blockLen(f, i)), f[i]?.depth === 1 && i === 0 ? ((f[0] = { ...f[0]!, depth: 0 }), f) : f));
  const indent = (i: number) => update((f) => (i > 0 && blockLen(f, i) === 1 ? ((f[i] = { ...f[i]!, depth: 1 }), f) : f));
  const outdent = (i: number) => update((f) => ((f[i] = { ...f[i]!, depth: 0 }), f));
  /**
   * Moves the entry at `from` (with its sub-items) to just before the entry at `to` (or the end). A single entry gets
   * `depth`; one with sub-items stays top-level and lands before the group `to` is in.
   */
  const moveTo = (from: number, to: number, depth: 0 | 1) =>
    update((f) => {
      const n = blockLen(f, from);
      if (n > 1 && to >= from && to < from + n) return f;
      const block = f.splice(from, n);
      let at = to > from ? to - n : to;
      if (n > 1) while (at > 0 && at < f.length && f[at]!.depth === 1) at--;
      else block[0] = { ...block[0]!, depth };
      f.splice(at, 0, ...block);
      if (f[0]?.depth === 1) f[0] = { ...f[0], depth: 0 };
      return f;
    });
  const canDown = (i: number) => (flat[i]?.depth === 1 ? flat[i + 1]?.depth === 1 : i + blockLen(flat, i) < flat.length);
  const step = (i: number, dir: -1 | 1) => {
    const it = flat[i]!;
    if (dir === -1) {
      if (i === 0) return;
      if (it.depth === 1) return moveTo(i, i - 1, flat[i - 1]!.depth === 1 ? 1 : 0);
      let j = i - 1;
      while (j > 0 && flat[j]!.depth === 1) j--;
      return moveTo(i, j, 0);
    }
    if (!canDown(i)) return;
    if (it.depth === 1) return moveTo(i, i + 2, 1);
    const k = i + blockLen(flat, i);
    moveTo(i, k + blockLen(flat, k), 0);
  };
  const add = (pageId: string | null) => {
    const p = pageId ? pageBy.get(pageId) : null;
    update((f) => [...f, { id: newId(), label: p?.title ?? "New link", pageId: p?.id ?? null, href: p ? null : "https://", newTab: false, depth: 0 }]);
  };

  // "Save and publish" publishes the menu and footer only; pages with their own unpublished edits keep them.
  const pagesWaiting = pages.filter((p) => p.status === "changed").length;
  const navOut = (): Nav => ({ items: build(flat), cta: cta && cta.label.trim() ? cta : null });
  const footOut = (): Footer => ({ text: foot.text || null, links: (foot.links ?? []).filter((l) => l.label.trim()), showMenu: foot.showMenu });
  const save = (publish: boolean) =>
    run(
      async () => {
        const r = await updateWebsiteAction(subAccountId, websiteId, { nav: navOut(), footer: footOut() });
        if (!r.ok || !publish) return r;
        return publishWebsiteAction(subAccountId, websiteId, false);
      },
      publish
        ? `Menu and footer published on every page.${pagesWaiting ? ` ${pagesWaiting} page${pagesWaiting === 1 ? " still has" : "s still have"} unpublished changes: publish ${pagesWaiting === 1 ? "it" : "them"} on the Pages tab.` : ""}`
        : "Menu saved. Publish to show it on the live site.",
      () => setDirty(false),
    );

  // The preview resolves links the way the live site does, except draft pages stay visible (marked in the list).
  const preview: ResolvedSiteChrome = useMemo(() => {
    const link = (x: { label: string } & Target): ResolvedLink => ({ label: x.label || "…", href: "#", newTab: false, active: false });
    const items = build(flat);
    return {
      websiteId,
      name,
      theme,
      homeHref: "#",
      nav: items.map((i) => ({ ...link(i), children: (i.children ?? []).map(link) })),
      cta: cta && cta.label.trim() ? link(cta) : null,
      footer: { text: foot.text || null, links: (foot.links ?? []).filter((l) => l.label.trim()).map(link), showMenu: foot.showMenu ?? true },
    };
  }, [flat, cta, foot, name, theme, websiteId]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">
          The header menu and footer show on every page of this website.{" "}
          {live ? changed || dirty ? <Badge tone="warning">Unpublished changes</Badge> : <Badge tone="success">Live</Badge> : <Badge>Not published yet</Badge>}
        </p>
        {edit ? (
          <span className="flex gap-2">
            <Button variant="secondary" size="sm" disabled={busy || !dirty} onClick={() => save(false)}>
              Save draft
            </Button>
            <Button size="sm" disabled={busy} onClick={() => save(true)} data-publish-menu>
              {busy ? <Loader2 className="animate-spin" /> : <Rocket />} Save and publish
            </Button>
          </span>
        ) : null}
      </div>

      <div className="overflow-hidden rounded-xl border border-line" data-menu-preview>
        <p className="border-b border-line bg-surface-muted/50 px-3 py-1.5 text-xs text-muted">Preview</p>
        <div className="[&_.asr-site-h]:static">
          <SiteHeader chrome={preview} />
          <div className="h-16 bg-surface-muted/30" />
          <SiteFooter chrome={preview} />
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader title="Menu" description="Drag to reorder. Indent an item to put it under the one above (one level)." />
          <CardBody className="space-y-2">
            <ol className="space-y-1.5" data-menu-items>
              {flat.map((it, i) => {
                const p = it.pageId ? pageBy.get(it.pageId) : null;
                return (
                  <li
                    key={it.id}
                    data-menu-item={it.label}
                    data-depth={it.depth}
                    draggable={edit}
                    onDragStart={(e) => {
                      setDrag(i);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", it.id);
                    }}
                    onDragOver={(e) => {
                      if (drag === null) return;
                      e.preventDefault();
                      setOver(i);
                    }}
                    onDragLeave={() => setOver((o) => (o === i ? null : o))}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (drag !== null && drag !== i) moveTo(drag, i, blockLen(flat, drag) === 1 ? flat[i]!.depth : 0);
                      setDrag(null);
                      setOver(null);
                    }}
                    onDragEnd={() => (setDrag(null), setOver(null))}
                    className={cn("rounded-lg border border-line bg-surface p-2", it.depth === 1 && "ml-8", drag === i && "opacity-50", over === i && drag !== i && "border-t-4 border-t-brand")}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      {edit ? <GripVertical className="size-4 shrink-0 cursor-grab text-subtle" aria-hidden /> : null}
                      <Input aria-label="Menu label" value={it.label} maxLength={60} onChange={(e) => patch(i, { label: e.target.value })} disabled={!edit} className="h-8 min-w-28 flex-1" />
                      <LinkPicker value={it} pages={pages} onChange={(t) => patch(i, t)} disabled={!edit} />
                      {edit ? (
                        <span className="flex items-center">
                          <IconBtn label={`Move "${it.label}" up`} onClick={() => step(i, -1)} disabled={i === 0}>
                            <ArrowUp />
                          </IconBtn>
                          <IconBtn label={`Move "${it.label}" down`} onClick={() => step(i, 1)} disabled={!canDown(i)}>
                            <ArrowDown />
                          </IconBtn>
                          {it.depth === 0 ? (
                            <IconBtn label={`Put "${it.label}" under the item above`} onClick={() => indent(i)} disabled={i === 0 || blockLen(flat, i) > 1}>
                              <IndentIncrease />
                            </IconBtn>
                          ) : (
                            <IconBtn label={`Move "${it.label}" to the top level`} onClick={() => outdent(i)}>
                              <IndentDecrease />
                            </IconBtn>
                          )}
                          <IconBtn label={`Remove "${it.label}" from the menu`} onClick={() => remove(i)}>
                            <Trash2 />
                          </IconBtn>
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-3 pl-6 text-xs text-muted">
                      {p ? <span className="font-mono">/{p.isHome ? "" : p.slug}</span> : null}
                      {p && p.status === "draft" ? <span className="text-warning">Page not live: left out of the live menu</span> : null}
                      {it.pageId && !p ? <span className="text-warning">Page not in this website</span> : null}
                      <label className="flex items-center gap-1">
                        <input type="checkbox" className="size-3.5 accent-brand" checked={!!it.newTab} onChange={(e) => patch(i, { newTab: e.target.checked })} disabled={!edit} /> New tab
                      </label>
                    </div>
                  </li>
                );
              })}
            </ol>
            {flat.length === 0 ? <p className="text-sm text-muted">No menu items yet. Turn on &ldquo;In menu&rdquo; for pages on the Pages tab, or add them here.</p> : null}
            {edit ? (
              <div className="flex flex-wrap gap-2 pt-1">
                <Select
                  aria-label="Add a page to the menu"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) add(e.target.value);
                  }}
                  className="w-auto"
                >
                  <option value="">+ Add a page…</option>
                  {pages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </Select>
                <Button variant="secondary" size="sm" onClick={() => add(null)}>
                  <Plus /> Custom link
                </Button>
              </div>
            ) : null}
          </CardBody>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Button" description="A highlighted button at the end of the menu, like “Book a call”." />
            <CardBody>
              {cta ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Input aria-label="Button label" value={cta.label} maxLength={60} onChange={(e) => (setCta({ ...cta, label: e.target.value }), setDirty(true))} disabled={!edit} className="h-8 min-w-28 flex-1" />
                  <LinkPicker value={cta} pages={pages} onChange={(t) => (setCta({ ...cta, ...t }), setDirty(true))} disabled={!edit} />
                  {edit ? (
                    <IconBtn label="Remove the button" onClick={() => (setCta(null), setDirty(true))}>
                      <X />
                    </IconBtn>
                  ) : null}
                </div>
              ) : edit ? (
                <Button variant="secondary" size="sm" onClick={() => (setCta({ label: "Get started", pageId: pages[0]?.id ?? null, href: pages[0] ? null : "https://" }), setDirty(true))}>
                  <Plus /> Add a button
                </Button>
              ) : (
                <p className="text-sm text-muted">No button.</p>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Footer" />
            <CardBody className="space-y-3">
              <div>
                <Label htmlFor="footer-text">Footer text</Label>
                <Textarea id="footer-text" rows={2} maxLength={500} value={foot.text ?? ""} onChange={(e) => (setFoot({ ...foot, text: e.target.value }), setDirty(true))} disabled={!edit} placeholder={`© ${new Date().getFullYear()} ${name}`} />
              </div>
              <label className="flex items-center gap-2 text-sm text-ink">
                <input type="checkbox" className="size-4 accent-brand" checked={foot.showMenu !== false} onChange={(e) => (setFoot({ ...foot, showMenu: e.target.checked }), setDirty(true))} disabled={!edit} /> Repeat the menu links in the footer
              </label>
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted">More footer links (Privacy, Terms…)</p>
                {(foot.links ?? []).map((l, i) => (
                  <div key={l.id ?? i} className="flex flex-wrap items-center gap-1.5">
                    <Input
                      aria-label="Footer link label"
                      value={l.label}
                      maxLength={60}
                      onChange={(e) => (setFoot({ ...foot, links: foot.links!.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) }), setDirty(true))}
                      disabled={!edit}
                      className="h-8 min-w-28 flex-1"
                    />
                    <LinkPicker value={l} pages={pages} onChange={(t) => (setFoot({ ...foot, links: foot.links!.map((x, j) => (j === i ? { ...x, ...t } : x)) }), setDirty(true))} disabled={!edit} />
                    {edit ? (
                      <IconBtn label={`Remove "${l.label}"`} onClick={() => (setFoot({ ...foot, links: foot.links!.filter((_, j) => j !== i) }), setDirty(true))}>
                        <X />
                      </IconBtn>
                    ) : null}
                  </div>
                ))}
                {edit ? (
                  <Button variant="secondary" size="sm" onClick={() => (setFoot({ ...foot, links: [...(foot.links ?? []), { id: newId(), label: "Privacy policy", pageId: null, href: "https://" }] }), setDirty(true))}>
                    <Plus /> Add a footer link
                  </Button>
                ) : null}
              </div>
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  );
}

function IconBtn({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className="inline-flex size-7 items-center justify-center rounded-md text-subtle hover:bg-surface-muted hover:text-ink disabled:opacity-30 [&_svg]:size-3.5">
      {children}
    </button>
  );
}

/** A page of the website, or a custom address (https://…, /path, #anchor, mailto:, tel:). */
function LinkPicker({ value, pages, onChange, disabled }: { value: Target; pages: PageOpt[]; onChange: (t: Target) => void; disabled?: boolean }) {
  const custom = !value.pageId;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      <Select
        aria-label="Links to"
        value={custom ? "__custom" : (value.pageId ?? "")}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "__custom") onChange({ pageId: null, href: value.href || "https://" });
          else {
            onChange({ pageId: v, href: null });
            if (!pages.some((p) => p.id === v)) toast.error("That page isn't in this website.");
          }
        }}
        disabled={disabled}
        className="h-8 w-auto max-w-48"
      >
        {pages.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title}
          </option>
        ))}
        {value.pageId && !pages.some((p) => p.id === value.pageId) ? <option value={value.pageId}>(page not in this website)</option> : null}
        <option value="__custom">Custom link…</option>
      </Select>
      {custom ? <Input aria-label="Link address" value={value.href ?? ""} maxLength={2000} onChange={(e) => onChange({ pageId: null, href: e.target.value })} disabled={disabled} className="h-8 w-48 font-mono text-xs" placeholder="https://" /> : null}
    </span>
  );
}
