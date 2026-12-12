import { describe, expect, it } from "vitest";
import { assertTeamSide, seesClientSide } from "../src/client-workspace";

// docs/ONBOARDING-REVAMP.md §2: the Project overview's lock holds for everyone on the client's side, owners included.
const who = (o: Partial<Parameters<typeof seesClientSide>[0] & { modules: string[] }>) => ({ level: "user", modules: ["onboarding"], agencyMember: false, subAccount: { kind: "client" }, ...o });

describe("seesClientSide", () => {
  it("is the client's own people in a client account, whatever their role", () => {
    expect(seesClientSide(who({}))).toBe(true);
    // The client's Account owner / admin hold every module, Projects too, and still see the client side.
    expect(seesClientSide(who({ level: "admin", modules: ["onboarding", "projects", "contacts"] }))).toBe(true);
  });

  it("holds for a client-account member given Projects too: only the agency's team and platform staff are team", () => {
    expect(seesClientSide(who({ level: "user", modules: ["onboarding", "projects"] }))).toBe(true);
    expect(seesClientSide(who({ agencyMember: true, level: "agency_owner", modules: ["projects"] }))).toBe(false);
    expect(seesClientSide(who({ agencyMember: true, level: "user", modules: ["onboarding"] }))).toBe(false);
    expect(seesClientSide(who({ level: "platform_admin", modules: ["projects"] }))).toBe(false);
  });

  it("never applies in the agency's own (internal) account", () => {
    expect(seesClientSide(who({ level: "admin", subAccount: { kind: "internal" } }))).toBe(false);
  });

  it("assertTeamSide refuses the client side with a clear message, and lets the team through", () => {
    expect(() => assertTeamSide(who({ level: "admin", modules: ["projects"] }))).toThrow("Only your agency's team can change the project.");
    expect(() => assertTeamSide(who({ agencyMember: true, level: "agency_staff" }))).not.toThrow();
  });
});
