import type { ReactNode } from "react";
import { IntentLink as Link } from "@/components/intent-link";

/** For the agency's team only: the Account Manager is on, but clients don't see it until a voice provider is connected. */
export function VoiceNotReady({ agencyId, children }: { agencyId: string; children: ReactNode }) {
  return (
    <p role="status" className="rounded-lg bg-warning/10 p-3 text-sm text-warning" data-voice-not-ready>
      {children}{" "}
      <Link href={`/agency/${agencyId}/ai/agents#voice`} className="font-medium underline">
        Connect a voice provider
      </Link>
      .
    </p>
  );
}
