/**
 * The member portal's own addresses on its domain (docs/COURSES.md "Portal domain"), as in
 * apps/web/src/app/learn/[subAccountId]. A saved redirect on a portal domain works everywhere else, as a published page
 * wins over a redirect on a website's domain. Kept in step with the routes by apps/web/test/portal-paths.test.ts.
 */
const ID = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const PORTAL_PATHS = [
  "login",
  "account|app\\.webmanifest|assignment-file|google|journey|leaderboard|learning|lesson-file|members|notifications|portal-sw\\.js|recordings|rewards|saved|search",
  "(?:access|invite)/[^/]+",
  "apps(?:/[A-Za-z0-9-]{2,60})?",
  `(?:buy|c|members)/${ID}`,
  `calendar(?:/${ID}(?:/(?:ics|join|replay))?)?`,
  `(?:challenges|chats)(?:/${ID})?`,
  `community/${ID}(?:/p/${ID})?`,
  `groups(?:/${ID}(?:/c/${ID})?)?`,
  `messages(?:/(?:new|${ID}|(?:file|photo)/${ID}))?`,
];
const PORTAL_PATH = new RegExp(`^/(?:${PORTAL_PATHS.join("|")})?$`);

/** Whether `path` on a portal's domain is one of the portal's own pages or files ("/old/address" isn't). */
export const isPortalPath = (path: string) => PORTAL_PATH.test(path.replace(/\/+$/, "") || "/");
