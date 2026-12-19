import { firstAgencySection } from "@asr/core";
import { ButtonLink, Card } from "@/components/ui";
import { requireAgencyHub } from "@/lib/session";

export const metadata = { title: "No access" };

/** Where a direct link to an agency section someone's role doesn't open lands (docs/HIERARCHY.md "Agency sections"). */
export default async function AgencyNoAccessPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgencyHub(agencyId);
  const first = firstAgencySection(ctx);
  return (
    <Card className="mx-auto mt-10 max-w-lg p-6 text-center">
      <h1 className="text-lg font-semibold text-ink">You don't have access</h1>
      <p className="mt-2 text-sm text-muted">Your role doesn't include this part of the agency. Ask an agency owner to add it to your role.</p>
      {first !== null ? (
        <div className="mt-5 flex justify-center">
          <ButtonLink href={`/agency/${agencyId}${first}`} variant="secondary">
            Go to your agency home
          </ButtonLink>
        </div>
      ) : null}
    </Card>
  );
}
