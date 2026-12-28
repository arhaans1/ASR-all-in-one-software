"use client";

import { domainStatus } from "@/lib/domain-status";
import { Globe, Loader2, Rocket, Trash2 } from "lucide-react";
import { DomainCheckButton, DomainStatusNote, type ShownDomain } from "@/components/domain-progress";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, CardBody, CardHeader, Input, Label, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { checkDomainAction } from "../../pages/domains/actions";
import { deleteWebsiteAction, publishWebsiteAction, unpublishWebsiteAction, updateWebsiteAction } from "../actions";

export function useRun() {
  const [busy, start] = useTransition();
  const router = useRouter();
  const run = <T,>(fn: () => Promise<{ ok?: boolean; error?: string; data?: T }>, done?: string | ((data: T) => string), after?: (data: T) => void) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error ?? "Something went wrong.");
      const msg = typeof done === "function" ? done(res.data as T) : done;
      if (msg) toast.success(msg);
      after?.(res.data as T);
      router.refresh();
    });
  return { busy, run };
}

/** Delete a website (the list's row menu and the Settings tab), optionally with its pages. */
export function DeleteWebsiteDialog({
  subAccountId,
  site,
  onOpenChange,
  onDone,
}: {
  subAccountId: string;
  /** The website to delete; null closes the dialog. */
  site: { id: string; name: string } | null;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const { busy, run } = useRun();
  const [alsoPages, setAlsoPages] = useState(false);
  return (
    <Dialog
      open={!!site}
      onOpenChange={(o) => (setAlsoPages(false), onOpenChange(o))}
      title={`Delete "${site?.name ?? ""}"?`}
      description="Its menu, footer and page folders go. Its pages stay (in no website) and keep their addresses, unless you delete them too."
    >
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={alsoPages} onChange={(e) => setAlsoPages(e.target.checked)} className="mt-0.5 size-4 accent-brand" />
        <span>
          Also delete its pages
          <span className="block text-xs text-muted">For good: their addresses stop working. Pages that are a funnel step are kept.</span>
        </span>
      </label>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button
          variant="danger"
          disabled={busy}
          onClick={() =>
            run(
              () => deleteWebsiteAction(subAccountId, site!.id, alsoPages),
              (r: { pagesDeleted: number; kept: string[] }) =>
                alsoPages ? `Website deleted. ${deletedPagesText({ deleted: r.pagesDeleted, skipped: r.kept })}` : "Website deleted. Its pages are kept.",
              () => (setAlsoPages(false), onDone()),
            )
          }
        >
          {alsoPages ? "Delete website and pages" : "Delete website"}
        </Button>
      </div>
    </Dialog>
  );
}

/** The toast after deleting ticked pages: how many went, and which funnel steps were kept. */
export function deletedPagesText(r: { deleted: number; skipped: string[] }): string {
  const gone = `${r.deleted} page${r.deleted === 1 ? "" : "s"} deleted.`;
  if (!r.skipped.length) return gone;
  const list = r.skipped.length <= 3 ? r.skipped.map((t) => `"${t}"`).join(", ") : `${r.skipped.length} pages`;
  return `${gone} Kept ${list}: ${r.skipped.length === 1 ? "it's a funnel step" : "they're funnel steps"} (remove ${r.skipped.length === 1 ? "it" : "them"} from the funnel first).`;
}

/** The question before taking pages offline (their drafts stay). */
export function unpublishConfirm(n: number, title?: string): string {
  const what = title ? `"${title}"` : `${n} page${n === 1 ? "" : "s"}`;
  return `Take ${what} offline? Visitors get "not found" until ${n === 1 ? "it's" : "they're"} published again. The draft${n === 1 ? " is" : "s are"} kept.`;
}

export function unpublishedText(r: { unpublished: number; skipped: string[] }): string {
  const done = r.unpublished ? `${r.unpublished} page${r.unpublished === 1 ? "" : "s"} taken offline.` : "Nothing to unpublish: those pages weren't live.";
  if (!r.skipped.length) return done;
  const list = r.skipped.length <= 3 ? r.skipped.map((t) => `"${t}"`).join(", ") : `${r.skipped.length} pages`;
  return `${r.unpublished ? done : ""} Kept ${list} live: ${r.skipped.length === 1 ? "it's a step" : "they're steps"} of a live funnel (unpublish the funnel instead).`.trim();
}

/** Publish: the menu, footer and look go live on every page, and pages with unpublished changes are published. */
export function PublishSiteButton({ subAccountId, websiteId, live, pending }: { subAccountId: string; websiteId: string; live: boolean; pending: number }) {
  const { busy, run } = useRun();
  return (
    <span className="flex items-center gap-2">
      {live ? (
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          onClick={() => {
            if (window.confirm("Take the menu and footer off this site's pages? The pages stay live.")) run(() => unpublishWebsiteAction(subAccountId, websiteId), "The menu and footer are off the pages.");
          }}
        >
          Unpublish menu
        </Button>
      ) : null}
      <Button
        size="sm"
        disabled={busy || (live && pending === 0)}
        onClick={() => run(() => publishWebsiteAction(subAccountId, websiteId), (n: number) => `Website published${n ? ` with ${n} page${n === 1 ? "" : "s"}` : ""}.`)}
        data-publish-site
      >
        {busy ? <Loader2 className="animate-spin" /> : <Rocket />} {live ? (pending ? "Publish changes" : "Published") : "Publish website"}
      </Button>
    </span>
  );
}

export function SiteSettingsForm({
  subAccountId,
  websiteId,
  name,
  homePageId,
  theme,
  pages,
  edit,
  live,
}: {
  subAccountId: string;
  websiteId: string;
  name: string;
  homePageId: string | null;
  theme: { primaryColor?: string | null; style?: "light" | "dark" | null; logoUrl?: string | null; font?: "sans" | "serif" | null };
  pages: { id: string; title: string }[];
  edit: boolean;
  live: boolean;
}) {
  const { busy, run } = useRun();
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  return (
    <div className="max-w-2xl space-y-6">
      <Card>
        <CardHeader title="Settings" description={live ? "The look shows on the live site after you publish." : "The header uses the logo and colour once the website is published."} />
        <CardBody>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const s = (k: string) => String(f.get(k) ?? "").trim();
              run(
                () =>
                  updateWebsiteAction(subAccountId, websiteId, {
                    name: s("name"),
                    homePageId: s("home") || null,
                    theme: { primaryColor: s("color") || null, style: (s("style") || "light") as "light" | "dark", logoUrl: s("logo") || null, font: (s("font") || "sans") as "sans" | "serif" },
                  }),
                "Settings saved.",
              );
            }}
          >
            <fieldset disabled={!edit || busy} className="space-y-4">
              <div>
                <Label htmlFor="site-name">Website name</Label>
                <Input id="site-name" name="name" defaultValue={name} required maxLength={80} />
              </div>
              <div>
                <Label htmlFor="site-home" hint="Opens at the root of the site's domain">
                  Home page
                </Label>
                <Select id="site-home" name="home" defaultValue={homePageId ?? ""}>
                  <option value="">None</option>
                  {pages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="site-logo" hint="https:// image; shown in the header instead of the name">
                  Logo
                </Label>
                <Input id="site-logo" name="logo" type="url" defaultValue={theme.logoUrl ?? ""} placeholder="https://" maxLength={1000} />
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <Label htmlFor="site-color">Main colour</Label>
                  <Input id="site-color" name="color" type="color" defaultValue={theme.primaryColor ?? "#2563eb"} className="h-9 p-1" />
                </div>
                <div>
                  <Label htmlFor="site-style">Header and footer</Label>
                  <Select id="site-style" name="style" defaultValue={theme.style ?? "light"}>
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="site-font">Font</Label>
                  <Select id="site-font" name="font" defaultValue={theme.font ?? "sans"}>
                    <option value="sans">Sans serif</option>
                    <option value="serif">Serif</option>
                  </Select>
                </div>
              </div>
            </fieldset>
            {edit ? (
              <div className="flex justify-end">
                <Button type="submit" disabled={busy}>
                  Save
                </Button>
              </div>
            ) : null}
          </form>
        </CardBody>
      </Card>
      {edit ? (
        <Card>
          <CardHeader title="Delete website" description="The menu, footer and page folders go. Every page stays, with its address." />
          <CardBody>
            <Button variant="danger" onClick={() => setDeleting(true)}>
              <Trash2 /> Delete website
            </Button>
            <DeleteWebsiteDialog subAccountId={subAccountId} site={deleting ? { id: websiteId, name } : null} onOpenChange={setDeleting} onDone={() => router.push(`/s/${subAccountId}/websites`)} />
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}

/** The site's domain: its root opens the home page and every page lives at domain/<address>. */
export function DomainForm({
  subAccountId,
  websiteId,
  domainId,
  home,
  domains,
  edit,
}: {
  subAccountId: string;
  websiteId: string;
  domainId: string | null;
  home: { title: string } | null;
  domains: (ShownDomain & { id: string })[];
  edit: boolean;
}) {
  const { busy, run } = useRun();
  const current = domains.find((d) => d.id === domainId) ?? null;
  const st = current ? domainStatus(current.status) : null;
  return (
    <div className="max-w-2xl space-y-6">
      <Card>
        <CardHeader title="Domain" description="The domain's root opens the home page; every page of the site is at the domain followed by its address." />
        <CardBody className="space-y-4">
          {current ? (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line px-3 py-2" data-site-domain>
              <Globe className="size-4 text-muted" />
              <a href={`https://${current.hostname}/`} target="_blank" rel="noreferrer" className="font-medium text-ink hover:underline">
                {current.hostname}
              </a>
              {st ? <Badge tone={st.tone}>{st.label}</Badge> : null}
              <span className="text-xs text-muted">{home ? `Root opens "${home.title}"` : "Pick a home page under Settings"}</span>
              {edit ? (
                <Button variant="secondary" size="sm" className="ml-auto" disabled={busy} onClick={() => run(() => updateWebsiteAction(subAccountId, websiteId, { domainId: null }), "Domain disconnected from the website. The pages stay live on it.")}>
                  Disconnect
                </Button>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted">No domain connected. Pages are live on the app&apos;s address until you connect one.</p>
          )}
          {current && current.status !== "active" ? (
            <div className="flex flex-wrap items-start justify-between gap-3">
              <DomainStatusNote domain={current} />
              {edit ? <DomainCheckButton domain={current} check={checkDomainAction.bind(null, subAccountId, current.id)} /> : null}
            </div>
          ) : null}
          {edit ? (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const id = String(new FormData(e.currentTarget).get("domain") ?? "");
                if (id) run(() => updateWebsiteAction(subAccountId, websiteId, { domainId: id }), "Domain connected. Its root now opens the home page.");
              }}
            >
              <div className="min-w-56 flex-1">
                <Label htmlFor="site-domain">{current ? "Switch to another domain" : "Connect a domain"}</Label>
                <Select id="site-domain" name="domain" defaultValue="" required>
                  <option value="" disabled>
                    Choose a domain
                  </option>
                  {domains
                    .filter((d) => d.id !== domainId)
                    .map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.hostname}
                        {d.status === "active" ? "" : d.status === "issuing_ssl" ? " (issuing SSL certificate)" : d.status === "error" ? " (problem: see Domains)" : " (waiting for DNS)"}
                      </option>
                    ))}
                </Select>
              </div>
              <Button type="submit" disabled={busy}>
                Connect
              </Button>
            </form>
          ) : null}
          <p className="text-xs text-muted">
            Add a new domain (and its DNS records) under{" "}
            <Link href={`/s/${subAccountId}/pages/domains`} className="text-brand hover:underline">
              Pages → Domains
            </Link>
            , then connect it here.
          </p>
        </CardBody>
      </Card>
    </div>
  );
}
