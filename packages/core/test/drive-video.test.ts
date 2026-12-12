import { describe, expect, it } from "vitest";
import { checkDriveVideo, driveFileId, videoEmbed, videoEndTrackable } from "../src";

const ID = "1AbCdEfGhIjKlMn_op-QrStUv";

describe("Google Drive videos", () => {
  it("reads the file id from the usual Drive link shapes", () => {
    for (const link of [
      `https://drive.google.com/file/d/${ID}/view?usp=sharing`,
      `https://drive.google.com/file/d/${ID}/preview`,
      `https://drive.google.com/file/u/0/d/${ID}/view`,
      `https://drive.google.com/open?id=${ID}`,
      `https://drive.google.com/uc?export=download&id=${ID}`,
      `https://docs.google.com/file/d/${ID}/edit`,
      `https://drive.usercontent.google.com/download?id=${ID}&export=download`,
      `  https://drive.google.com/file/d/${ID}/view  `,
    ])
      expect(driveFileId(link), link).toBe(ID);
    for (const link of [
      "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMn",
      "https://docs.google.com/document/d/1AbCdEfGhIjKlMn_op-Q/edit",
      `https://drive.google.com/file/d/short/view`,
      `https://evil.example.com/file/d/${ID}/view`,
      `https://drive.google.com/open?id=${ID}<script>`,
      "not a link",
    ])
      expect(driveFileId(link), link).toBeNull();
  });

  it("plays in the browser's own player, with Drive's player as the fallback", () => {
    expect(videoEmbed(`https://drive.google.com/open?id=${ID}`)).toEqual({
      kind: "video",
      provider: "Google Drive",
      src: `https://drive.usercontent.google.com/download?id=${ID}&export=download&confirm=t`,
      fallback: `https://drive.google.com/file/d/${ID}/preview`,
    });
    // "Lessons with a video" can follow the end of a Drive video, as for other video files.
    expect(videoEndTrackable(`https://drive.google.com/file/d/${ID}/view`)).toBe(true);
  });

  const answer = (status: number, headers: Record<string, string>, body = "") => (async () => new Response(status === 304 || (status >= 300 && status < 400) ? null : body, { status, headers })) as unknown as typeof fetch;

  it("checks the file the way a viewer's browser would get it", async () => {
    let asked: { url: string; init?: RequestInit } | null = null;
    const ok = (async (url: string, init?: RequestInit) => {
      asked = { url, init };
      return new Response("x", { status: 206, headers: { "content-type": "video/mp4", "content-range": "bytes 0-0/52428800", "content-disposition": `attachment; filename="Masterclass.mp4"` } });
    }) as unknown as typeof fetch;
    expect(await checkDriveVideo(ID, ok)).toEqual({ status: "ok", name: "Masterclass.mp4", size: 52428800, mov: false });
    expect(asked!.url).toBe(`https://drive.usercontent.google.com/download?id=${ID}&export=download&confirm=t`);
    expect(asked!.init).toMatchObject({ headers: { range: "bytes=0-0" }, redirect: "manual" });

    expect(await checkDriveVideo(ID, answer(206, { "content-type": "video/quicktime", "content-range": "bytes 0-0/9", "content-disposition": "attachment; filename*=UTF-8''Clinic%20tour.mov" }, "x"))).toEqual({ status: "ok", name: "Clinic tour.mov", size: 9, mov: true });
    expect(await checkDriveVideo(ID, answer(206, { "content-type": "application/octet-stream", "content-range": "bytes 0-0/9", "content-disposition": `attachment; filename="lesson.mp4"` }, "x"))).toMatchObject({ status: "ok", name: "lesson.mp4" });
    expect(await checkDriveVideo(ID, answer(206, { "content-type": "application/pdf", "content-disposition": `attachment; filename="notes.pdf"` }, "x"))).toEqual({ status: "not_video" });
    expect(await checkDriveVideo(ID, answer(302, { location: "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fdrive.google.com" }))).toEqual({ status: "private" });
    expect(await checkDriveVideo(ID, answer(200, { "content-type": "text/html; charset=utf-8" }, "<html>Sign in to continue to Google Drive</html>"))).toEqual({ status: "private" });
    expect(await checkDriveVideo(ID, answer(403, { "content-type": "text/html" }, "<p>Sorry, you can't view or download this file at this time. Too many users have viewed or downloaded this file recently.</p>"))).toEqual({ status: "limited" });
    expect(await checkDriveVideo(ID, answer(404, { "content-type": "text/html" }, "Not found"))).toEqual({ status: "missing" });
    expect(await checkDriveVideo(ID, answer(500, { "content-type": "text/plain" }, "oops"))).toEqual({ status: "unknown" });
    expect(await checkDriveVideo(ID, (async () => Promise.reject(new Error("offline"))) as unknown as typeof fetch)).toEqual({ status: "unknown" });
    expect(await checkDriveVideo("../../etc", ok)).toEqual({ status: "missing" });
  });
});
