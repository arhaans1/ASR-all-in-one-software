import { Sparkles } from "lucide-react";
import { LibraryPage, type LibrarySearch } from "@/components/library/library-page";
import { ButtonLink, PageHeader } from "@/components/ui";
import { requireMediaLibrary } from "@/lib/session";

export const metadata = { title: "Library" };

/** The Library (docs/ONBOARDING-REVAMP.md §4): the account's folders, files and generated images, Google Drive style. */
export default async function LibraryRoute({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<LibrarySearch> }) {
  const { subAccountId } = await params;
  const [ctx, search] = await Promise.all([requireMediaLibrary(subAccountId), searchParams]);
  // Project Studio waits while the client is held on onboarding (docs/ONBOARDING-REVAMP.md "Onboarding lock").
  const studio = ctx.modules.includes("project_studio") && !ctx.onboardingLocked;
  return (
    <>
      <PageHeader
        title="Library"
        description="Files, docs and sheets in one place: brand assets, ads, funnel images and documents. Generated images are filed here too."
        actions={
          studio ? (
            <ButtonLink href={`/s/${subAccountId}/project-studio`} variant="secondary" size="sm">
              <Sparkles /> Generate images
            </ButtonLink>
          ) : null
        }
      />
      <LibraryPage ctx={ctx} base={`/s/${subAccountId}/media`} search={search} />
    </>
  );
}
