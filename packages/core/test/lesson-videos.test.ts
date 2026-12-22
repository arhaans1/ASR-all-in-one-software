import { describe, expect, it, vi } from "vitest";
import { LESSON_VIDEO_SECONDS, lessonVideoLink, libraryVideoOf, privateVideoPath } from "../src";

// docs/COURSES.md "Private lesson videos": a lesson's Library video plays from a signed link to a private copy.
const SUB = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const OTHER = "11111111-2222-4333-8444-555555555555";
const ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co",
  SUPABASE_SECRET_KEY: "sb-secret",
  R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  R2_ACCESS_KEY_ID: "test-access-key",
  R2_SECRET_ACCESS_KEY: "test-secret-key",
  R2_PUBLIC_BUCKET: "asr-library-public",
  R2_PRIVATE_BUCKET: "asr-library-private",
  NEXT_PUBLIC_R2_PUBLIC_URL: "https://files.example.com",
};
const supaUrl = (path: string) => `https://proj.supabase.co/storage/v1/object/public/media/${path}`;

function fakeFetch(reply: (req: Request) => Response | Promise<Response>) {
  const calls: Request[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    calls.push(req.clone());
    return reply(req);
  }) as typeof fetch;
  return { f, calls };
}

describe("libraryVideoOf", () => {
  it("finds the account's own Library videos in Supabase and R2", () => {
    expect(libraryVideoOf(supaUrl(`${SUB}/videos/intro%20one.mp4`), SUB, ENV)).toEqual({ storage: "supabase", path: `${SUB}/videos/intro one.mp4` });
    expect(libraryVideoOf(`https://files.example.com/${SUB}/library/abc.MOV`, SUB, ENV)).toEqual({ storage: "r2", path: `${SUB}/library/abc.MOV` });
  });
  it("leaves other videos alone", () => {
    expect(libraryVideoOf("https://www.youtube.com/watch?v=abcdefghijk", SUB, ENV)).toBeNull();
    expect(libraryVideoOf("https://cdn.example.org/v.mp4", SUB, ENV)).toBeNull();
    // Another account's file, an image, a traversal, no settings.
    expect(libraryVideoOf(supaUrl(`${OTHER}/videos/a.mp4`), SUB, ENV)).toBeNull();
    expect(libraryVideoOf(supaUrl(`${SUB}/images/a.png`), SUB, ENV)).toBeNull();
    expect(libraryVideoOf(supaUrl(`${SUB}/../${OTHER}/a.mp4`), SUB, ENV)).toBeNull();
    expect(libraryVideoOf(supaUrl(`${SUB}/a.mp4`), SUB, {})).toBeNull();
    expect(libraryVideoOf("http://proj.supabase.co/storage/v1/object/public/media/" + `${SUB}/a.mp4`, SUB, ENV)).toBeNull();
    expect(libraryVideoOf(null, SUB, ENV)).toBeNull();
  });
  it("keeps the private copy in the account's own folder", () => {
    expect(privateVideoPath(`${SUB}/videos/a.mp4`)).toBe(`${SUB}/course-videos/videos/a.mp4`);
  });
});

describe("lessonVideoLink", () => {
  it("passes other videos through unchanged, without any request", async () => {
    const { f, calls } = fakeFetch(() => new Response(null, { status: 500 }));
    expect(await lessonVideoLink(SUB, "https://youtu.be/abcdefghijk", ENV, f)).toBe("https://youtu.be/abcdefghijk");
    expect(await lessonVideoLink(SUB, null, ENV, f)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("Supabase: signs the private copy, making it first when it isn't there", async () => {
    let copied = false;
    const { f, calls } = fakeFetch(async (req) => {
      const u = new URL(req.url);
      if (u.pathname.endsWith("/object/copy")) return ((copied = true), Response.json({ Key: "ok" }));
      if (u.pathname.startsWith("/storage/v1/object/sign/library/")) {
        return copied ? Response.json({ signedURL: `/object/sign/library/${SUB}/course-videos/v/a.mp4?token=t` }) : Response.json({ error: "not_found" }, { status: 400 });
      }
      return new Response(null, { status: 404 });
    });
    const link = await lessonVideoLink(SUB, supaUrl(`${SUB}/v/a.mp4`), ENV, f);
    expect(link).toBe(`https://proj.supabase.co/storage/v1/object/sign/library/${SUB}/course-videos/v/a.mp4?token=t`);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      `/storage/v1/object/sign/library/${SUB}/course-videos/v/a.mp4`,
      "/storage/v1/object/copy",
      `/storage/v1/object/sign/library/${SUB}/course-videos/v/a.mp4`,
    ]);
    expect(await calls[0]!.json()).toEqual({ expiresIn: LESSON_VIDEO_SECONDS });
    expect(await calls[1]!.json()).toEqual({ bucketId: "media", sourceKey: `${SUB}/v/a.mp4`, destinationBucket: "library", destinationKey: `${SUB}/course-videos/v/a.mp4` });
    expect(calls[1]!.headers.get("authorization")).toBe("Bearer sb-secret");
    // Next open: the copy is there, one call.
    calls.length = 0;
    expect(await lessonVideoLink(SUB, supaUrl(`${SUB}/v/a.mp4`), ENV, f)).toBe(link);
    expect(calls).toHaveLength(1);
  });

  it("never falls back to the public address", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { f } = fakeFetch(() => Response.json({ error: "nope" }, { status: 500 }));
    expect(await lessonVideoLink(SUB, supaUrl(`${SUB}/v/b.mp4`), ENV, f)).toBeNull();
    expect(await lessonVideoLink(SUB, supaUrl(`${SUB}/v/b.mp4`), { NEXT_PUBLIC_SUPABASE_URL: ENV.NEXT_PUBLIC_SUPABASE_URL }, f)).toBeNull();
    err.mockRestore();
  });

  it("R2: copies into the private bucket once, then gives a presigned link", async () => {
    const { f, calls } = fakeFetch((req) => {
      if (req.method === "HEAD") return new Response(null, { status: 404 });
      if (req.method === "PUT") return new Response("<CopyObjectResult/>", { status: 200 });
      return new Response(null, { status: 500 });
    });
    const url = `https://files.example.com/${SUB}/library/c.mp4`;
    const link = await lessonVideoLink(SUB, url, ENV, f);
    const u = new URL(link!);
    expect(u.pathname).toBe(`/asr-library-private/${SUB}/course-videos/library/c.mp4`);
    expect(u.searchParams.get("X-Amz-Expires")).toBe(String(LESSON_VIDEO_SECONDS));
    expect(u.searchParams.get("X-Amz-Signature")).toBeTruthy();
    // Is the copy there, how big is the original (over 4 GB it's copied in parts), then the copy.
    expect(calls.map((c) => c.method)).toEqual(["HEAD", "HEAD", "PUT"]);
    expect(calls[2]!.headers.get("x-amz-copy-source")).toBe(`/asr-library-public/${SUB}/library/c.mp4`);
    // Known now: no more storage calls, just a new signature.
    calls.length = 0;
    expect(await lessonVideoLink(SUB, url, ENV, f)).toContain("X-Amz-Signature=");
    expect(calls).toHaveLength(0);
  });
});
