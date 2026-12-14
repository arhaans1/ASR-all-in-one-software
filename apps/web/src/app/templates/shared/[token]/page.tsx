import { sharedTemplateInfo, templateImportAgencies } from "@asr/core";
import { AlertCircle, Layers } from "lucide-react";
import type { ReactNode } from "react";
import { Badge, Card } from "@/components/ui";
import { asUser, requireUser } from "@/lib/session";
import { ImportSharedTemplate } from "./import-form";

export const metadata = { title: "Shared template" };

const LABELS: Record<string, string> = {
  custom_field_definitions: "fields",
  custom_values: "values",
  pipelines: "pipelines",
  forms: "forms",
  pages: "pages",
  workflows: "automations",
  funnels: "funnels",
  calendars: "calendars",
  products: "products",
  brand_kits: "brand kit",
};

function Frame({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12">
      <Card className="w-full max-w-md p-8">{children}</Card>
    </main>
  );
}

/**
 * A template share link (docs/HIERARCHY.md "Share links"): shows what's in the template and who shared it, and imports a
 * copy into one of the person's agencies where they manage templates. Signed-out visitors are sent to sign in first.
 */
export default async function SharedTemplatePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  await requireUser();
  const { info, agencies } = await asUser(async (tx) => ({ info: await sharedTemplateInfo(tx, token), agencies: await templateImportAgencies(tx) }));

  if (!info)
    return (
      <Frame>
        <span className="flex size-11 items-center justify-center rounded-full bg-danger/10 text-danger">
          <AlertCircle className="size-5" />
        </span>
        <h1 className="mt-4 text-lg font-semibold text-ink">This link doesn&apos;t work</h1>
        <p className="mt-1 text-sm text-muted">The template was deleted or its link was turned off. Ask the person who shared it for a new link.</p>
      </Frame>
    );

  return (
    <Frame>
      <span className="flex size-11 items-center justify-center rounded-full bg-brand-soft text-brand">
        <Layers className="size-5" />
      </span>
      <p className="mt-4 text-sm text-muted">{info.agency_name} shared a template</p>
      <h1 className="mt-1 text-xl font-semibold tracking-tight text-ink" data-shared-template={info.name}>
        {info.name}
      </h1>
      {info.description ? <p className="mt-2 text-sm text-muted">{info.description}</p> : null}
      <div className="mt-3 flex flex-wrap gap-1.5">
        {Object.entries(LABELS)
          .filter(([k]) => info.counts[k])
          .map(([k, label]) => (
            <Badge key={k} tone="neutral">
              {info.counts[k]} {label}
            </Badge>
          ))}
      </div>
      <p className="mt-4 text-xs text-muted">
        A copy goes into your agency&apos;s Templates, as it is now; later changes by {info.agency_name} don&apos;t reach it. Secrets aren&apos;t copied: webhook secrets, custom webhook
        header values and custom values&apos; values are left empty for you to fill in.
      </p>
      {agencies.length ? (
        <ImportSharedTemplate token={token} agencies={agencies.map((a) => ({ id: a.id, name: a.name }))} />
      ) : (
        <p className="mt-4 text-sm text-danger">You need to manage templates in an agency to import this. Ask your agency&apos;s owner.</p>
      )}
    </Frame>
  );
}
