"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Button, Checkbox, Field } from "@/components/ui";
import type { ActionState, DataResult } from "@/lib/actions";

/**
 * The Clarity setup card's form (docs/CLARITY.md "Connecting"): the project id, the Data Export API token (never shown
 * again once saved: blank keeps it) and whether the script loads on published pages.
 */
export function ClaritySetupForm({
  action,
  projectId,
  tokenHint,
  enabled = true,
  submitLabel,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  projectId?: string;
  tokenHint?: string | null;
  enabled?: boolean;
  submitLabel: string;
}) {
  return (
    <ActionForm action={action} className="space-y-4" guardUnsaved>
      <Field
        label="Clarity Project ID"
        name="projectId"
        defaultValue={projectId}
        required
        autoComplete="off"
        spellCheck={false}
        pattern="[A-Za-z0-9]{6,24}"
        placeholder="e.g. abcd1234ef"
        hint="In Clarity: Settings → Overview → Project ID."
        data-clarity-project-input=""
      />
      <Field
        label={tokenHint ? `Data Export API token (saved: ••••${tokenHint})` : "Data Export API token"}
        name="token"
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={tokenHint ? "Leave blank to keep the saved token" : "Paste the token"}
        hint="In Clarity: Settings → Data Export → Generate new API token. Stored encrypted; it's never shown again."
        data-clarity-token-input=""
      />
      <Checkbox name="enabled" defaultChecked={enabled} label="Load the Clarity script on my published funnel pages and websites (on my own domains)" />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton>{submitLabel}</SubmitButton>
        <span className="text-xs text-muted">With a token, it&apos;s tested right away (1 of Clarity&apos;s 10 daily requests).</span>
      </div>
    </ActionForm>
  );
}

/** "Refresh" (or "Test & sync now"): one call to Clarity, then the page reloads. The server says when it's too soon. */
export function ClarityRefreshButton({ run, label = "Refresh", disabled }: { run: () => Promise<DataResult<string>>; label?: string; disabled?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      disabled={pending || disabled}
      data-clarity-refresh=""
      onClick={() =>
        start(async () => {
          const r = await run();
          if (!r.ok) return void toast.error(r.error);
          toast.success(r.data);
          router.refresh();
        })
      }
    >
      <RefreshCw aria-hidden className={pending ? "size-3.5 animate-spin" : "size-3.5"} />
      {pending ? "Reading Clarity…" : label}
    </Button>
  );
}

/** Disconnect after asking: the project, token and stored numbers are removed here (nothing changes in Clarity). */
export function ClarityDisconnectButton({ run }: { run: () => Promise<DataResult<null>> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={pending}
      data-clarity-disconnect=""
      onClick={() => {
        if (!window.confirm("Disconnect Microsoft Clarity? The script stops loading on your pages and the stored numbers are removed here. Nothing changes in Clarity itself.")) return;
        start(async () => {
          const r = await run();
          if (!r.ok) return void toast.error(r.error);
          toast.success("Microsoft Clarity disconnected.");
          router.refresh();
        });
      }}
    >
      Disconnect
    </Button>
  );
}
