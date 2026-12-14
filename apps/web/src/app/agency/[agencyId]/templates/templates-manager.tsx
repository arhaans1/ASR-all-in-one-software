"use client";

import { Camera, Copy, Download, Layers, Link2, RefreshCw, Send, Share2, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { captureSnapshotAction, deleteSnapshotAction, importSharedSnapshotAction, loadSnapshotAction, pushSnapshotAction, refreshSnapshotAction, shareSnapshotAction } from "@/app/permission-actions";
import { Badge, Button, Card, Checkbox, EmptyState, Input, Label, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

type Snapshot = {
  id: string;
  name: string;
  description: string | null;
  source_name: string | null;
  source_live: boolean;
  counts: Record<string, number>;
  created_at: string;
  plans: number;
  version: number;
  refreshed_at: string | null;
  accounts: number;
  share_token: string | null;
  imported_from: string | null;
  /** Client accounts with copies from this template, with the version they last got. */
  copies: { id: string; name: string; version: number }[];
};
type PushResult = { sub_account_id: string; name: string; added?: number; updated?: number; unchanged?: number; kept?: number; live?: number; error?: string };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const DATE = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "medium" });
const LABELS: Record<string, string> = {
  custom_field_definitions: "fields",
  custom_values: "values",
  pipelines: "pipelines",
  forms: "forms",
  pages: "pages",
  workflows: "automations",
  funnels: "funnels",
  calendars: "calendars",
  products: "products",
  brand_kits: "brand kit",
};

