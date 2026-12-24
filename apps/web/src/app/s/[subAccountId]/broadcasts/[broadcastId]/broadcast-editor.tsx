"use client";

import { Check, FlaskConical, Loader2, Send, Trash2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { LibraryLinkPicker } from "@/components/library-link-picker";
import { ActionForm, SubmitButton } from "@/components/action-form";
import type { TemplateChoice } from "@asr/core";
import { Button, Card, CardBody, CardHeader, Input, Label, Select, Textarea } from "@/components/ui";
import { emptyTemplateValue, TemplatePicker, type TemplateValue } from "@/components/whatsapp/template-picker";
import { Dialog } from "@/components/ui/overlay";
import { designIsEmpty, EmailDesigner } from "@/components/email-designer";
import { fromLocalInput } from "@/lib/zone-time";
import { emptyEmailDesign, renderEmailText, type EmailDesign } from "@asr/core/email-design";
import { deleteBroadcastAction, duplicateBroadcastAction, saveBroadcastAction, startBroadcastAction, testBroadcastAction } from "../actions";
import { DuplicateButton } from "@/components/duplicate-button";

type AbTest = { subject: string; body: string; testPercent: number; winnerBy: "opens" | "clicks"; waitHours: number };
const AB_PERCENTS = [10, 20, 30, 40, 50, 100];
const AB_HOURS = [1, 2, 4, 8, 12, 24, 48, 72];
const newAbTest = (): AbTest => ({ subject: "", body: "", testPercent: 20, winnerBy: "opens", waitHours: 4 });

type B = { abTest: AbTest | null; id: string; name: string; channel: "email" | "whatsapp"; template: TemplateValue | null; subject: string; body: string; design: EmailDesign | null; templateId: string | null; audience: { tags: string[]; excludeTags: string[]; smartListId?: string | null; resend?: { broadcastId: string; who: "not_opened" | "not_clicked" } | null; contactIds?: string[] | null } };

function TagPicker({ label, value, onChange, all }: { label: string; value: string[]; onChange: (v: string[]) => void; all: string[] }) {
  const [draft, setDraft] = useState("");
  const add = (t: string) => {
    const tag = t.trim();
    if (tag && !value.some((v) => v.toLowerCase() === tag.toLowerCase())) onChange([...value, tag]);
    setDraft("");
  };
  return (
    <div>
      <Label>{label}</Label>
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-line bg-surface p-1.5">
        {value.map((t) => (
          <span key={t} className="inline-flex items-center gap-1 rounded-full bg-brand/10 px-2 py-0.5 text-xs text-brand">
            {t}
            <button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(value.filter((x) => x !== t))}><X className="size-3" /></button>
          </span>
        ))}
        <input
          list={`${label}-tags`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              add(draft);
            }
          }}
          onBlur={() => draft && add(draft)}
          placeholder={value.length ? "" : "Type a tag…"}
          aria-label={label}
          className="min-w-24 flex-1 bg-transparent px-1 text-sm outline-none"
        />
        <datalist id={`${label}-tags`}>{all.map((t) => <option key={t} value={t} />)}</datalist>
      </div>
    </div>
  );
}

