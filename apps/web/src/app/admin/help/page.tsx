import { KB_AUDIENCES, searchKbArticles, type KbAudience } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { HelpCenter } from "@/components/help/help-center";
import { AppShell } from "@/components/shell/app-shell";
import { buttonClass } from "@/components/ui/button";
import { asSupportStaff } from "@/lib/session";
import { syncKbArticlesAction } from "./actions";

export const metadata = { title: "Help articles" };

/** Super admin: every help article (drafts and admin ones too), search, new article, update built-in articles. */
export default async function AdminHelpPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const q = ((await searchParams).q ?? "").trim().slice(0, 200);
  const audiences: KbAudience[] = [...KB_AUDIENCES];
  const results = await asSupportStaff((tx) => searchKbArticles(tx, q, { audiences, limit: 200 }));
  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Super admin" }} currentHref="/admin">
      <HelpCenter
        base="/admin/help/a"
        searchAction="/admin/help"
        query={q}
        results={results}
        audiences={audiences}
        actions={
          <div className="flex flex-wrap gap-2">
            <ConfirmDialog
              trigger="Update built-in articles"
              triggerVariant="secondary"
              triggerSize="md"
              danger={false}
              title="Update built-in articles?"
              description="Adds new built-in articles and updates the ones nobody has edited here. Articles you've edited stay as they are."
              action={syncKbArticlesAction}
              confirmLabel="Update"
            />
            <Link href="/admin/help/new" className={buttonClass("primary")}>
              New article
            </Link>
          </div>
        }
      />
    </AppShell>
  );
}
