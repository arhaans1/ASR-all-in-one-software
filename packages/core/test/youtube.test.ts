import { describe, expect, it } from "vitest";
import { youtubeId } from "../src/course-video";

describe("youtubeId", () => {
  it("reads every common YouTube link shape, including unlisted share links", () => {
    for (const url of ["https://youtu.be/dQw4w9WgXcQ?si=abc", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10", "https://m.youtube.com/watch?v=dQw4w9WgXcQ", "https://youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube.com/live/dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"]) {
      expect(youtubeId(url)).toBe("dQw4w9WgXcQ");
    }
  });
  it("rejects other sites and junk", () => {
    expect(youtubeId("https://vimeo.com/123456")).toBeNull();
    expect(youtubeId("https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(youtubeId("https://youtu.be/<script>")).toBeNull();
    expect(youtubeId("not a url")).toBeNull();
  });
});
