"use client";

import {
  COMM_WEBHOOK_CHAT_LABELS,
  COMM_WEBHOOK_CHAT_TYPES,
  COMM_WEBHOOK_SIGNATURE_HEADER,
  type CommWebhook,
  type CommWebhookChatType,
  type CommWebhookFilterMode,
} from "@asr/core/comm-webhooks-client";
import { KeyRound, Pencil, Plus, Send, Trash2, Webhook } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useOptimistic, useState, useTransition, type FormEvent } from "react";
import { CopyLink } from "@/components/copy-link";
import { Badge, Button, Card, CardHeader, Checkbox, EmptyState, Field, Input, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { createWebhookAction, deleteWebhookAction, rotateWebhookSecretAction, testWebhookAction, updateWebhookAction } from "./actions";

type Client = { id: string; name: string };
type Scope = CommWebhook["scope"];

export function WebhooksPanel({ agencyId, webhooks, canManageAgency, clients }: { agencyId: string; webhooks: CommWebhook[]; canManageAgency: boolean; clients: Client[] }) {
  const [form, setForm] = useState<{ scope: Scope; edit?: CommWebhook } | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const sections: { scope: Scope; title: string; description: string }[] = [
    { scope: "personal", title: "Your webhooks", description: "Only chats you can open yourself. Nobody else sees or changes these." },
    ...(canManageAgency ? [{ scope: "agency" as const, title: "Agency-wide webhooks", description: "Every client chat and Internal Team, managed by the agency's owners. Direct messages are never included." }] : []),
  ];
  return (
    <div className="space-y-6">
      {sections.map((s) => {
        const list = webhooks.filter((w) => w.scope === s.scope);
        return (
          <Card key={s.scope} data-webhooks={s.scope}>
            <CardHeader title={s.title} description={s.description} actions={<Button size="sm" onClick={() => setForm({ scope: s.scope })}><Plus /> New webhook</Button>} />
            {list.length ? (
              <ul className="divide-y divide-line">
                {list.map((w) => <WebhookRow key={w.id} agencyId={agencyId} webhook={w} clients={clients} onEdit={() => setForm({ scope: s.scope, edit: w })} onSecret={setSecret} />)}
              </ul>
            ) : (
              <EmptyState icon={Webhook} title="No webhooks yet" className="border-0 py-10 shadow-none">Add one to wake a bot, or tell another app, when a message arrives.</EmptyState>
            )}
          </Card>
        );
      })}
      <p className="text-xs text-muted">
        Each request is signed in the <code>{COMM_WEBHOOK_SIGNATURE_HEADER}</code> header as <code>t=…,v1=…</code>: v1 is the HMAC-SHA256 (hex) of the time, a dot and the raw body, made with the signing secret.
      </p>
      {form ? <WebhookForm key={form.edit?.id ?? form.scope} agencyId={agencyId} scope={form.scope} edit={form.edit} clients={clients} onClose={() => setForm(null)} onSecret={setSecret} /> : null}
      <Dialog open={!!secret} onOpenChange={(open) => !open && setSecret(null)} title="Copy the signing secret" description="It's shown only this once. Paste it into the app that receives the webhook.">
        {secret ? <CopyLink url={secret} label="Signing secret" /> : null}
        <div className="mt-5 flex justify-end"><Button onClick={() => setSecret(null)}>Done</Button></div>
      </Dialog>
    </div>
  );
}

function filterText(w: CommWebhook, clients: Client[]): string {
  const names = (ids: string[]) => {
    const known = ids.map((id) => clients.find((c) => c.id === id)?.name ?? "a client you can't open");
    return known.length > 3 ? `${known.slice(0, 3).join(", ")} and ${known.length - 3} more` : known.join(", ");
  };
  if (w.clientFilterMode === "selected") return `Only ${names(w.includedSubAccountIds) || "no clients"}`;
  return w.excludedSubAccountIds.length ? `All clients except ${names(w.excludedSubAccountIds)}` : "All clients";
}

/** The browser's own time, after it loads (the server doesn't know the time zone). */
function When({ at }: { at: string }) {
  const [text, setText] = useState("");
  useEffect(() => setText(new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })), [at]);
  return <time dateTime={at}>{text}</time>;
}

