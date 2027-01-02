"use client";

import { BRAIN_LANGUAGES, BRAIN_MAX_DOCUMENTS, BRAIN_MAX_FAQS, BRAIN_TEXTS, DEFAULT_ASSISTANT_NAME, DEFAULT_MANAGER_NAME, type BrainDocument, type BrainFaq, type BrainSettings } from "@asr/core/ai-brain-client";
import { FileText, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { LibraryPicker } from "@/components/library-picker";
import { Avatar, Button, Card, CardBody, CardHeader, Field, Input, Label, SelectField, Textarea } from "@/components/ui";
import { addLibraryDocumentAction, addTextDocumentAction, removeDocumentAction, saveBrainAction } from "./actions";

type Owner = { agencyId: string; subAccountId: string | null };

/** Who it is: name, photo, language and, for calls, the greeting, notice and limits. */
export function PersonaCard({ owner, settings: s, voice, libraryAccountId }: { owner: Owner; settings: BrainSettings; voice: boolean; libraryAccountId: string | null }) {
  const fallback = voice ? DEFAULT_MANAGER_NAME : DEFAULT_ASSISTANT_NAME;
  const [avatar, setAvatar] = useState(s.avatarUrl);
  const [name, setName] = useState(s.displayName);
  return (
    <Card id="persona">
      <CardHeader title="Who it is" description={voice ? "What clients see in the call list and hear on the call." : "What people see in the chat."} />
      <CardBody>
        <ActionForm action={saveBrainAction.bind(null, owner)} className="space-y-4" guardUnsaved>
          <input type="hidden" name="avatarUrl" value={avatar} />
          <div className="flex flex-wrap items-center gap-3">
            <Avatar name={name || fallback} src={avatar || null} size="lg" />
            {libraryAccountId ? <LibraryPicker kind="image" label="Choose photo" subAccountId={libraryAccountId} onPick={(f) => setAvatar(f.url)} /> : null}
            {avatar ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => setAvatar("")}>
                Remove photo
              </Button>
            ) : null}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Display name" name="displayName" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={fallback} hint={voice ? "Clients see this next to your team in the call list" : undefined} />
            <Field label="What it calls itself" name="personaName" defaultValue={s.personaName} maxLength={60} placeholder="e.g. Asha" />
            <SelectField label="Language" name="language" defaultValue={s.language}>
              {Object.entries(BRAIN_LANGUAGES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </SelectField>
            <Field label="Greeting" name="greeting" defaultValue={s.greeting} maxLength={500} placeholder={voice ? "e.g. Hello {name} ji, Asha here. Kaise hain aap?" : "e.g. Hi {name}, what can I do for you?"} />
          </div>
          {voice ? (
            <>
              <Field
                label="Call notice"
                name="callNotice"
                defaultValue={s.callNotice}
                maxLength={300}
                hint="shown before the call and said at the start, with “This call is recorded”. Use it for what your voice provider asks you to tell callers"
                placeholder="e.g. You're talking to our virtual assistant."
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Longest call (minutes)" name="maxCallMinutes" type="number" min={1} max={60} defaultValue={s.maxCallMinutes} required />
                <Field label="Minutes per client each month" name="monthlyMinutes" type="number" min={0} max={100000} defaultValue={s.monthlyMinutes ?? ""} placeholder="No limit" />
              </div>
            </>
          ) : null}
          <SubmitButton>Save</SubmitButton>
        </ActionForm>
      </CardBody>
    </Card>
  );
}

/** Everything it's told in words: style, culture, business, do's and don'ts. */
export function TrainingCard({ owner, settings: s, voice }: { owner: Owner; settings: BrainSettings; voice: boolean }) {
  return (
    <Card id="training">
      <CardHeader title="Training" description={`Write it the way you'd brief a new team member. ${voice ? "Don't put anything here a client mustn't see." : "Don't put passwords here."}`} />
      <CardBody>
        <ActionForm action={saveBrainAction.bind(null, owner)} className="space-y-5" guardUnsaved>
          {BRAIN_TEXTS.map((f) => (
            <div key={f.key}>
              <Label htmlFor={`brain-${f.key}`} hint={f.hint}>
                {f.label}
              </Label>
              <Textarea id={`brain-${f.key}`} name={f.key} defaultValue={s[f.key]} maxLength={f.max} rows={f.max > 4000 ? 6 : 3} />
            </div>
          ))}
          <SubmitButton>Save training</SubmitButton>
        </ActionForm>
      </CardBody>
    </Card>
  );
}

export function FaqCard({ owner, faqs }: { owner: Owner; faqs: BrainFaq[] }) {
  const [list, setList] = useState(() => faqs.map((f, i) => ({ ...f, key: i })));
  const set = (key: number, change: Partial<BrainFaq>) => setList((l) => l.map((f) => (f.key === key ? { ...f, ...change } : f)));
  return (
    <Card id="faqs">
      <CardHeader title="Questions and answers" description="The things people ask most, with the answer you want given." />
      <CardBody>
        <ActionForm action={saveBrainAction.bind(null, owner)} className="space-y-4" guardUnsaved>
          <input type="hidden" name="faqs" value={JSON.stringify(list.map(({ q, a }) => ({ q, a })))} />
          {list.length ? null : <p className="text-sm text-muted">No questions yet. Add the ones people ask most.</p>}
          <ul className="space-y-3 empty:hidden">
            {list.map((f, i) => (
              <li key={f.key} className="flex gap-2 rounded-lg border border-line p-3">
                <div className="min-w-0 flex-1 space-y-2">
                  <Input aria-label={`Question ${i + 1}`} placeholder="Question" value={f.q} maxLength={500} onChange={(e) => set(f.key, { q: e.target.value })} />
                  <Textarea aria-label={`Answer ${i + 1}`} placeholder="Answer" value={f.a} maxLength={2000} rows={2} onChange={(e) => set(f.key, { a: e.target.value })} />
                </div>
                <Button type="button" variant="ghost" size="sm" aria-label={`Remove question ${i + 1}`} onClick={() => setList((l) => l.filter((x) => x.key !== f.key))}>
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={list.length >= BRAIN_MAX_FAQS} onClick={() => setList((l) => [...l, { q: "", a: "", key: Math.max(-1, ...l.map((x) => x.key)) + 1 }])}>
              <Plus /> Add question
            </Button>
            {/* Also after the last one is taken away: that has to be saved too. */}
            {list.length || faqs.length ? <SubmitButton>Save questions</SubmitButton> : null}
          </div>
        </ActionForm>
      </CardBody>
    </Card>
  );
}

/** Documents it looks things up in: from the Library (PDF, Word, text) or pasted. */
export function DocumentsCard({ owner, documents, libraryAccountId }: { owner: Owner; documents: BrainDocument[]; libraryAccountId: string | null }) {
  const [busy, setBusy] = useState(false);
  const [pasting, setPasting] = useState(false);
  const full = documents.length >= BRAIN_MAX_DOCUMENTS;
  return (
    <Card id="documents">
      <CardHeader title="Documents" description="Price lists, service guides, policies. It looks things up in them when someone asks. A file changed in the Library later has to be added again." />
      <CardBody className="space-y-4">
        {documents.length ? (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {documents.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="flex min-w-0 items-center gap-2 text-ink">
                  <FileText className="size-4 shrink-0 text-muted" />
                  <span className="truncate">{d.title}</span>
                  <span className="shrink-0 text-xs text-muted">{d.characters.toLocaleString("en-IN")} characters</span>
                </span>
                <ActionForm action={removeDocumentAction.bind(null, owner, d.id)} successMessage="Removed.">
                  <SubmitButton size="sm" variant="ghost" className="text-danger" aria-label={`Remove ${d.title}`} confirm={`Remove "${d.title}"? It can't use it any more.`}>
                    Remove
                  </SubmitButton>
                </ActionForm>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No documents yet.</p>
        )}
        <div className="flex flex-wrap gap-2">
          {libraryAccountId ? (
            <LibraryPicker
              kind="download"
              label={busy ? "Reading…" : "Add from Library"}
              subAccountId={libraryAccountId}
              disabled={busy || full}
              onPick={async (f) => {
                setBusy(true);
                const r = await addLibraryDocumentAction(owner, libraryAccountId, f.id).catch(() => ({ error: "Couldn't add that file. Please try again." }));
                setBusy(false);
                if ("error" in r) toast.error(r.error);
                else toast.success(`Learned ${f.name}.`);
              }}
            />
          ) : null}
          <Button type="button" variant="secondary" disabled={full} onClick={() => setPasting((v) => !v)} aria-expanded={pasting}>
            Paste text
          </Button>
        </div>
        {pasting ? (
          <ActionForm action={addTextDocumentAction.bind(null, owner)} onSuccess={() => setPasting(false)} className="space-y-3 rounded-lg border border-line p-3">
            <Field label="Title" name="title" required maxLength={200} />
            <div>
              <Label htmlFor="brain-doc-text">Text</Label>
              <Textarea id="brain-doc-text" name="content" rows={8} required maxLength={100000} />
            </div>
            <SubmitButton>Add</SubmitButton>
          </ActionForm>
        ) : null}
      </CardBody>
    </Card>
  );
}
