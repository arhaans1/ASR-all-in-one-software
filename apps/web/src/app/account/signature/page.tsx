import { EMAIL_SIGNATURE_MAX, getEmailSignature, isPlatformAdmin } from "@asr/core";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { homeSections } from "@/components/shell/home-sections";
import { AppShell } from "@/components/shell/app-shell";
import { Card, CardBody, CardHeader, Label, PageHeader, Textarea } from "@/components/ui";
import { asRealUser, asUser, requireUser } from "@/lib/session";
import { saveEmailSignatureAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Email signature" };

/** The person's own email signature, added under the emails they send from the inbox (docs/CONVERSATIONS.md "Email signature"). */
export default async function SignaturePage() {
  await requireUser();
  const [superAdmin, signature] = await Promise.all([asRealUser((tx) => isPlatformAdmin(tx)), asUser((tx) => getEmailSignature(tx))]);
  return (
    <AppShell sections={homeSections(superAdmin)} current={{ name: "ASR All-in-One", subtitle: "Your account" }}>
      <PageHeader title="Email signature" description="Added under the emails you send from Conversations, in every client account you work in." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title="Your signature" />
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
    </AppShell>
  );
}
