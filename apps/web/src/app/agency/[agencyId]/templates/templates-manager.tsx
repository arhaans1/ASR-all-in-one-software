"use client";

import { Camera, Download, Layers, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { captureSnapshotAction, deleteSnapshotAction, loadSnapshotAction } from "@/app/permission-actions";
import { Badge, Button, Card, Checkbox, EmptyState, Input, Label, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

type Snapshot = { id: string; name: string; description: string | null; source_name: string | null; counts: Record<string, number>; created_at: string; plans: number };
const DATE = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "medium" });
const LABELS: Record<string, string> = {
  custom_field_definitions: "fields",
  custom_values: "values",
  pipelines: "pipelines",
  forms: "forms",
  pages: "pages",
  workflows: "automations",
  funnels: "funnels",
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

  const create = canManage ? (
    <Button onClick={() => setOpen(true)}>
      <Camera /> New template
    </Button>
  ) : null;

  return (
    <>
      <div className="mb-4 flex justify-end">{create}</div>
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
                    From {s.source_name ?? "a deleted account"} · {DATE.format(new Date(s.created_at))}
                    {s.plans ? ` · loaded by ${s.plans} ${s.plans === 1 ? "plan" : "plans"}` : ""}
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
              {canManage && accounts.length ? (
                <Button size="sm" variant="secondary" className="mt-3" onClick={() => (setLoading(s), setTarget(""))}>
                  <Download /> Load into an account
                </Button>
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
            <p className="text-xs text-muted">Anything a picked item depends on comes along (a funnel brings its pages, forms and automations).</p>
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
