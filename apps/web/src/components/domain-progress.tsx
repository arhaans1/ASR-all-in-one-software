import { ActionForm, SubmitButton } from "@/components/action-form";
import type { ActionState } from "@/lib/actions";
import { retryText } from "@/lib/domain-status";

export type ShownDomain = { hostname: string; status: string; statusDetail: string | null; sslAttempts: number; sslNextRetryAt: Date | null };

/** "Check now", or "Try again now" (asks for the certificate at once) while a domain isn't live though its DNS was found. */
export function DomainCheckButton({ domain: d, check }: { domain: ShownDomain; check: (force: boolean, state: ActionState, form: FormData) => Promise<ActionState> }) {
  const retry = d.status === "issuing_ssl" || d.status === "error";
  return (
    <ActionForm action={check.bind(null, retry)}>
      <SubmitButton size="sm" variant={retry ? "primary" : "secondary"} aria-label={retry ? `Try again now: ${d.hostname}` : `Check ${d.hostname} now`}>
        {retry ? "Try again now" : "Check now"}
      </SubmitButton>
    </ActionForm>
  );
}

/** What's happening with a domain, in plain words, and when it's tried again. */
export function DomainStatusNote({ domain: d }: { domain: ShownDomain }) {
  const next = d.status === "issuing_ssl" ? retryText(d.sslNextRetryAt) : null;
  if (!d.statusDetail && !next) return null;
  const box = d.status === "error" ? "border-danger/30 bg-danger/10" : d.status === "issuing_ssl" ? "border-warning/30 bg-warning/10" : null;
  return (
    <div data-domain-status={d.status} className={box ? `max-w-2xl rounded-lg border px-3 py-2 text-sm text-ink ${box}` : "text-sm text-muted"}>
      {d.statusDetail ? <p>{d.statusDetail}</p> : null}
      {next ? <p className="mt-1 text-xs text-muted">{next}</p> : null}
    </div>
  );
}

/** For a domain that already has a live website elsewhere: how to switch with as little downtime as possible. */
export function DomainMoveTip() {
  return (
    <p className="mt-2 text-xs text-muted">
      <span className="font-medium text-ink">Moving a live website?</span> The day before, lower this record&apos;s TTL to 300 seconds (5 minutes) at your DNS provider, then change it at a quiet time. The SSL certificate is
      requested automatically as soon as we see the change; press Check now to speed it up.
    </p>
  );
}
