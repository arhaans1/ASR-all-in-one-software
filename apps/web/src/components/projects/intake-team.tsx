"use client";

import type { IntakeCamField, IntakeSecretKind } from "@asr/core/client-intake-form";
import { Check, Copy, Eye, EyeOff, Loader2, Mail, Sparkles } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Select } from "@/components/ui";

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };

/** A shared login: hidden until someone allowed to see it asks; read from the server on request, never kept in the page. */
export function SecretReveal({ kind, onReveal }: { kind: IntakeSecretKind; onReveal: (kind: IntakeSecretKind) => Promise<Result<string>> }) {
  const [value, setValue] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [copied, setCopied] = useState(false);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <code className="min-w-0 flex-1 truncate rounded bg-surface-muted px-1.5 py-0.5 text-xs text-ink">{value ?? "••••••••"}</code>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label={value ? "Hide" : "Show"}
        disabled={pending}
        onClick={() =>
          value
            ? setValue(null)
            : start(async () => {
                const res = await onReveal(kind);
                if (!res.ok) return void toast.error(res.error);
                setValue(res.data);
              })
        }
      >
        {pending ? <Loader2 className="animate-spin" /> : value ? <EyeOff /> : <Eye />}
      </Button>
      {value ? (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="Copy"
          onClick={() => {
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      ) : null}
    </span>
  );
}

/** A one-click hand-off the client couldn't finish (GST details, Razorpay keys). */
export function TeamActionButton({ label, done, onRun }: { label: string; done: string; onRun: () => Promise<Result<null>> }) {
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await onRun();
          if (!res.ok) return void toast.error(res.error);
          toast.success(done);
        })
      }
    >
      {pending ? <Loader2 className="animate-spin" /> : null}
      {label}
    </Button>
  );
}

const CAM_LABELS: Record<IntakeCamField, string> = {
  coachName: "Coach name",
  originStory: "Origin story",
  credentials: "Credentials",
  guarantee: "Guarantee",
  buyerNotes: "Buyer notes",
  logoUrl: "Logo",
  coachPhotoUrls: "Coach photos",
};

/** "Use for CAM inputs": fills the empty CAM inputs of a funnel from the intake. */
export function CamFromIntake({
  subAccountId,
  funnels,
  defaultFunnelId,
  onApply,
}: {
  subAccountId: string;
  funnels: { id: string; name: string }[];
  defaultFunnelId: string | null;
  onApply: (funnelId: string) => Promise<Result<{ filled: IntakeCamField[]; kept: IntakeCamField[] }>>;
}) {
  const [funnelId, setFunnelId] = useState(defaultFunnelId ?? "");
  const [result, setResult] = useState<{ filled: IntakeCamField[]; kept: IntakeCamField[] } | null>(null);
  const [pending, start] = useTransition();
  const names = (keys: IntakeCamField[]) => keys.map((k) => CAM_LABELS[k]).join(", ");
  return (
    <div className="space-y-3">
      {funnels.length ? (
        <div>
          <label htmlFor="cam-funnel" className="mb-1 block text-xs font-medium text-muted">CAM inputs for</label>
          <Select id="cam-funnel" value={funnelId} onChange={(e) => setFunnelId(e.target.value)}>
            {funnels.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            <option value="">The whole account (no funnel)</option>
          </Select>
        </div>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const res = await onApply(funnelId);
            if (!res.ok) return void toast.error(res.error);
            setResult(res.data);
            toast.success(res.data.filled.length ? "CAM inputs filled in" : "Nothing new to fill in");
          })
        }
      >
        {pending ? <Loader2 className="animate-spin" /> : <Sparkles />}
        Use for CAM inputs
      </Button>
      {result ? (
        <div className="space-y-1 text-xs text-muted" role="status">
          {result.filled.length ? <p><span className="font-medium text-ink">Filled in:</span> {names(result.filled)}</p> : null}
          {result.kept.length ? <p><span className="font-medium text-ink">Kept as they were:</span> {names(result.kept)}</p> : null}
          {!result.filled.length && !result.kept.length ? <p>The form doesn&apos;t have anything for the CAM inputs yet.</p> : null}
          <Link href={`/s/${subAccountId}/project-studio${funnelId ? `?funnel=${funnelId}` : ""}`} className="inline-block font-medium text-brand hover:underline">Open the CAM inputs</Link>
        </div>
      ) : null}
    </div>
  );
}

/** "Email the form link": a one-time sign-in link to the form, for one of the client's own people. */
export function SendFormLink({
  recipients,
  onSend,
}: {
  recipients: { userId: string; name: string | null; email: string }[];
  onSend: (userId: string) => Promise<Result<null>>;
}) {
  const [userId, setUserId] = useState(recipients[0]?.userId ?? "");
  const [pending, start] = useTransition();
  if (!recipients.length) return <p className="text-xs text-muted">Invite the client from Team (with Client onboarding) to email them a sign-in link to the form.</p>;
  return (
    <div className="space-y-2">
      {recipients.length > 1 ? (
        <Select aria-label="Send the link to" value={userId} onChange={(e) => setUserId(e.target.value)}>
          {recipients.map((r) => <option key={r.userId} value={r.userId}>{r.name ? `${r.name} (${r.email})` : r.email}</option>)}
        </Select>
      ) : (
        <p className="truncate text-xs text-muted">To {recipients[0]!.name ? `${recipients[0]!.name} (${recipients[0]!.email})` : recipients[0]!.email}</p>
      )}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={pending || !userId}
        onClick={() =>
          start(async () => {
            const res = await onSend(userId);
            if (!res.ok) return void toast.error(res.error);
            toast.success("Sign-in link sent. It opens the form and works once.");
          })
        }
      >
        {pending ? <Loader2 className="animate-spin" /> : <Mail />}
        Email the form link
      </Button>
    </div>
  );
}
