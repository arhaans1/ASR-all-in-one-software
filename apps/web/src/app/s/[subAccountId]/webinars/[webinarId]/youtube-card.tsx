import { parseYouTubeLive, youtubeConfigured, youtubeConnection, youtubeLiveDetails } from "@asr/core";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConnectButton } from "@/components/connect-button";
import { CopyText } from "@/components/copy-text";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { createYouTubeLiveAction, disconnectYouTubeAction } from "../actions";

const NOTICES: Record<string, string> = {
  connected: "YouTube connected.",
  cancelled: "Connecting YouTube was cancelled.",
  nochannel: "That Google account has no YouTube channel. Create one at youtube.com, then connect again.",
  error: "Couldn't connect YouTube. Please try again.",
};

/** "Connect YouTube" for live webinars, or paste a stream link by hand (Video link above). */
export function YouTubeCard({ conn, subAccountId, webinar, notice }: { conn: Awaited<ReturnType<typeof youtubeConnection>>; subAccountId: string; webinar: { id: string; youtube: unknown }; notice?: string }) {
  const live = parseYouTubeLive(webinar.youtube);
  const details = live ? youtubeLiveDetails(live) : null;
  return (
    <Card>
      <CardHeader title="YouTube Live" description="Stream from OBS, StreamYard or the YouTube app. Attendees watch it in your own player." />
      <CardBody className="space-y-3 text-sm">
        {notice && NOTICES[notice] ? <p className="rounded-md bg-surface-muted px-3 py-2 text-ink">{NOTICES[notice]}</p> : null}
        {!youtubeConfigured() ? (
          <p className="text-muted">Start a live stream in YouTube Studio (or the YouTube app), set it to Unlisted, and paste its link in Video link above. Attendees watch it in your own player.</p>
        ) : !conn ? (
          <>
            <p className="text-muted">Connect your YouTube channel once. We'll create an unlisted live stream for each webinar and give you the stream key.</p>
            <ConnectButton href={`/api/youtube-oauth/start?sub=${subAccountId}&webinar=${webinar.id}`} brand="youtube" provider="YouTube" size="sm">
              Connect YouTube
            </ConnectButton>
          </>
        ) : (
          <>
            <p className="text-ink">
              Connected: <b>{conn.channelTitle}</b>
            </p>
            {conn.lastError ? <p className="text-danger">{conn.lastError}</p> : null}
            {details ? (
              <div className="space-y-2 rounded-lg bg-surface-muted p-3">
                <p className="text-xs text-muted">Server (RTMP)</p>
                <div className="flex items-center gap-1"><code className="min-w-0 flex-1 truncate font-mono text-xs">{details.ingestionAddress}</code><CopyText text={details.ingestionAddress} /></div>
                <p className="text-xs text-muted">Stream key (keep it private)</p>
                <div className="flex items-center gap-1"><code className="min-w-0 flex-1 truncate font-mono text-xs">{details.streamKey}</code><CopyText text={details.streamKey} /></div>
                <a href={details.studioUrl} target="_blank" rel="noreferrer" className="text-xs text-brand hover:underline">Open in YouTube Studio</a>
              </div>
            ) : (
              <ActionForm action={createYouTubeLiveAction.bind(null, subAccountId, webinar.id)}>
                <SubmitButton size="sm">Create the YouTube live stream</SubmitButton>
              </ActionForm>
            )}
            <p className="text-xs text-muted">Using your webcam in YouTube Studio instead? Start it there and paste its link in Video link.</p>
            <ActionForm action={disconnectYouTubeAction.bind(null, subAccountId, webinar.id)}>
              <SubmitButton size="sm" variant="ghost">Disconnect YouTube</SubmitButton>
            </ActionForm>
          </>
        )}
      </CardBody>
    </Card>
  );
}
