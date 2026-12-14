import { idleAutomationText, type IdleFormAutomation } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";

/**
 * A form that takes submissions while the automation it starts is a draft or paused: the submissions are saved,
 * but nothing runs for them (no deal, no messages). Says so, with links to turn each one on.
 */
export function IdleAutomationsNotice({ subAccountId, automations, funnelDraft = false }: { subAccountId: string; automations: IdleFormAutomation[]; funnelDraft?: boolean }) {
  if (!automations.length) return null;
  return (
    <div role="status" data-idle-automations className="mb-6 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-ink">
      <p className="font-medium">
        {automations.length === 1 ? "The automation for this form isn't on" : "Automations for these forms aren't on"}
      </p>
      <p className="mt-0.5 text-muted">
        The form still takes submissions and saves the contact, but{" "}
        {automations.map((a, i) => (
          <span key={a.id}>
            {i ? (i === automations.length - 1 ? " and " : ", ") : null}
            <Link href={`/s/${subAccountId}/automations/${a.id}`} className="font-medium text-ink underline underline-offset-2">
              {idleAutomationText(a)}
            </Link>
          </span>
        ))}
        , so it doesn&apos;t run for them: no deal is created and no messages go out. {funnelDraft ? "Publish the funnel (it turns them on) or turn them on yourself." : "Turn it on when you're ready."}
      </p>
    </div>
  );
}
