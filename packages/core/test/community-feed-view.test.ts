import { describe, expect, it } from "vitest";
import { feedView } from "../src/community";

// The feed's sort and page from the address (docs/COMMUNITY.md "Sorting and older posts").
describe("feedView", () => {
  it("reads known sorts and page numbers", () => {
    expect(feedView("top", "3")).toEqual({ sort: "top", page: 3 });
    expect(feedView("active", undefined)).toEqual({ sort: "active", page: 1 });
  });
  it("falls back to the newest first, page 1, and caps the page", () => {
    expect(feedView("hot", "0")).toEqual({ sort: "new", page: 1 });
    expect(feedView(["top"], "-2")).toEqual({ sort: "new", page: 1 });
    expect(feedView(undefined, "1e3")).toEqual({ sort: "new", page: 1 });
    expect(feedView("new", "999")).toEqual({ sort: "new", page: 300 });
  });
});