export function BroadcastEditor({
  subAccountId,
  broadcast,
  tags,
  initialSize,
  templates,
  hasWhatsApp,
  timeZone,
  smartLists = [],
  resendOf = null,
  myEmail = "",
}: {
  subAccountId: string;
  broadcast: B;
  tags: string[];
  initialSize: number;
  templates: TemplateChoice[];
  hasWhatsApp: boolean;
  timeZone: string;
  smartLists?: { id: string; name: string }[];
  /** For a resend: the earlier broadcast's name. */
  resendOf?: string | null;
  /** The signed-in person's email: where a test goes unless they change it. */
  myEmail?: string;
}) {
  const router = useRouter();
  const [b, setB] = useState(broadcast);
  const [size, setSize] = useState(initialSize);
  const [dirty, setDirty] = useState(false);
  const [when, setWhen] = useState("");
  const [confirmSend, setConfirmSend] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [testTo, setTestTo] = useState(myEmail);
  const [pending, start] = useTransition();
  const set = (patch: Partial<B>) => {
    setB((x) => ({ ...x, ...patch }));
    setDirty(true);
  };
  const setAudience = (patch: Partial<B["audience"]>) => {
    const next = { ...b, audience: { ...b.audience, ...patch } };
    setB(next);
    setDirty(true);
    start(async () => {
      const res = await saveBroadcastAction(subAccountId, b.id, payload(next));
      if (res.ok) {
        setSize(res.data);
        setDirty(false);
      } else toast.error(res.error);
    });
  };
  const resend = b.audience.resend ?? null;
  const picked = b.audience.contactIds ?? null;
  const narrowed = !!(b.audience.smartListId || resend || picked);
  const setAudienceChannel = (channel: "email" | "whatsapp") => {
    const next = { ...b, channel, template: channel === "whatsapp" ? (b.template ?? emptyTemplateValue) : b.template };
    setB(next);
    setDirty(true);
    start(async () => {
      const res = await saveBroadcastAction(subAccountId, b.id, { ...next, template: next.template?.name ? next.template : null });
      if (res.ok) {
        setSize(res.data);
        setDirty(false);
      }
    });
  };
  const payload = (x: B) => ({ ...x, template: x.template?.name ? x.template : null });
  const save = () =>
    start(async () => {
      const res = await saveBroadcastAction(subAccountId, b.id, payload(b));
      if (!res.ok) return void toast.error(res.error);
      setSize(res.data);
      setDirty(false);
      toast.success("Saved.");
    });
  const sendTest = () =>
    start(async () => {
      const res = await testBroadcastAction(subAccountId, b.id, payload(b), testTo);
      if (!res.ok) return void toast.error(res.error);
      setDirty(false);
      setTestOpen(false);
      toast.success(`Test sent to ${res.data.join(", ")}.`);
    });
  const send = () =>
    start(async () => {
      const res = await startBroadcastAction(subAccountId, b.id, payload(b), when ? fromLocalInput(when, timeZone) : null);
      setConfirmSend(false);
      if (!res.ok) return void toast.error(res.error);
      toast.success(when ? `Scheduled for ${res.data} contacts.` : `Sending to ${res.data} contacts.`);
      router.refresh();
    });

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Input value={b.name} onChange={(e) => set({ name: e.target.value })} aria-label="Broadcast name" className="h-10 max-w-sm text-base font-semibold" />
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="ghost" className="text-danger" onClick={() => setConfirmDelete(true)}><Trash2 /> Delete</Button>
          <DuplicateButton action={duplicateBroadcastAction.bind(null, subAccountId, b.id)} dirty={dirty} />
          <Button size="sm" variant="secondary" onClick={save} disabled={pending || !dirty}>{pending ? <Loader2 className="animate-spin" /> : <Check />} {dirty ? "Save draft" : "Saved"}</Button>
          {b.channel === "email" ? (
            <Button size="sm" variant="secondary" onClick={() => setTestOpen(true)} disabled={pending || !b.subject.trim() || (b.design ? designIsEmpty(b.design) : !b.body.trim())}><FlaskConical /> Send test</Button>
          ) : null}
          <Button size="sm" onClick={() => setConfirmSend(true)} disabled={pending || (b.channel === "email" ? !b.subject.trim() || (b.design ? designIsEmpty(b.design) : !b.body.trim()) || (!!b.abTest && !b.abTest.subject.trim()) : !b.template?.name)}><Send /> Send…</Button>
        </div>
      </div>
      <div className={b.design && b.channel === "email" ? "grid gap-6" : "grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]"}>
        <div className="space-y-4">
        {(hasWhatsApp || b.channel === "whatsapp") && !resend ? (
          <div className="max-w-xs">
            <Label htmlFor="bc-channel">Send as</Label>
            <Select id="bc-channel" value={b.channel} onChange={(e) => setAudienceChannel(e.target.value as "email")}>
              <option value="email">Email</option>
              <option value="whatsapp">WhatsApp (approved template)</option>
            </Select>
          </div>
        ) : null}
        {b.channel === "whatsapp" ? (
          <Card>
            <CardHeader title="WhatsApp template" description="Through the official WhatsApp API, to contacts with a phone number. Meta bills each conversation to your account." />
            <CardBody>
              <TemplatePicker templates={templates} value={b.template ?? emptyTemplateValue} onChange={(v) => set({ template: v })} merge manageHref={`/s/${subAccountId}/conversations/templates`} idPrefix="bc" />
            </CardBody>
          </Card>
        ) : (
        <Card>
          <CardHeader
            title="Email"
            description="Your business name, postal address and an unsubscribe link are added at the bottom automatically."
            actions={
              <div className="flex rounded-lg border border-line p-0.5 text-xs">
                <button type="button" aria-pressed={!b.design} className={`rounded-md px-2.5 py-1 ${b.design ? "text-muted" : "bg-brand/10 font-medium text-brand"}`} onClick={() => b.design && set({ body: renderEmailText(b.design), design: null })}>Plain text</button>
                <button type="button" aria-pressed={!!b.design} className={`rounded-md px-2.5 py-1 ${b.design ? "bg-brand/10 font-medium text-brand" : "text-muted"}`} onClick={() => !b.design && set({ design: b.body.trim() ? { ...emptyEmailDesign(), blocks: [{ id: "t0", type: "text", text: b.body.trim(), align: "left" }] } : emptyEmailDesign() })}>Designed</button>
              </div>
            }
          />
          <CardBody className="space-y-4">
            <div><Label htmlFor="subj">Subject</Label><Input id="subj" value={b.subject} onChange={(e) => set({ subject: e.target.value })} placeholder="20% off whitening this Diwali, {{contact.first_name | friend}}" /></div>
            {b.design ? (
              <EmailDesigner value={b.design} onChange={(design) => set({ design })} subject={b.subject} templates={{ subAccountId, onSubject: (subject) => set({ subject }), onTemplate: (templateId) => set({ templateId }) }} ai={{ subAccountId, onSubject: (subject) => set({ subject }) }} />
            ) : (
              <>
                <div><Label htmlFor="body">Message</Label><Textarea id="body" rows={14} value={b.body} onChange={(e) => set({ body: e.target.value })} /></div>
                <LibraryLinkPicker target={() => document.getElementById("body")} ariaLabel="Insert a link to a Library file" />
                <p className="text-xs text-muted">Merge tags: {"{{contact.first_name | there}}"}, {"{{contact.name}}"}, {"{{location.name}}"}, {"{{custom_values.…}}"}</p>
              </>
            )}
          </CardBody>
        </Card>
        )}
        {b.channel === "email" ? (
          <Card data-broadcast-ab>
            <CardHeader title="A/B test" description="Try a second subject line on part of the audience, then send the one more people open (or click) to everyone else." />
            <CardBody className="space-y-4">
              <label className="flex items-center gap-2 text-sm text-ink">
                <input type="checkbox" checked={!!b.abTest} onChange={(e) => set({ abTest: e.target.checked ? newAbTest() : null })} className="size-4 accent-brand" />
                Test a second version
              </label>
              {b.abTest ? (
                <>
                  <div><Label htmlFor="ab-subj">Subject B</Label><Input id="ab-subj" value={b.abTest.subject} onChange={(e) => set({ abTest: { ...b.abTest!, subject: e.target.value } })} placeholder="Last chance: Diwali smiles, {{contact.first_name | friend}}" /></div>
                  {b.design ? null : (
                    <div><Label htmlFor="ab-body" hint="optional">Message B</Label><Textarea id="ab-body" rows={6} value={b.abTest.body} onChange={(e) => set({ abTest: { ...b.abTest!, body: e.target.value } })} placeholder="Leave empty to send the same message with both subjects." /><LibraryLinkPicker className="mt-2" target={() => document.getElementById("ab-body")} ariaLabel="Insert a link to a Library file in message B" /></div>
                  )}
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <Label htmlFor="ab-percent">Test on</Label>
                      <Select id="ab-percent" value={String(b.abTest.testPercent)} onChange={(e) => set({ abTest: { ...b.abTest!, testPercent: Number(e.target.value) } })}>
                        {AB_PERCENTS.map((n) => <option key={n} value={n}>{n === 100 ? "Everyone (half A, half B)" : `${n}% of the audience`}</option>)}
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="ab-by">Winner by</Label>
                      <Select id="ab-by" value={b.abTest.winnerBy} onChange={(e) => set({ abTest: { ...b.abTest!, winnerBy: e.target.value as "opens" } })}>
                        <option value="opens">More opens</option>
                        <option value="clicks">More clicks</option>
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="ab-wait">Pick it after</Label>
                      <Select id="ab-wait" value={String(b.abTest.waitHours)} onChange={(e) => set({ abTest: { ...b.abTest!, waitHours: Number(e.target.value) } })}>
                        {AB_HOURS.map((n) => <option key={n} value={n}>{n === 1 ? "1 hour" : `${n} hours`}</option>)}
                      </Select>
                    </div>
                  </div>
                  <p className="text-xs text-muted">
                    {b.abTest.testPercent === 100
                      ? "Half get version A and half version B; the winner is shown on the results."
                      : `${b.abTest.testPercent / 2}% get version A and ${b.abTest.testPercent / 2}% version B. After ${b.abTest.waitHours === 1 ? "1 hour" : `${b.abTest.waitHours} hours`} the rest get the version with more ${b.abTest.winnerBy}; a tie sends A.`}{" "}
                    Opens and clicks are counted with the built-in email service; with a connected mailbox there's nothing to compare, so A goes out.
                  </p>
                </>
              ) : null}
            </CardBody>
          </Card>
        ) : null}
        </div>
        <Card className="h-fit">
          <CardHeader title="Who gets it" />
          <CardBody className="space-y-4">
            {resend ? (
              <div data-broadcast-resend>
                <Label htmlFor="bc-resend">Resend to</Label>
                <Select id="bc-resend" value={resend.who} onChange={(e) => setAudience({ resend: { ...resend, who: e.target.value as "not_opened" } })}>
                  <option value="not_opened">People who didn't open it</option>
                  <option value="not_clicked">People who didn't click a link</option>
                </Select>
                <p className="mt-1 text-xs text-muted">From “{resendOf ?? "the earlier broadcast"}”. Changing the subject line often helps.</p>
              </div>
            ) : picked ? (
              <div data-broadcast-picked="" className="rounded-lg border border-line px-3 py-2 text-sm">
                <p className="font-medium text-ink">
                  {picked.length.toLocaleString("en-IN")} {picked.length === 1 ? "contact" : "contacts"} picked on the Contacts list
                </p>
                <p className="mt-0.5 text-xs text-muted">Only these contacts get it (tags below can narrow it further).</p>
                <button type="button" className="mt-1 text-xs font-medium text-brand hover:underline" onClick={() => setAudience({ contactIds: null })}>
                  Send to tags or a smart list instead
                </button>
              </div>
            ) : (
              <div>
                <Label htmlFor="bc-list" hint="optional">Smart list</Label>
                <Select id="bc-list" value={b.audience.smartListId ?? ""} onChange={(e) => setAudience({ smartListId: e.target.value || null })}>
                  <option value="">All contacts</option>
                  {smartLists.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </Select>
                {smartLists.length === 0 ? <p className="mt-1 text-xs text-muted">Save a filter on the Contacts page as a smart list to send to it here.</p> : null}
              </div>
            )}
            <TagPicker label={narrowed ? "Only those with any of these tags" : "Contacts with any of these tags"} value={b.audience.tags} onChange={(v) => setAudience({ tags: v })} all={tags} />
            <TagPicker label="Except contacts tagged" value={b.audience.excludeTags} onChange={(v) => setAudience({ excludeTags: v })} all={tags} />
            <p className="rounded-lg bg-surface-muted px-3 py-2 text-sm text-ink">
              <span className="text-lg font-semibold">{size}</span> {size === 1 ? "contact" : "contacts"}
              <span className="block text-xs text-muted">
                {b.channel === "whatsapp"
                  ? `${b.audience.tags.length || narrowed ? "" : "No tags chosen: everyone with a phone number. "}Contacts without a phone number are left out.`
                  : `${b.audience.tags.length || narrowed ? "" : "No tags chosen: everyone with an email. "}Contacts without an email or who unsubscribed are left out.`}
              </span>
            </p>
          </CardBody>
        </Card>
      </div>

      <Dialog open={testOpen} onOpenChange={setTestOpen} title="Send a test email" description="The email as it is now (the draft is saved first), with [Test] before the subject. It goes to you or other people on the team, up to 3 addresses.">
        <div className="space-y-4" data-broadcast-test="">
          <div>
            <Label htmlFor="broadcast-test-to">Send to</Label>
            <Input id="broadcast-test-to" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@example.com" />
            <p className="mt-1 text-xs text-muted">Separate addresses with commas. Merge fields use the contact with the first address, if there is one.</p>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setTestOpen(false)}>Cancel</Button>
            <Button type="button" onClick={sendTest} disabled={pending || !testTo.trim()}>{pending ? <Loader2 className="animate-spin" /> : <FlaskConical />} Send test</Button>
          </div>
        </div>
      </Dialog>
      <Dialog open={confirmSend} onOpenChange={setConfirmSend} title={`Send to ${size} ${size === 1 ? "contact" : "contacts"}?`} description={b.channel === "whatsapp" ? "Messages go out through your WhatsApp API number in batches every minute. You can cancel the rest while it's sending." : `Emails go out from your connected email account in batches every minute. You can cancel the rest while it's sending.${b.abTest && b.abTest.testPercent < 100 ? ` A/B test: ${b.abTest.testPercent}% get version A or B first; the rest get the winner ${b.abTest.waitHours === 1 ? "1 hour" : `${b.abTest.waitHours} hours`} later.` : ""}`}>
        <div className="space-y-4">
          <div>
            <Label htmlFor="when" hint={`optional, in ${timeZone}`}>Schedule for later</Label>
            <Input id="when" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConfirmSend(false)}>Cancel</Button>
            <Button type="button" onClick={send} disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <Send />} {when ? "Schedule" : "Send now"}</Button>
          </div>
        </div>
      </Dialog>
      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete} title="Delete this draft?">
        <ActionForm action={deleteBroadcastAction.bind(null, subAccountId, b.id)}>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <SubmitButton variant="danger">Delete</SubmitButton>
          </div>
        </ActionForm>
      </Dialog>
    </div>
  );
}
