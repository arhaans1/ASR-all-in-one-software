import { EMAIL_SIGNATURE_MAX, getEmailSignature, listMyMailboxes } from "@asr/core";
import { AlertTriangle, ArrowUpRight, Inbox, Send } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Label, Textarea } from "@/components/ui";
import { asUser, getShellData, requireUser } from "@/lib/session";
import { SectionHeader } from "../section-header";
import { saveEmailSignatureAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Email" };

/** Accounts listed with their mailbox here; the rest are a search away on the workspaces page. */
const MAILBOX_ROWS = 12;

/**
 * My profile → Email: the person's own signature, and the mailboxes connected in the accounts they work in (each
 * business connects its own, in Conversations → Channels, so the whole team sees the replies).
 */
export default async function MyEmailPage() {
  await requireUser();
  const [[signature, mailboxes], { workspaces }] = await Promise.all([
    asUser((tx) => Promise.all([getEmailSignature(tx), listMyMailboxes(tx)])),
    getShellData(),
  ]);
  const byAccount = new Map(mailboxes.map((m) => [m.subAccountId, m]));
  // Accounts with a mailbox first, then the rest by name.
  const accounts = [...workspaces.subAccounts].sort((a, b) => Number(byAccount.has(b.id)) - Number(byAccount.has(a.id)) || a.name.localeCompare(b.name));
  const shown = accounts.slice(0, MAILBOX_ROWS);
  return (
    <>
      <SectionHeader title="Email" description="Your signature, and the mailboxes your emails are sent from and replies are read from." />
      <div className="space-y-6">
        <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Card>
            <CardHeader title="Your email signature" description="Added under the emails you send from Conversations, in every account you work in." />
            <CardBody>
              <ActionForm action={saveEmailSignatureAction} className="space-y-3">
                <div>
                  <Label htmlFor="signature" hint={`up to ${EMAIL_SIGNATURE_MAX} characters`}>Signature</Label>
                  <Textarea id="signature" name="signature" rows={6} maxLength={EMAIL_SIGNATURE_MAX} defaultValue={signature ?? ""} placeholder={"Asha Rao\nClinic manager, Smile Dental\n+91 98000 00000"} />
                </div>
                <SubmitButton>Save signature</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
          <Card className="h-fit">
            <CardHeader title="Good to know" />
            <CardBody className="space-y-2 text-sm text-muted">
              <p>In Conversations, &quot;Add my signature&quot; next to an email adds it under the message after a blank line. Untick it for a quick reply.</p>
              <p>It&apos;s plain text: put each line (name, role, phone) on its own line. Leave it empty to remove it.</p>
              <p>Broadcasts and automations don&apos;t add it: their emails come from the business, not from you.</p>
            </CardBody>
          </Card>
        </div>

        {shown.length ? (
          <Card data-testid="my-mailboxes">
            <CardHeader
              title="Mailboxes"
              description="Each business connects its own mailbox (Gmail, Outlook or your domain's email), so the whole team sees the replies in Conversations. Without one, emails go out with built-in email."
            />
            <CardBody className="text-sm">
              <ul className="divide-y divide-line">
                {shown.map((a) => {
                  const m = byAccount.get(a.id);
                  return (
                    <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
                      <div className="min-w-0 flex-1 basis-56">
                        <p className="truncate font-medium text-ink">{a.name}</p>
                        {m ? (
                          <div className="mt-0.5 space-y-0.5 text-xs text-muted">
                            {m.sending ? <p className="flex items-center gap-1.5 truncate"><Send className="size-3.5 shrink-0" /> Sends from {m.sending}</p> : null}
                            {m.inbox ? <p className="flex items-center gap-1.5 truncate"><Inbox className="size-3.5 shrink-0" /> Replies read from {m.inbox}</p> : null}
                          </div>
                        ) : (
                          <p className="mt-0.5 text-xs text-muted">No mailbox connected: built-in email</p>
                        )}
                      </div>
                      {m?.problem ? <Badge tone="danger"><AlertTriangle className="size-3" /> Needs attention</Badge> : m ? <Badge tone="success">Connected</Badge> : null}
                      <Link href={`/s/${a.id}/conversations/channels?tab=email`} className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
                        {m ? "Manage" : "Connect"}<span className="sr-only"> mailbox for {a.name}</span> <ArrowUpRight className="size-4" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
              {accounts.length > shown.length ? (
                <p className="mt-3 text-xs text-muted">
                  {accounts.length - shown.length} more accounts: open one from <Link href="/workspaces" className="text-brand hover:underline">All workspaces</Link>, then Conversations → Channels.
                </p>
              ) : null}
              <p className="mt-3 text-xs text-muted">The sending domain (for built-in email) is in the account&apos;s Settings → Email sending.</p>
            </CardBody>
          </Card>
        ) : null}
      </div>
    </>
  );
}
