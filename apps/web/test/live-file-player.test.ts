import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { liveVideoStep } from "@asr/core/course-video";
import { WrappedPlayer } from "../src/components/video/wrapped-player";

const DRIVE = "https://drive.google.com/file/d/1AbCdEfGhIjKlMn_op-QrStUvWxYz/view?usp=sharing";
const render = (props: Parameters<typeof WrappedPlayer>[0]) => renderToStaticMarkup(createElement(WrappedPlayer, props));

describe("evergreen webinars with a Google Drive or .mp4 video", () => {
  it("live: the app's own player at the session's time, no browser controls and never Drive's player", () => {
    const html = render({ url: DRIVE, mode: "live", liveOffset: () => 120, startLabel: "Join the webinar" });
    expect(html).toContain('src="https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMn_op-QrStUvWxYz&amp;export=download&amp;confirm=t"');
    expect(html).not.toMatch(/<video[^>]* controls=""/);
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("drive.google.com/file/d/1AbCdEfGhIjKlMn_op-QrStUvWxYz/preview");
    expect(html).toContain("Join the webinar");
    const mp4 = render({ url: "https://cdn.example.com/session.mp4", mode: "live", liveOffset: () => 0, startLabel: "Join the webinar" });
    expect(mp4).toContain("Join the webinar");
    expect(mp4).not.toMatch(/<video[^>]* controls=""/);
  });

  it("replay: the browser's own player with its controls (Drive's player stays the fallback there)", () => {
    const html = render({ url: DRIVE, mode: "free" });
    expect(html).toMatch(/<video[^>]* controls=""/);
    expect(html).not.toContain("Join the webinar");
  });

  it("keeps a live file in step with the session clock", () => {
    // In step and playing: nothing to do.
    expect(liveVideoStep({ time: 100, want: 101, duration: 3600, paused: false })).toEqual({ end: false, seekTo: null, play: false });
    // Drifted (slow connection, or paused from the keyboard): back to the session's time, and playing again.
    expect(liveVideoStep({ time: 100, want: 160, duration: 3600, paused: true })).toEqual({ end: false, seekTo: 160, play: true });
    expect(liveVideoStep({ time: 30, want: -5, duration: NaN, paused: false })).toEqual({ end: false, seekTo: 0, play: false });
    // Not loaded yet (no duration): still seeks, never ends.
    expect(liveVideoStep({ time: 0, want: 900, duration: NaN, paused: true })).toEqual({ end: false, seekTo: 900, play: true });
    // Past the end of the video: the session is over.
    expect(liveVideoStep({ time: 3599, want: 3599.5, duration: 3600, paused: false }).end).toBe(true);
    // A live webinar (no session clock): just keeps playing.
    expect(liveVideoStep({ time: 10, want: null, duration: 3600, paused: true })).toEqual({ end: false, seekTo: null, play: true });
  });
});
