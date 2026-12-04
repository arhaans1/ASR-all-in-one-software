import { authorizeInput, clientForAuthorize, getWorkspaces, isPlatformAdmin } from "@asr/core";
import { Bot, ShieldCheck } from "lucide-react";
import { Button, Card, CardBody } from "@/components/ui";
import { asUser, requireUser } from "@/lib/session";
import { decideAction } from "./actions";

export const metadata = { title: "Connect an AI app" };
export const dynamic = "force-dynamic";

/** OAuth consent: an AI app (Claude, ChatGPT, Grok…) asks to act as the signed-in person. */
export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const flat = Object.fromEntries(Object.entries(sp).filter((e): e is [string, string] => typeof e[1] === "string"));
  const parsed = authorizeInput.safeParse(flat);
  const user = await requireUser();
  const data = parsed.success
    ? await asUser(async (tx) => ({ client: await clientForAuthorize(tx, parsed.data), workspaces: await getWorkspaces(tx, user.sub), admin: await isPlatformAdmin(tx) }))
    : null;

  if (!parsed.success || !data?.client) {
    return (
      <main className="mx-auto max-w-md px-4 py-16">
        <Card>
          <CardBody className="space-y-2 text-sm">
            <p className="font-semibold text-ink">This connection request isn't valid</p>
            <p className="text-muted">{!parsed.success ? parsed.error.issues[0]?.message : "The app isn't registered, or it asked to return to an address it didn't register."} Start the connection again from the AI app.</p>
          </CardBody>
        </Card>
      </main>
    );
  }
  const req = parsed.data;
  const { workspaces, admin } = data;
  const ownAgencies = workspaces.agencies.filter((a) => a.role !== "support");
  const reach = admin
    ? "everything on the platform (you're a super admin)"
    : [ownAgencies.length ? `${ownAgencies.length} agenc${ownAgencies.length === 1 ? "y" : "ies"} and their client accounts` : null, workspaces.subAccounts.length ? `${workspaces.subAccounts.length} client account${workspaces.subAccounts.length === 1 ? "" : "s"}` : null].filter(Boolean).join(" and ") || "nothing yet";
  return (
    <main className="mx-auto max-w-md px-4 py-16">
      <Card>
        <CardBody className="space-y-5 text-sm">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-full bg-brand-soft text-brand"><Bot className="size-5" /></span>
            <div>
              <p className="text-base font-semibold text-ink">{data.client.name} wants to connect</p>
              <p className="text-muted">to ASR All-in-One as {user.email}</p>
            </div>
          </div>
          <div className="space-y-2 rounded-lg bg-surface-muted p-3">
            <p className="font-medium text-ink">It will be able to, as you:</p>
            <ul className="list-disc space-y-1 pl-5 text-muted">
              <li>Read and change what you can in {reach}: contacts, deals, calendars, conversations, automations, pages, forms, courses, webinars, payments and settings.</li>
              <li>Only what your role allows. Nothing beyond your own access.</li>
            </ul>
          </div>
          <p className="flex items-start gap-2 text-xs text-muted"><ShieldCheck className="mt-0.5 size-4 shrink-0" /> You can disconnect it any time from the account menu → Connected AI apps. Approve only apps you trust.</p>
          <form action={decideAction} className="flex justify-end gap-2">
            {Object.entries(req).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
            <Button type="submit" name="decision" value="deny" variant="secondary">Deny</Button>
            <Button type="submit" name="decision" value="allow">Allow</Button>
          </form>
        </CardBody>
      </Card>
    </main>
  );
}
