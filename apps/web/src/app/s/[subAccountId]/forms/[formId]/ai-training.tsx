"use client";

import type { AiCorrection, AiLeadCheckStatus } from "@asr/core";
import { LEAD_CHECK_MODELS } from "@asr/core/form-ai-models";
import { AI_CHECK_LABELS, AI_EXAMPLES_USED, MAX_AI_INSTRUCTIONS, type FormSettings } from "@asr/core/form-schema";
import { Loader2, Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { RightCallFields } from "@/components/forms/wrong-call";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, Button, Label, Select, Textarea } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { deleteAiExampleAction, updateAiExampleAction } from "../actions";

type AiCheck = FormSettings["aiCheck"];

/** "AI answer check" in the form's settings with its training: who's a good lead, the model and the team's corrections. */
export function AiTraining({
  subAccountId,
  formId,
  agencyId,
  value,
  onChange,
  status,
  examples,
}: {
  subAccountId: string;
  formId: string;
  agencyId: string;
  value: AiCheck;
  onChange: (v: AiCheck) => void;
  /** Whether this account may use it, and whose AI key is connected (null: couldn't tell). */
  status: AiLeadCheckStatus | null;
  examples: AiCorrection[];
}) {
  const off = status !== null && status.state !== "on";
  const models = status?.provider ? LEAD_CHECK_MODELS[status.provider] : null;
  return (
    <div>
      <label className="mt-3 flex items-start gap-2 text-sm text-ink">
        <input type="checkbox" className="mt-0.5" checked={value.enabled} disabled={off && !value.enabled} onChange={(e) => onChange({ ...value, enabled: e.target.checked })} />
        <span>
          AI answer check
          <span className="block text-muted">
            After they submit, AI reads the answers for a few seconds. Real, qualified leads go on to the next step. Others see what to fix and can try again up to 3 times. If they don&apos;t pass, they can&apos;t book a call. You can still approve anyone yourself in Submissions.
          </span>
        </span>
      </label>
      {off ? (
        <p className="mt-2 ml-6 rounded-lg border border-line bg-surface-muted/50 px-3 py-2 text-xs text-muted" data-ai-check-off={status.state}>
          {status.state === "agency_off" ? (
            status.canManage ? "The AI answer check isn't turned on for your agency yet. Ask support to turn it on." : "The AI answer check isn't available on this account yet. Ask your agency about it."
          ) : status.canManage ? (
            <>It&apos;s off for this account. <Link href={`/agency/${agencyId}/settings#ai-lead-check`} className="text-brand hover:underline">Turn it on in Agency settings</Link></>
          ) : (
            "It's off for this account. Your agency can turn it on."
          )}
          {value.enabled ? " Until then, every lead goes through without a check." : ""}
        </p>
      ) : null}
      {value.enabled ? (
        <section className="mt-3 ml-6 space-y-4 rounded-lg border border-line p-3" aria-label="AI qualification training">
          <div>
            <h3 className="text-sm font-semibold text-ink">AI qualification training</h3>
            <p className="text-xs text-muted">Teach the AI who you want. It reads what you write here, and learns each time your team marks a wrong call.</p>
          </div>
          {off || status === null || status.provider ? null : (
            <p className="rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning" data-ai-key-missing>
              <Link href={`/s/${subAccountId}/settings/ai`} className="font-medium underline">Connect your AI key</Link> to use this. Until then, every lead goes through without a check.
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="aiInstructions">Good and bad applicants</Label>
            <Textarea
              id="aiInstructions"
              rows={7}
              maxLength={MAX_AI_INSTRUCTIONS}
              value={value.instructions}
              onChange={(e) => onChange({ ...value, instructions: e.target.value })}
              placeholder={"Good: they run a coaching or service business, already have paying clients, and can tell us clearly what is holding them back.\n\nNot a fit: students, people looking for a job, or anyone who only wants free advice."}
            />
            <p className="text-xs text-muted">Write it the way you would explain it to a new team member. People filling in the form never see this.</p>
          </div>
          {models ? (
            <div className="space-y-2">
              <Label htmlFor="aiModel">AI model</Label>
              <Select id="aiModel" className="w-full sm:w-80" value={models.some((m) => m.id === value.model) ? value.model : ""} onChange={(e) => onChange({ ...value, model: e.target.value })}>
                <option value="">Fast and low cost ({models[0]!.label})</option>
                {models.slice(1).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </Select>
              <p className="text-xs text-muted">It runs on your own AI key. If the model takes longer than about 8 seconds, the lead goes through without a check.</p>
            </div>
          ) : null}
          <Examples subAccountId={subAccountId} formId={formId} examples={examples} />
        </section>
      ) : null}
    </div>
  );
}

function Examples({ subAccountId, formId, examples }: { subAccountId: string; formId: string; examples: AiCorrection[] }) {
  return (
    <div data-testid="ai-examples">
      <h4 className="text-sm font-medium text-ink">What your team has taught it</h4>
      <p className="text-xs text-muted">
        {examples.length
          ? `The newest ${AI_EXAMPLES_USED} are used in every check.`
          : "Nothing yet. Open a submission and click Wrong call when the AI got it wrong, and it shows up here."}
      </p>
      {examples.length ? (
        <ul className="mt-2 max-h-96 divide-y divide-line overflow-auto rounded-lg border border-line">
          {examples.map((e, i) => <Example key={e.id} e={e} used={i < AI_EXAMPLES_USED} subAccountId={subAccountId} formId={formId} />)}
        </ul>
      ) : null}
    </div>
  );
}

function Example({ e, used, subAccountId, formId }: { e: AiCorrection; used: boolean; subAccountId: string; formId: string }) {
  const router = useRouter();
  const group = useId();
  const [open, setOpen] = useState(false);
  const [right, setRight] = useState(e.shouldBe);
  const [reason, setReason] = useState(e.reason);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const res = await updateAiExampleAction(subAccountId, formId, e.id, { shouldBe: right, reason });
      if (!res.ok) return void toast.error(res.error);
      toast.success("Saved.");
      setOpen(false);
      router.refresh();
    });
  const answers = e.answers.map((a) => `${a.label}: ${a.value}`);
  return (
    <li className="px-3 py-2 text-sm" data-ai-example>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={e.shouldBe === "approved" ? "success" : "danger"}>{e.shouldBe === "approved" ? "Should be approved" : "Should be rejected"}</Badge>
        <span className="text-xs text-muted">{AI_CHECK_LABELS[e.aiVerdict] ?? e.aiVerdict} before{used ? "" : " · older, not used now"}</span>
        <span className="ml-auto flex items-center gap-1">
          <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}><Pencil className="size-3.5" /> Edit</Button>
          <ConfirmDialog
            trigger="Delete"
            title="Delete this example?"
            description="The AI won't learn from it any more. The submission and the contact stay as they are."
            action={deleteAiExampleAction.bind(null, subAccountId, formId, e.id)}
            confirmLabel="Delete example"
            successMessage="Example deleted."
            onSuccess={() => router.refresh()}
          />
        </span>
      </div>
      {e.reason ? <p className="mt-1 break-words text-ink">{e.reason}</p> : null}
      <p className="mt-1 line-clamp-3 break-words whitespace-pre-line text-xs text-muted">{answers.join("\n") || "No answers were kept."}</p>
      <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted">
        {e.by ? <span>By {e.by}</span> : null}
        {e.submissionId ? <Link href={`/s/${subAccountId}/forms/${formId}/submissions/${e.submissionId}`} className="text-brand hover:underline">Open submission</Link> : null}
      </div>
      <Dialog open={open} onOpenChange={setOpen} title="Edit example">
        <div className="space-y-4">
          <p className="max-h-40 overflow-auto rounded-lg bg-surface-muted px-3 py-2 text-xs break-words whitespace-pre-line text-muted">{answers.join("\n") || "No answers were kept."}</p>
          <RightCallFields name={group} value={right} onChange={setRight} reason={reason} onReason={setReason} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="button" onClick={save} disabled={pending}>{pending ? <Loader2 className="size-4 animate-spin" /> : null} Save example</Button>
          </div>
        </div>
      </Dialog>
    </li>
  );
}