export function TemplatesManager({ agencyId, snapshots, accounts, categories, canManage }: { agencyId: string; snapshots: Snapshot[]; accounts: { id: string; name: string }[]; categories: { key: string; label: string }[]; canManage: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [source, setSource] = useState(accounts[0]?.id ?? "");
  const [picked, setPicked] = useState<string[]>(categories.map((c) => c.key));
  const [busy, start] = useTransition();
  const router = useRouter();
  const [loading, setLoading] = useState<Snapshot | null>(null);
  const [target, setTarget] = useState("");
  const [pushing, setPushing] = useState<Snapshot | null>(null);
  const [pushTo, setPushTo] = useState<string[]>([]);
  const [results, setResults] = useState<PushResult[] | null>(null);
  const [sharing, setSharing] = useState<Snapshot | null>(null);
  const [importing, setImporting] = useState(false);
  const [link, setLink] = useState("");
  const shareUrl = (token: string) => `${typeof window === "undefined" ? "" : window.location.origin}/templates/shared/${token}`;
  const sharedNow = sharing ? (snapshots.find((x) => x.id === sharing.id) ?? sharing) : null;
  const toggleShare = (snap: Snapshot, on: boolean) =>
    start(async () => {
      const res = await shareSnapshotAction(agencyId, snap.id, on);
      if (!res.ok) return void toast.error(res.error);
      toast.success(on ? "Share link ready." : "Sharing stopped: the link no longer works.");
      router.refresh();
    });

  const create = canManage ? (
    <Button onClick={() => setOpen(true)}>
      <Camera /> New template
    </Button>
  ) : null;

  return (
    <>
      <div className="mb-4 flex justify-end gap-2">
        {canManage ? (
          <Button variant="secondary" onClick={() => (setImporting(true), setLink(""))}>
            <Link2 /> Import from a link
          </Button>
        ) : null}
        {create}
      </div>
      {snapshots.length === 0 ? (
        <EmptyState icon={Layers} title="No templates yet" action={create}>
          Set up one client account the way you like it, then save it as a template to start new clients from the same setup.
        </EmptyState>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {snapshots.map((s) => (
            <Card key={s.id} className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-semibold text-ink">{s.name}</p>
                  <p className="text-xs text-muted">
                    {s.imported_from ? `Imported from ${s.imported_from}` : `From ${s.source_name ?? "a deleted account"}`} · {DATE.format(new Date(s.created_at))}
                    {s.plans ? ` · loaded by ${s.plans} ${s.plans === 1 ? "plan" : "plans"}` : ""}
                  </p>
                  <p className="text-xs text-muted" data-template-version={s.version}>
                    Version {s.version}
                    {s.refreshed_at ? ` · refreshed ${DATE.format(new Date(s.refreshed_at))}` : ""}
                    {s.accounts ? ` · in ${plural(s.accounts, "account")}` : ""}
                    {s.share_token ? " · shared by link" : ""}
                  </p>
                </div>
                {canManage ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Delete ${s.name}`}
                    disabled={busy}
                    onClick={() => {
                      const plans = s.plans ? ` ${s.plans === 1 ? "A plan loads it" : `${s.plans} plans load it`}: new accounts on ${s.plans === 1 ? "that plan" : "those plans"} start blank.` : "";
                      if (!confirm(`Delete the template “${s.name}”?${plans} Accounts already made from it keep their setup.`)) return;
                      start(async () => {
                        const res = await deleteSnapshotAction(agencyId, s.id);
                        if (!res.ok) return void toast.error(res.error);
                        toast.success("Template deleted.");
                        router.refresh();
                      });
                    }}
                  >
                    <Trash2 />
                  </Button>
                ) : null}
              </div>
              {s.description ? <p className="mt-2 text-sm text-muted">{s.description}</p> : null}
              {canManage ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  {accounts.length ? (
                    <Button size="sm" variant="secondary" onClick={() => (setLoading(s), setTarget(""))}>
                      <Download /> Load into an account
                    </Button>
                  ) : null}
                  {s.source_live ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        if (!confirm(`Refresh “${s.name}” from ${s.source_name}? It's saved again as it is there now (version ${s.version + 1}). Accounts made from it change only when you push the update.`)) return;
                        start(async () => {
                          const res = await refreshSnapshotAction(agencyId, s.id);
                          if (!res.ok) return void toast.error(res.error);
                          toast.success(`Refreshed: version ${res.data}.`);
                          router.refresh();
                        });
                      }}
                    >
                      <RefreshCw /> Refresh from {s.source_name}
                    </Button>
                  ) : null}
                  <Button size="sm" variant="secondary" onClick={() => setSharing(s)} data-template-share={s.share_token ? "on" : "off"}>
                    <Share2 /> Share
                  </Button>
                  {s.copies.length ? (
                    <Button size="sm" variant="secondary" onClick={() => (setPushing(s), setPushTo(s.copies.filter((c) => c.version < s.version).map((c) => c.id)), setResults(null))}>
                      <Send /> Push update
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-1.5">
                {Object.entries(LABELS)
                  .filter(([k]) => s.counts[k])
                  .map(([k, label]) => (
                    <Badge key={k} tone="neutral">
                      {s.counts[k]} {label}
                    </Badge>
                  ))}
              </div>
            </Card>
          ))}
        </div>
      )}
      <Dialog
        open={loading !== null}
        onOpenChange={(o) => (o ? null : setLoading(null))}
        title={`Load “${loading?.name ?? ""}” into an account`}
        description="Adds the template's items to the account as drafts: pages unpublished, automations and funnels off. Nothing in the account is changed or removed."
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const snap = loading;
            if (!snap || !target) return;
            start(async () => {
              const res = await loadSnapshotAction(agencyId, snap.id, target);
              if (!res.ok) return void toast.error(res.error);
              toast.success(`Loaded into ${accounts.find((a) => a.id === target)?.name ?? "the account"}.`);
              setLoading(null);
              router.refresh();
            });
          }}
        >
          <div>
            <Label htmlFor="load-target">Client account</Label>
            <Select id="load-target" value={target} onChange={(e) => setTarget(e.target.value)} required>
              <option value="">Pick an account…</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </div>
          <p className="text-xs text-muted">
            Custom fields and values the account already has (same key) keep the account&apos;s own. A page address or funnel name that&apos;s taken gets a number added.
            Loading twice adds a second copy.
          </p>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy || !target}>
              Load template
            </Button>
          </div>
        </form>
      </Dialog>
      <Dialog
        open={pushing !== null}
        onOpenChange={(o) => (o ? null : setPushing(null))}
        title={`Push “${pushing?.name ?? ""}” version ${pushing?.version ?? ""}`}
        description="Brings the template as it is now into the accounts you pick."
      >
        {results ? (
          <div className="space-y-3" data-push-results="">
            <ul className="divide-y divide-line text-sm">
              {results.map((r) => (
                <li key={r.sub_account_id} className="py-2" data-push-result={r.name}>
                  <p className="font-medium text-ink">{r.name}</p>
                  {r.error ? (
                    <p className="text-danger">Not updated: {r.error}</p>
                  ) : (
                    <p className="text-muted">
                      {[
                        `${r.updated ?? 0} updated`,
                        `${r.added ?? 0} added`,
                        r.kept ? `${r.kept} kept (changed in the account)` : null,
                        r.live ? `${r.live} left alone (switched on or published)` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </li>
              ))}
            </ul>
            <div className="flex justify-end">
              <Button onClick={() => setPushing(null)}>Done</Button>
            </div>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const snap = pushing;
              if (!snap || !pushTo.length) return;
              start(async () => {
                const res = await pushSnapshotAction(agencyId, snap.id, pushTo);
                if (!res.ok) return void toast.error(res.error);
                setResults(res.data);
                router.refresh();
              });
            }}
          >
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium text-ink">Accounts made or loaded from this template</legend>
              {pushing?.copies.map((c) => (
                <Checkbox
                  key={c.id}
                  className="flex"
                  label={`${c.name}${c.version < (pushing?.version ?? 0) ? ` · has version ${c.version}` : " · up to date"}`}
                  checked={pushTo.includes(c.id)}
                  onChange={(e) => setPushTo((p) => (e.target.checked ? [...p, c.id] : p.filter((id) => id !== c.id)))}
                />
              ))}
            </fieldset>
            <ul className="list-disc space-y-1 pl-5 text-xs text-muted">
              <li>Items nobody changed in the account are updated; ones the account changed are kept as they are.</li>
              <li>New items in the template are added as drafts. Nothing is deleted.</li>
              <li>Switched-on automations and published funnels aren&apos;t touched. Pages get the new draft; what visitors see changes when the page is published again.</li>
              <li>Forms, custom fields, custom values and pipelines have no draft, so their updates show at once.</li>
            </ul>
            <div className="flex justify-end">
              <Button type="submit" disabled={busy || !pushTo.length}>
                Push to {plural(pushTo.length, "account")}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
      <Dialog
        open={sharing !== null}
        onOpenChange={(o) => (o ? null : setSharing(null))}
        title={`Share “${sharing?.name ?? ""}”`}
        description="Anyone with the link who manages templates in another agency can import a copy into their agency, as the template is when they import it."
      >
        {sharedNow?.share_token ? (
          <div className="space-y-4">
            <div>
              <Label htmlFor="share-link">Share link</Label>
              <div className="flex gap-2">
                <Input id="share-link" readOnly value={shareUrl(sharedNow.share_token)} onFocus={(e) => e.target.select()} />
                <Button
                  type="button"
                  variant="secondary"
                  aria-label="Copy the link"
                  onClick={() => void navigator.clipboard.writeText(shareUrl(sharedNow.share_token!)).then(() => toast.success("Link copied."), () => toast.error("Couldn't copy: select the link and copy it."))}
                >
                  <Copy />
                </Button>
              </div>
            </div>
            <ul className="list-disc space-y-1 pl-5 text-xs text-muted">
              <li>Secrets aren&apos;t shared: webhook secrets, custom webhook header values and custom values&apos; values are left empty in the copy.</li>
              <li>Refreshing this template doesn&apos;t change copies already imported; new imports get the template as it is then.</li>
            </ul>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" disabled={busy} onClick={() => confirm("Make a new link? The current link stops working.") && toggleShare(sharedNow, true)}>
                New link
              </Button>
              <Button variant="danger" disabled={busy} onClick={() => toggleShare(sharedNow, false)}>
                Stop sharing
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-muted">Sharing is off. Turn it on to get a link you can send to another agency.</p>
            <div className="flex justify-end">
              <Button disabled={busy || !sharedNow} onClick={() => sharedNow && toggleShare(sharedNow, true)}>
                <Share2 /> Turn on share link
              </Button>
            </div>
          </div>
        )}
      </Dialog>
      <Dialog open={importing} onOpenChange={setImporting} title="Import a shared template" description="Paste the share link another agency sent you. A copy goes into your Templates.">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const res = await importSharedSnapshotAction(agencyId, link);
              if (!res.ok) return void toast.error(res.error);
              toast.success("Template imported.");
              setImporting(false);
              router.refresh();
            });
          }}
        >
          <div>
            <Label htmlFor="import-link">Share link</Label>
            <Input id="import-link" value={link} onChange={(e) => setLink(e.target.value)} required placeholder="https://…/templates/shared/…" />
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy || !link.trim()}>
              Import template
            </Button>
          </div>
        </form>
      </Dialog>
      <Dialog open={open} onOpenChange={setOpen} title="New template" description="What to copy from the account, as it is right now. New accounts get drafts: pages unpublished, automations off.">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const res = await captureSnapshotAction(agencyId, { name, sourceSubAccountId: source, categories: picked });
              if (!res.ok) return void toast.error(res.error);
              toast.success("Template saved.");
              setOpen(false);
              setName("");
              router.refresh();
            });
          }}
        >
          <div>
            <Label htmlFor="snap-name">Name</Label>
            <Input id="snap-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder="e.g. Clinic starter" />
          </div>
          <div>
            <Label htmlFor="snap-source">Copy from</Label>
            <Select id="snap-source" value={source} onChange={(e) => setSource(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </div>
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium text-ink">Include</legend>
            {categories.map((c) => (
              <Checkbox
                key={c.key}
                className="flex"
                label={c.label}
                checked={picked.includes(c.key)}
                onChange={(e) => setPicked((p) => (e.target.checked ? [...p, c.key] : p.filter((k) => k !== c.key)))}
              />
            ))}
            <p className="text-xs text-muted">
              Anything a picked item depends on comes along (a funnel brings its pages, forms and automations), with the calendars and products they use and
              the account&apos;s brand kit.
            </p>
          </fieldset>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy || !picked.length || !source}>
              Save template
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
