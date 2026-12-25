import { studentEngagement, studentRecordings } from "@asr/core";
import { PlayCircle, Video } from "lucide-react";
import { notFound } from "next/navigation";
import { IntentLink as Link } from "@/components/intent-link";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { eCard, eChip, eMuted, ePrimary } from "../_ui/engagement/styles";
import { requirePortal } from "../_ui/load";
import { PortalShell } from "../_ui/shell";
import { PageTitle, PortalCanvas } from "../_ui/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Recordings", robots: { index: false } };

/**
 * Recordings (docs/COMMUNITY.md "Replays"): every past event with a replay, newest first, for the groups the member can
 * open. Only when the team turned the page on (Engagement → Events); otherwise it isn't there.
 */
export default async function Recordings({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const { contactId, home } = await requirePortal(sub, "/recordings");
  const [list, tz] = await portalTx(async (tx) => [await studentRecordings(tx, sub, contactId), (await studentEngagement(tx, sub, contactId))?.timezone ?? "Asia/Kolkata"] as const);
  if (!list) notFound();
  const when = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: tz });
  return (
    <PortalShell sub={sub} tab="recordings" home={home}>
      <PortalCanvas width="max-w-5xl" className="space-y-5">
        <PageTitle title="Recordings" count={list.length} sub="Missed a live session? Catch up here." />
        {list.length === 0 ? (
          <div data-empty-state="recordings" className={`${eCard} px-6 py-10 text-center`}>
            <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-[var(--primary-soft)]">
              <Video className="size-6 text-[var(--primary-ink)]" aria-hidden="true" />
            </span>
            <p className="mt-4 text-lg font-semibold">No recordings yet</p>
            <p className={`mx-auto mt-1 max-w-sm text-[15px] ${eMuted}`}>Replays of live sessions show here after they end.</p>
            <Link href={`${base}/calendar`} className={`${ePrimary} mt-5`}>
              See upcoming events
            </Link>
          </div>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {list.map((r) => (
              <li key={r.id}>
                <a href={`${base}/calendar/${r.id}/replay`} target="_blank" rel="noopener noreferrer" data-recording={r.id} className={`${eCard} group block h-full overflow-hidden transition duration-200 hover:border-[var(--primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] motion-reduce:transition-none`}>
                  <div className="relative aspect-video bg-[var(--surface-alt)]">
                    {r.cover_url ? (
                      // eslint-disable-next-line @next/next/no-img-element -- the team's own image
                      <img src={r.cover_url} alt="" className="size-full object-cover" />
                    ) : null}
                    <span className="absolute inset-0 flex items-center justify-center">
                      <PlayCircle className="size-12 text-[var(--primary-ink)] drop-shadow-sm" aria-hidden="true" />
                    </span>
                  </div>
                  <div className="space-y-1.5 p-4">
                    {r.series_label ? <p className="text-[13px] font-semibold tracking-wide text-[var(--primary-ink)] uppercase">{r.series_label}</p> : null}
                    <p className="text-base leading-snug font-semibold">{r.title}</p>
                    <div className="flex flex-wrap gap-1.5">
                      <span className={eChip}>{when.format(new Date(r.starts_at))}</span>
                      <span className={eChip}>{r.community_name}</span>
                    </div>
                    {r.description ? <p className={`line-clamp-2 text-sm ${eMuted}`}>{r.description}</p> : null}
                  </div>
                </a>
              </li>
            ))}
          </ul>
        )}
      </PortalCanvas>
    </PortalShell>
  );
}
