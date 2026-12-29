import type { CommFile } from "@asr/core/comm-hub-client";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessageFiles } from "../src/components/comm-hub/message-parts";

const file = (name: string, mime: string): CommFile => ({ id: "f1", name, mime, size: 2048, width: null, height: null, removed: false, image: mime.startsWith("image/"), video: mime.startsWith("video/") });
const html = (f: CommFile) => renderToStaticMarkup(createElement(MessageFiles, { files: [f] }));

describe("a chat message's files", () => {
  it.each([
    ["leads.csv", "text/csv", "CSV", "lucide-file-spreadsheet"],
    ["notes.txt", "text/plain", "Text", "lucide-file-text"],
    ["assets.zip", "application/zip", "ZIP", "lucide-file-archive"],
  ])("shows %s as a chip that downloads it", (name, mime, label, icon) => {
    const out = html(file(name, mime));
    expect(out).toContain('href="/api/comm-hub/files/f1?download=1"');
    expect(out).toContain(name);
    expect(out).toContain(`${label} · 2 KB`);
    expect(out).toContain(icon);
    expect(out).not.toContain("<audio");
  });

  it("plays an MP3, with its name and a download", () => {
    const out = html(file("jingle.mp3", "audio/mpeg"));
    expect(out).toMatch(/<audio src="\/api\/comm-hub\/files\/f1" controls=""/);
    expect(out).toContain('aria-label="Download jingle.mp3"');
    expect(out).toContain("MP3 · 2 KB");
    expect(out).not.toContain("data-comm-voice-note");
  });

  it("keeps a voice note as just its player", () => {
    const out = html(file("Voice note 1.webm", "audio/webm"));
    expect(out).toContain("data-comm-voice-note");
    expect(out).not.toContain("download=1");
  });
});
