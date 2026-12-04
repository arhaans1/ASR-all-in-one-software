import { isPlatformAdmin } from "@asr/core";
import { homeSections } from "@/components/shell/home-sections";
import { AppShell } from "@/components/shell/app-shell";
import { Badge, Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { asRealUser } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { Authenticators } from "./authenticators";

export const dynamic = "force-dynamic";
export const metadata = { title: "Two-step sign-in" };

/** The person's own sign-in security: authenticator apps for two-step sign-in. */
export default async function SecurityPage() {
  const superAdmin = await asRealUser((tx) => isPlatformAdmin(tx));
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.mfa.listFactors();
  const factors = (data?.totp ?? []).map((f) => ({ id: f.id, name: f.friendly_name || "Authenticator app", createdAt: f.created_at }));
  return (
    <AppShell sections={homeSections(superAdmin)} current={{ name: "ASR All-in-One", subtitle: "Your account" }}>
      <PageHeader title="Two-step sign-in" description="After your password (or Google, or a sign-in link), enter a code from an app on your phone. Someone who learns your password still can't get in." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title="Authenticator apps" actions={factors.length ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>} />
          <CardBody>
            <Authenticators factors={factors} />
          </CardBody>
        </Card>
        <Card className="h-fit">
          <CardHeader title="Good to know" />
          <CardBody className="space-y-2 text-sm text-muted">
            <p>Add a second device (another phone, or a password manager) so losing one phone doesn&apos;t lock you out.</p>
            <p>Lost every device? ASR support can remove two-step sign-in from your account after checking it&apos;s you.</p>
            <p>AI apps you connected keep working: they use their own access, not your sign-in.</p>
          </CardBody>
        </Card>
      </div>
    </AppShell>
  );
}
