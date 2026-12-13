// How a group gives a course, as the team picks it (docs/COURSES.md "Who gets a course"). Safe for the browser.
// `included` with a delay is stored as mode 'included' plus after_days (days after joining the group) or opens_on (a date).

export const GROUP_COURSE_RULES = ["included", "after_days", "on_date", "level", "paid"] as const;
export type GroupCourseRule = (typeof GROUP_COURSE_RULES)[number];
export const GROUP_COURSE_RULE_LABEL: Record<GroupCourseRule, string> = {
  included: "Everyone in the group, straight away",
  after_days: "Everyone in the group, days after joining",
  on_date: "Everyone in the group, on a date",
  level: "Unlocks at a level",
  paid: "Buy now (shows the price)",
};