function WebhookRow({ agencyId, webhook: w, clients, onEdit, onSecret }: { agencyId: string; webhook: CommWebhook; clients: Client[]; onEdit: () => void; onSecret: (secret: string) => void }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [on, setOn] = useOptimistic(w.enabled); // the switch moves at once; back if it's refused
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  /** Runs one action; its error (or `done`'s words) shows under the row. */
  const act = <T,>(run: () => Promise<{ ok: true; data: T } | { ok?: false; error: string }>, done?: (data: T) => { ok: boolean; text: string } | null, first?: () => void) =>
    start(async () => {
      first?.();
      setNote(null);
      const r = await run();
      setNote("error" in r ? { ok: false, text: r.error } : (done?.(r.data) ?? null));
      router.refresh();
    });
  const failed = w.lastDeliveredAt && w.lastError;
  return (
    <li className="px-5 py-4" data-webhook={w.name}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <p className="flex flex-wrap items-center gap-2 font-medium text-ink">
            {w.name}
            {!w.enabled ? <Badge>Off</Badge> : failed ? <Badge tone="danger">Last delivery failed</Badge> : w.lastDeliveredAt ? <Badge tone="success">Working</Badge> : <Badge tone="brand">Nothing sent yet</Badge>}
          </p>
          <p className="mt-0.5 truncate text-sm text-muted" title={w.url}>{w.url}</p>
          <p className="mt-1 text-sm text-muted">
            {filterText(w, clients)} · {w.chatTypes.map((t) => COMM_WEBHOOK_CHAT_LABELS[t]).join(", ")}
            {w.scope === "personal" ? (w.skipOwnMessages ? " · Skips your own messages" : " · Includes your own messages") : ""}
          </p>
          <p className="mt-1 text-xs text-muted">
            Secret ••••{w.secretLast4}
            {w.lastDeliveredAt ? <> · Last sent <When at={w.lastDeliveredAt} />: <span className={failed ? "text-danger" : undefined}>{w.lastError ?? `HTTP ${w.lastStatusCode}`}</span></> : null}
          </p>
        </div>
        <Checkbox label="On" aria-label={`${w.name} on`} checked={on} disabled={busy} onChange={(e) => {
          const enabled = e.currentTarget.checked;
          act(() => updateWebhookAction(agencyId, w.id, { enabled }), undefined, () => setOn(enabled));
        }} />
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => act(() => testWebhookAction(agencyId, w.id), (r) => ({ ok: r.ok, text: r.ok ? `Test ping delivered (HTTP ${r.status}).` : `Test ping failed: ${r.error}.` }))}><Send /> Send test ping</Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={onEdit}><Pencil /> Edit</Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => {
          if (window.confirm(`Make a new signing secret for “${w.name}”? The old one stops working at once.`)) act(() => rotateWebhookSecretAction(agencyId, w.id), (r) => (onSecret(r.signingSecret), null));
        }}><KeyRound /> New secret</Button>
        <Button size="sm" variant="danger" disabled={busy} onClick={() => {
          if (window.confirm(`Delete “${w.name}”? Nothing more is sent to its address.`)) act(() => deleteWebhookAction(agencyId, w.id));
        }}><Trash2 /> Delete</Button>
      </div>
      {note ? <p role="status" className={`mt-2 text-sm ${note.ok ? "text-success" : "text-danger"}`}>{note.text}</p> : null}
    </li>
  );
}

