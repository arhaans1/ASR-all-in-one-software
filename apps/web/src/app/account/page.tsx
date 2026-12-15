import { getMyProfileDetails, MY_NAME_MAX } from "@asr/core";
import { ArrowUpRight } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Avatar, Card, CardBody, CardHeader, Field, Input, Label } from "@/components/ui";
import { asUser, getShellData, requireUser } from "@/lib/session";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { saveMyProfileAction } from "./actions";
import { SectionHeader } from "./section-header";

export const dynamic = "force-dynamic";
export const metadata = { title: "My profile" };

/** Time zones for the picker (the database side checks the name again). */
function timeZones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [DEFAULT_TIME_ZONE];
  } catch {
    return [DEFAULT_TIME_ZONE];
  }
}

/** My profile → Profile: the person's name, phone and time zone. */
export default async function MyProfilePage() {
  await requireUser();
  const [me, { workspaces }] = await Promise.all([asUser((tx, user) => getMyProfileDetails(tx, user.sub)), getShellData()]);
  const settingsHref = workspaces.subAccounts.length === 1 && workspaces.agencies.length === 0 ? `/s/${workspaces.subAccounts[0]!.id}/profile` : null;
  return (
    <>
      <SectionHeader title="Profile" description="How you appear to your team: in assignments, notes, comments and @mentions." />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title="Your details" />
          <CardBody>
            <div className="mb-5 flex items-center gap-3">
              <Avatar name={me.fullName || me.email} size="lg" />
              <div className="min-w-0">
                <p className="truncate font-medium text-ink">{me.fullName || "Add your name"}</p>
                <p className="truncate text-sm text-muted">{me.email}</p>
              </div>
            </div>
            <ActionForm action={saveMyProfileAction} className="space-y-4">
              <Field label="Full name" name="fullName" defaultValue={me.fullName} required maxLength={MY_NAME_MAX} autoComplete="name" placeholder="Asha Rao" />
              <div>
                <Label htmlFor="f-email" hint="you sign in with it">Email</Label>
                <Input id="f-email" value={me.email} readOnly disabled />
              </div>
              <Field label="Phone" name="phone" type="tel" defaultValue={me.phone} maxLength={24} autoComplete="tel" placeholder="+91 98000 00000" hint="optional" />
              <Field
                label="Your time zone"
                name="timeZone"
                defaultValue={me.timeZone}
                list="my-time-zones"
                autoComplete="off"
                placeholder={`Not set: ${DEFAULT_TIME_ZONE} is used`}
                hint="optional, e.g. Asia/Kolkata"
              />
              <datalist id="my-time-zones">
                {timeZones().map((z) => (
                  <option key={z} value={z} />
                ))}
              </datalist>
              <SubmitButton>Save profile</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>
        <Card className="h-fit">
          <CardHeader title="What goes where" />
          <CardBody className="space-y-3 text-sm text-muted">
            <p><b className="text-ink">My profile</b> is just for you: your details, email signature, calendar, notifications, sign-in and AI apps. It follows you into every account you work in.</p>
            <p><b className="text-ink">Settings</b> inside an account is for the whole business: its email sending domain, mailbox, WhatsApp, payments and team.</p>
            <p>To change the email you sign in with, go to <b className="text-ink">Sign-in &amp; security</b>.</p>
            {settingsHref ? (
              <Link href={settingsHref} className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
                Open business settings <ArrowUpRight className="size-4" />
              </Link>
            ) : null}
          </CardBody>
        </Card>
      </div>
    </>
  );
}
