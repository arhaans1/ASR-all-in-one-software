import type { BlockedMember } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { Card, CardHeader } from "@/components/ui";
import { zoneTime } from "@/lib/zone-time";
import { UnblockMemberButton } from "./remove-member-button";

/** Blocked members (docs/COURSES.md "Remove a member"), with Unblock. Shown only when someone is blocked. */
export function BlockedMembersCard({ subAccountId, blocked, timeZone, back }: { subAccountId: string; blocked: BlockedMember[]; timeZone: string; back: string }) {
  if (blocked.length === 0) return null;
  return (
    <Card data-testid="blocked-members">
      <CardHeader title={`Blocked (${blocked.length})`} description="No purchase, automation or join request gives them access until you unblock them." />
      <ul className="divide-y divide-line">
        {blocked.map((b) => (
          <li key={b.contactId} className="flex items-start justify-between gap-2 px-4 py-2.5">
            <div className="min-w-0">
              <Link href={`/s/${subAccountId}/contacts/${b.contactId}`} className="block truncate text-sm font-medium text-ink hover:underline">{b.name}</Link>
              <p className="truncate text-xs text-muted">{b.email ? `${b.email} · ` : ""}blocked {zoneTime(b.blockedAt, timeZone, { dateStyle: "medium" })}{b.blockedBy ? ` by ${b.blockedBy}` : ""}</p>
            </div>
            <UnblockMemberButton subAccountId={subAccountId} contactId={b.contactId} name={b.name} back={back} />
          </li>
        ))}
      </ul>
    </Card>
  );
}