function WebhookForm({ agencyId, scope, edit, clients, onClose, onSecret }: { agencyId: string; scope: Scope; edit?: CommWebhook; clients: Client[]; onClose: () => void; onSecret: (secret: string) => void }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(edit?.name ?? "");
  const [url, setUrl] = useState(edit?.url ?? "");
  const [mode, setMode] = useState<CommWebhookFilterMode>(edit?.clientFilterMode ?? "all");
  // Each way of filtering keeps its own list, so switching back and forth loses nothing.
  const [included, setIncluded] = useState(edit?.includedSubAccountIds ?? []);
  const [excluded, setExcluded] = useState(edit?.excludedSubAccountIds ?? []);
  const [types, setTypes] = useState<CommWebhookChatType[]>(edit?.chatTypes ?? ["client"]);
  const [skipOwn, setSkipOwn] = useState(edit?.skipOwnMessages ?? true);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = mode === "selected" ? [included, setIncluded] : [excluded, setExcluded];
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const shown = clients.filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(null);
      const input = { name, url, clientFilterMode: mode, includedSubAccountIds: included, excludedSubAccountIds: excluded, chatTypes: types, skipOwnMessages: skipOwn };
      const r = edit ? await updateWebhookAction(agencyId, edit.id, input) : await createWebhookAction(agencyId, scope, input);
      if ("error" in r) return setError(r.error);
      onClose();
      if (r.data) onSecret(r.data.signingSecret);
      router.refresh();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} wide title={edit ? "Edit webhook" : scope === "agency" ? "New agency-wide webhook" : "New webhook"} description="Chat messages are sent to this address, so only use one you trust.">
      <form onSubmit={submit} className="space-y-5">
        <Field label="Name" name="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder="Grok Bot" />
        <Field label="Address" name="url" type="url" hint="Starts with https://" value={url} onChange={(e) => setUrl(e.target.value)} required maxLength={2000} placeholder="https://" />
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-ink">Chats</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {COMM_WEBHOOK_CHAT_TYPES.filter((t) => scope === "personal" || t !== "dm").map((t) => (
              <Checkbox key={t} label={COMM_WEBHOOK_CHAT_LABELS[t]} checked={types.includes(t)} onChange={() => setTypes(toggle(types, t))} />
            ))}
          </div>
          {scope === "agency" && types.includes("group") ? <p className="mt-1.5 text-xs text-muted">Only groups that an agency owner is in.</p> : null}
        </fieldset>
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-ink">Clients</legend>
          <Select aria-label="Which clients" value={mode} onChange={(e) => setMode(e.target.value as CommWebhookFilterMode)}>
            <option value="all">All clients except…</option>
            <option value="selected">Only selected clients</option>
          </Select>
          <div className="mt-2 rounded-lg border border-line">
            <div className="border-b border-line p-2"><Input type="search" aria-label="Find a client" placeholder="Find a client" value={query} onChange={(e) => setQuery(e.target.value)} /></div>
            <div className="max-h-48 space-y-0.5 overflow-y-auto p-2" data-webhook-clients>
              {shown.map((c) => <Checkbox key={c.id} label={c.name} className="flex rounded-md px-2 py-1 hover:bg-surface-muted" checked={picked.includes(c.id)} onChange={() => setPicked(toggle(picked, c.id))} />)}
              {!shown.length ? <p className="px-2 py-1 text-sm text-muted">No clients match.</p> : null}
            </div>
          </div>
          <p className="mt-1.5 text-xs text-muted">
            {mode === "selected" ? `${picked.length} selected. Other clients send nothing.` : picked.length ? `${picked.length} left out. They send nothing.` : "Nobody is left out. New clients are included too."}
          </p>
        </fieldset>
        {scope === "personal" ? <Checkbox label="Skip my own messages, so a bot posting as me never answers itself" checked={skipOwn} onChange={(e) => setSkipOwn(e.target.checked)} /> : (
          <p className="text-xs text-muted">Sends everyone&apos;s messages, a bot&apos;s own too. For a bot that replies, use a personal webhook made by the person it posts as.</p>
        )}
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !types.length}>{busy ? "Saving…" : edit ? "Save changes" : "Create webhook"}</Button>
        </div>
      </form>
    </Dialog>
  );
}
