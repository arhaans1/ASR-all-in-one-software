import type { youtubeConnection } from "@asr/core";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { disconnectYouTubeAction } from "../actions";

/**
 * Only for accounts that still have a YouTube sign-in saved from the old "Connect YouTube": the app no longer uses
 * it (live webinars take a pasted YouTube live link), so this removes it and asks Google to revoke it.
 */
export function OldYouTubeConnectionCard({ conn, subAccountId, webinarId }: { conn: NonNullable<Awaited<ReturnType<typeof youtubeConnection>>>; subAccountId: string; webinarId: string }) {
  return (
    <Card>
      <CardHeader title="Old YouTube connection" description="Not used any more: live webinars now play the YouTube live link you paste in Setup." />
      <CardBody className="space-y-3 text-sm">
        <p className="text-muted">
          A YouTube sign-in for <b className="text-ink">{conn.channelTitle}</b> is still saved from before. Remove it to delete it here and revoke it at Google.
        </p>
        <ActionForm action={disconnectYouTubeAction.bind(null, subAccountId, webinarId)}>
          <SubmitButton size="sm" variant="ghost">Remove the old YouTube connection</SubmitButton>
        </ActionForm>
      </CardBody>
    </Card>
  );
}
