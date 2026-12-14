// The video element's options (docs/FUNNELS.md "Video options"), zod-free so the visitor's page can use it: autoplay
// (always muted, which browsers require), loop, hidden controls, a cover image shown until the visitor clicks play, and
// a sticky player that keeps playing in a corner once the visitor scrolls past it.

import type { VideoEmbed } from "../course-video";
import type { PageNode } from "./types";

export type VideoOptions = { autoplay: boolean; loop: boolean; controls: boolean; cover: string | null; sticky: boolean };

const IMAGE = /^https:\/\/[^\s"'<>`]+$/;

/** A video element's options, with defaults (controls on, the rest off). */
export function videoOptions(node: Pick<PageNode, "props">): VideoOptions {
  const p = node.props as Record<string, unknown>;
  const cover = typeof p.cover === "string" && IMAGE.test(p.cover) ? p.cover : null;
  return { autoplay: p.autoplay === true, loop: p.loop === true, controls: p.controls !== false, cover, sticky: p.sticky === true };
}

/**
 * The player's address for an embedded video with these options. `play`: the visitor clicked the cover, so it starts
 * now (with sound: the click allows it). Providers that don't take an option ignore it.
 */
export function videoPlayerSrc(embed: Extract<VideoEmbed, { kind: "iframe" }>, o: VideoOptions, play = false): string {
  const u = new URL(embed.src);
  const set = (k: string, v: string) => u.searchParams.set(k, v);
  const start = o.autoplay || play;
  const muted = o.autoplay && !play;
  switch (embed.provider) {
    case "YouTube": {
      set("modestbranding", "1");
      set("playsinline", "1");
      if (start) set("autoplay", "1");
      if (muted) set("mute", "1");
      if (o.loop) {
        // YouTube loops one video only as a playlist of itself.
        set("loop", "1");
        const id = u.pathname.split("/").pop();
        if (id) set("playlist", id);
      }
      if (!o.controls) set("controls", "0");
      break;
    }
    case "Vimeo":
      if (start) set("autoplay", "1");
      if (muted) set("muted", "1");
      if (o.loop) set("loop", "1");
      if (!o.controls) set("controls", "0");
      break;
    case "Bunny":
      if (start) set("autoplay", "true");
      if (muted) set("muted", "true");
      if (o.loop) set("loop", "true");
      break;
    case "Loom":
      if (start) set("autoplay", "1");
      if (muted) set("muted", "1");
      if (!o.controls) set("hide_owner", "true");
      break;
  }
  return u.toString();
}
