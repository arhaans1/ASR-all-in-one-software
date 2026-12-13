import { describe, expect, it } from "vitest";
import { parsePeopleList } from "../src/learning";

// "Add people" in Members & access (docs/COURSES.md "Courses & Community area"): pasted lines or a CSV file.
describe("parsePeopleList", () => {
  it("reads an email with an optional name before or after it", () => {
    expect(parsePeopleList("Asha Rao, ASHA@example.com\nravi@example.com;Ravi Kumar\n\tmeena@example.com").people).toEqual([
      { email: "asha@example.com", name: "Asha Rao" },
      { email: "ravi@example.com", name: "Ravi Kumar" },
      { email: "meena@example.com", name: "" },
    ]);
  });

  it("skips a header row and counts lines without an email", () => {
    const r = parsePeopleList('"Name","Email"\r\n"Asha Rao","asha@example.com"\r\nhello world\r\n');
    expect(r.people).toEqual([{ email: "asha@example.com", name: "Asha Rao" }]);
    expect(r.skipped).toBe(1);
  });

  it("counts a duplicate once, keeping a name if one line has it", () => {
    expect(parsePeopleList("asha@example.com\nAsha Rao,asha@example.com\nASHA@example.com").people).toEqual([{ email: "asha@example.com", name: "Asha Rao" }]);
  });

  it("joins first and last name columns", () => {
    expect(parsePeopleList("first,last,email\nAsha,Rao,asha@example.com").people).toEqual([{ email: "asha@example.com", name: "Asha Rao" }]);
  });
});
