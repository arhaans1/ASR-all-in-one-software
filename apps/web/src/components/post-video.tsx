import { youtubeThumbnail } from "@asr/core/course-video";
import { firstVideoLink } from "@asr/core/post-links";
import { Play } from "lucide-react";
import { WrappedPlayer } from "@/components/video/wrapped-player";

/**
 * The first YouTube, Vimeo, Loom or Bunny link of a post, played under it (docs/COMMUNITY.md "Links and videos in
 * posts"), in the portal and on the team's post page. Nothing when the post has no such link.
 */
export function PostVideo({ body, title }: { body: string; title?: string | null }) {
  const video = firstVideoLink(body);
  if (!video) return null;
  return (
    <div data-post-video={video.provider} className="mt-4 overflow-hidden rounded-xl">
      <WrappedPlayer url={video.url} title={title ?? undefined} />
    </div>
  );
}

/**
 * The feed's preview of a post's video: YouTube's thumbnail (or a dark frame for other players) with a play button.
 * The whole card links to the post, where the video plays.
 */
export function PostVideoPreview({ body }: { body: string }) {
  const video = firstVideoLink(body);
  if (!video) return null;
  const thumb = youtubeThumbnail(video.url);
  return (
    <div data-post-video-preview={video.provider} className="relative mt-3 aspect-video w-full overflow-hidden rounded-xl bg-neutral-900">
      {thumb ? (
        // eslint-disable-next-line @next/next/no-img-element -- YouTube's own thumbnail
        <img src={thumb} alt="" loading="lazy" className="size-full object-cover" />
      ) : (
        <span className="absolute bottom-3 left-3 text-xs font-medium text-white/70">{video.provider} video</span>
      )}
      <span className="absolute inset-0 grid place-items-center">
        <span className="grid size-14 place-items-center rounded-full bg-black/60 text-white shadow-lg ring-1 ring-white/20">
          <Play className="ml-0.5 size-6 fill-current" aria-label={`Play ${video.provider} video`} />
        </span>
      </span>
    </div>
  );
}
