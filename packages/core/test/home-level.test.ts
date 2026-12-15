import { describe, expect, it } from "vitest";
import { homeLevel, homeLink, landingPath, soleAgency, type Workspaces } from "../src/tenancy";

const agency = (id: string, role: "owner" | "staff" | "support" = "owner") => ({ id, name: id, slug: id, role });
const sub = (id: string) => ({ id, name: id, agencyId: "ag", agencyName: "Agency" });
const ws = (agencies: Workspaces["agencies"], subAccounts: Workspaces["subAccounts"]): Workspaces => ({ agencies, subAccounts });

describe("where people land (three levels)", () => {
  it("a client-account-only person with one account goes straight into it, with no chooser link", () => {
    const w = ws([], [sub("s1")]);
    expect(homeLevel(w, false)).toBe("account");
    expect(landingPath(w, false)).toBe("/s/s1/dashboard");
    expect(homeLink(w, false)).toBeNull();
  });

  it("a client-account-only person with several accounts gets their own list, worded without agencies", () => {
    const w = ws([], [sub("s1"), sub("s2")]);
    expect(landingPath(w, false)).toBeNull();
    expect(homeLink(w, false)).toEqual({ href: "/workspaces", label: "All accounts" });
  });

  it("agency people land on their agency's dashboard (several agencies: the chooser)", () => {
    expect(landingPath(ws([agency("a1", "staff")], [sub("s1"), sub("s2")]), false)).toBe("/agency/a1");
    expect(homeLevel(ws([agency("a1")], []), false)).toBe("agency");
    expect(landingPath(ws([agency("a1"), agency("a2")], []), false)).toBeNull();
    expect(homeLink(ws([agency("a1")], []), false)).toEqual({ href: "/workspaces", label: "All workspaces" });
  });

  it("someone in exactly one agency (not platform staff) has a sole agency: no chooser for them", () => {
    expect(soleAgency(ws([agency("a1")], [sub("s1"), sub("s2")]), false)).toEqual({ id: "a1", name: "a1" });
    expect(soleAgency(ws([agency("a1", "staff")], []), false)).toEqual({ id: "a1", name: "a1" });
    expect(soleAgency(ws([agency("a1"), agency("a2")], []), false)).toBeNull();
    expect(soleAgency(ws([agency("a1")], []), true)).toBeNull();
    expect(soleAgency(ws([], [sub("s1"), sub("s2")]), false)).toBeNull();
    expect(soleAgency(ws([], []), false)).toBeNull();
  });

  it("the super admin lands on the super admin area, whatever else they belong to", () => {
    const w = ws([agency("a1"), agency("a2", "support")], [sub("s1")]);
    expect(homeLevel(w, true)).toBe("platform");
    expect(landingPath(w, true)).toBe("/admin");
    expect(homeLink(ws([], []), true)).toEqual({ href: "/workspaces", label: "All workspaces" });
  });

  it("nobody yet: no landing and no chooser link", () => {
    expect(homeLevel(ws([], []), false)).toBe("none");
    expect(landingPath(ws([], []), false)).toBeNull();
    expect(homeLink(ws([], []), false)).toBeNull();
  });
});
