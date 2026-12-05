import { getWebinar } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { asUser, requireModule } from "@/lib/session";
import { evergreenCopyAction, hostAction, liveConsoleAction, youtubeStatusAction } from "../../actions";
import { HostConsole } from "./console";

export const metadata = { title: "Host console" };

/** The live webinar's host console (WebinarJam-style). */
export default async function LivePage({ params }: { params: Promise<{ subAccountId: string; webinarId: string }> }) {
  const { subAccountId, webinarId } = await params;
  const ctx = await requireModule(subAccountId, "webinars");
  if (!/^[0-9a-f-]{36}$/i.test(webinarId)) notFound();
  const w = await asUser((tx) => getWebinar(tx, subAccountId, webinarId));
  if (!w) notFound();
  return (
    <>
      <Link href={`/s/${subAccountId}/webinars/${webinarId}`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {w.title}
      </Link>
      {w.kind !== "live" ? (
        <p className="text-sm text-muted">This is an evergreen webinar; it runs by itself. Switch it to Live in Setup to host it.</p>
      ) : (
        <HostConsole load={liveConsoleAction.bind(null, subAccountId, webinarId)} act={hostAction.bind(null, subAccountId, webinarId)} copy={evergreenCopyAction.bind(null, subAccountId, webinarId)} youtube={youtubeStatusAction.bind(null, subAccountId, webinarId)} timeZone={ctx.subAccount.timezone} />
      )}
    </>
  );
}
