import { getMemberChatSettings, listMemberChatReports, memberChatStats, REPORT_REASON_LABELS, type MemberChatReport } from "@asr/core";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader } from "@/components/ui";
import { asPortalUser } from "@/lib/learning-portal";
import { memberChatSettingsAction, resolveReportAction } from "./member-chat-actions";

const WHEN = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/**
 * Member chat in Courses & Community → Settings (docs/COMMUNITY.md "Messages"): Messages on or off, who can start
 * group chats, counts (never content) and members' reports. The team never reads members' messages: a report shows a
 * message's text only when the member chose to share it.
 */
export async function MemberChatCard({ subAccountId, portalId }: { subAccountId: string; portalId: string }) {
  const [settings, stats, reports] = await asPortalUser(portalId, async (tx) => [
    await getMemberChatSettings(tx, subAccountId, portalId),
    await memberChatStats(tx, subAccountId, portalId).catch(() => null),
    await listMemberChatReports(tx, subAccountId, { status: "all", limit: 50 }).catch(() => null),
  ] as const);
  const mine = (reports ?? []).filter((r) => r.portal_id === portalId);
  const open = mine.filter((r) => r.status === "open");
  const closed = mine.filter((r) => r.status !== "open");
  return (
    <Card id="member-chat">
      <CardHeader title="Member chat" description="Private messages and group chats between members in the portal." />
      <CardBody className="space-y-5">
        <ActionForm action={memberChatSettingsAction.bind(null, subAccountId)} className="space-y-3">
          <label className="flex items-start gap-2 text-sm text-ink">
            <input type="checkbox" name="memberChat" defaultChecked={settings?.enabled} className="mt-0.5 accent-brand" />
            <span>
              Let members message each other
              <span className="block text-xs text-muted">
                Members get Messages in the portal, and a Message button on the Members page. Messages are private between the people in them: your team doesn&apos;t see them. Members can mute, block and report, and get an email when a new message waits.
              </span>
            </span>
          </label>
          <label className="block text-sm text-ink">
            <span className="font-medium">Who can start group chats</span>
            <select name="groupMode" defaultValue={settings?.groupMode ?? "everyone"} className="mt-1 block h-9 w-full max-w-xs rounded-md border border-line bg-surface px-2 text-sm" aria-label="Who can start group chats">
              <option value="everyone">Everyone</option>
              <option value="team">Only the team</option>
              <option value="off">No group chats</option>
            </select>
            <span className="mt-1 block text-xs text-muted">Groups have 3 to 50 people. Existing groups keep working when you change this.</span>
          </label>
          <SubmitButton variant="secondary" size="sm">Save</SubmitButton>
        </ActionForm>

        {stats ? (
          <dl className="grid grid-cols-2 gap-3 rounded-lg bg-surface-muted p-3 text-sm sm:grid-cols-4" data-testid="member-chat-stats">
            {[
              ["Conversations", stats.conversations],
              ["Group chats", stats.groups],
              ["Messages, 7 days", stats.messages_7d],
              ["Active members, 7 days", stats.active_members_7d],
            ].map(([label, n]) => (
              <div key={label as string}>
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="text-lg font-semibold text-ink tabular-nums">{Number(n).toLocaleString("en-IN")}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        {reports ? (
          <section aria-labelledby="member-chat-reports" data-testid="member-chat-reports">
            <h3 id="member-chat-reports" className="flex items-center gap-2 text-sm font-semibold text-ink">
              Reports {open.length ? <Badge tone="warning">{open.length} open</Badge> : null}
            </h3>
            {!mine.length ? <p className="mt-1 text-sm text-muted">No reports. Members can report a conversation or a message from Messages.</p> : null}
            <ul className="mt-2 divide-y divide-line">
              {open.map((r) => (
                <Report key={r.id} r={r} subAccountId={subAccountId} />
              ))}
            </ul>
            {closed.length ? (
              <details className="mt-2">
                <summary className="cursor-pointer text-sm text-muted">Earlier reports ({closed.length})</summary>
                <ul className="mt-1 divide-y divide-line">
                  {closed.map((r) => (
                    <Report key={r.id} r={r} subAccountId={subAccountId} />
                  ))}
                </ul>
              </details>
            ) : null}
          </section>
        ) : null}
      </CardBody>
    </Card>
  );
}

function Report({ r, subAccountId }: { r: MemberChatReport; subAccountId: string }) {
  return (
    <li className="space-y-1.5 py-3 text-sm" data-report={r.reason}>
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ink">{REPORT_REASON_LABELS[r.reason] ?? r.reason}</span>
        <Badge tone={r.status === "open" ? "warning" : "neutral"}>{r.status === "open" ? "Open" : r.status === "resolved" ? "Resolved" : "Dismissed"}</Badge>
        <span className="text-xs text-muted">{WHEN.format(new Date(r.created_at))}</span>
      </p>
      <p className="text-muted">
        {r.reporter_name} reported {r.reported_name ?? (r.thread_kind === "group" ? "a group chat" : "a member")}
        {r.about_message ? " (one message)" : r.thread_kind === "group" ? " in a group chat" : ""}.
      </p>
      {r.note ? <p className="text-ink">&ldquo;{r.note}&rdquo;</p> : null}
      {r.snapshot ? <blockquote className="border-l-2 border-line pl-3 text-ink">Shared message: {r.snapshot}</blockquote> : null}
      {r.status !== "open" && (r.resolution_note || r.resolved_by_name) ? (
        <p className="text-xs text-muted">
          {r.resolved_by_name ? `By ${r.resolved_by_name}` : ""}
          {r.resolution_note ? `: ${r.resolution_note}` : ""}
        </p>
      ) : null}
      {r.status === "open" ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <ActionForm action={resolveReportAction.bind(null, subAccountId, r.id, "resolved")} className="flex flex-wrap items-center gap-2">
            <input name="note" maxLength={1000} placeholder="Note (optional)" aria-label="Note" className="h-8 w-48 rounded-md border border-line bg-surface px-2 text-sm" />
            <SubmitButton variant="secondary" size="sm">Resolve</SubmitButton>
          </ActionForm>
          <ActionForm action={resolveReportAction.bind(null, subAccountId, r.id, "dismissed")}>
            <SubmitButton variant="ghost" size="sm">Dismiss</SubmitButton>
          </ActionForm>
        </div>
      ) : (
        <ActionForm action={resolveReportAction.bind(null, subAccountId, r.id, "open")}>
          <SubmitButton variant="ghost" size="sm">Reopen</SubmitButton>
        </ActionForm>
      )}
    </li>
  );
}
