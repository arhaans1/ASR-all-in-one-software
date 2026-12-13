import { describe, expect, it } from "vitest";
import { portalWords, singularWord } from "../src/portal-words";

describe("portal words", () => {
  it("falls back to Members and team", () => {
    expect(portalWords()).toEqual({ Members: "Members", members: "members", Member: "Member", member: "member", team: "team", TeamBadge: "Team", teamPlural: false });
    expect(portalWords({ memberAlias: "  ", teamAlias: null })).toMatchObject({ Members: "Members", TeamBadge: "Team" });
  });

  it("uses the aliases, singular for one person and lower case in sentences", () => {
    expect(portalWords({ memberAlias: "Students", teamAlias: "Coaches" })).toEqual({ Members: "Students", members: "students", Member: "Student", member: "student", team: "coaches", TeamBadge: "Coach", teamPlural: true });
    expect(portalWords({ memberAlias: "Team Members", teamAlias: "Staff" })).toMatchObject({ members: "team members", member: "team member", team: "staff", TeamBadge: "Staff", teamPlural: false });
    expect(portalWords({ memberAlias: "VIPs" })).toMatchObject({ members: "VIPs", member: "VIP" });
  });

  it("makes plurals singular by their ending", () => {
    expect(["Ladies", "Classes", "Boxes", "Mentors", "Boys", "Alumni", "Status"].map(singularWord)).toEqual(["Lady", "Class", "Box", "Mentor", "Boy", "Alumni", "Status"]);
  });
});
