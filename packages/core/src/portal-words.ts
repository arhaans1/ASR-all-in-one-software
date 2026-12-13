/**
 * What the portal calls members and the team (Branding → "What you call members" / "What you call your team";
 * docs/COURSES.md "Portal branding"). Client-safe: no database. Aliases are entered as plurals ("Students",
 * "Coaches"); the singular is worked out from the last word's ending.
 */
export type PortalWords = {
  /** Plural, as a heading or tab: "Members", "Students". */
  Members: string;
  /** Plural inside a sentence: "members", "students". */
  members: string;
  /** Singular, as a label: "Member", "Student". */
  Member: string;
  /** Singular inside a sentence: "member", "student". */
  member: string;
  /** Plural inside a sentence, for the team: "team", "coaches". Reads after "the": "the team", "the coaches". */
  team: string;
  /** Singular, for the badge on a team member's post or comment: "Team", "Coach". */
  TeamBadge: string;
  /** Whether `team` takes a plural verb: "the team looks", "the coaches look". */
  teamPlural: boolean;
};

/** "Coaches" → "Coach", "Ladies" → "Lady", "Members" → "Member"; words that aren't plural stay as they are. */
export function singularWord(word: string): string {
  const w = word.trim();
  if (/[^aeiou]ies$/i.test(w)) return w.slice(0, -3) + (w.endsWith("IES") ? "Y" : "y");
  if (/(ch|sh|ss|x|z)es$/i.test(w)) return w.slice(0, -2);
  if (/[^su]s$/i.test(w)) return w.slice(0, -1);
  return w;
}

/** Lower-case words written as "Students" or "Team Members" for use in a sentence; leave "VIPs" or "iOS Devs" alone. */
function inSentence(phrase: string): string {
  return phrase
    .split(/(\s+)/)
    .map((w) => (/^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : w))
    .join("");
}

export function portalWords(branding?: { memberAlias?: string | null; teamAlias?: string | null } | null): PortalWords {
  const members = branding?.memberAlias?.trim() || "Members";
  const team = branding?.teamAlias?.trim();
  return {
    Members: members,
    members: inSentence(members),
    Member: singularWord(members),
    member: inSentence(singularWord(members)),
    team: team ? inSentence(team) : "team",
    TeamBadge: team ? singularWord(team) : "Team",
    teamPlural: Boolean(team) && singularWord(team) !== team,
  };
}
