import type { ErrorEvent, init } from "@sentry/nextjs";

type DataCollection = NonNullable<NonNullable<Parameters<typeof init>[0]>["dataCollection"]>;

/** Nothing personal goes to Sentry: no user info, cookies, headers, bodies, query strings or SQL values. */
export const privateDataCollection: DataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  databaseQueryData: false,
  stackFrameVariables: false,
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
};

// Paths that carry a secret in the URL itself (invite links, booking manage links, webinar rooms, MCP keys).
const SECRET_PATHS = /\/(invite|book\/manage|w\/room|api\/mcp|learn\/[^/]+\/login)\/[^/?#\s"']+/g;
export const scrubUrl = (s: string) => s.replace(SECRET_PATHS, "/$1/[redacted]");

export function scrubEvent(event: ErrorEvent): ErrorEvent {
  if (event.request?.url) event.request.url = scrubUrl(event.request.url);
  if (event.transaction) event.transaction = scrubUrl(event.transaction);
  for (const b of event.breadcrumbs ?? []) {
    if (typeof b.message === "string") b.message = scrubUrl(b.message);
    if (b.data && typeof b.data.url === "string") b.data.url = scrubUrl(b.data.url);
    if (b.data && typeof b.data.to === "string") b.data.to = scrubUrl(b.data.to);
    if (b.data && typeof b.data.from === "string") b.data.from = scrubUrl(b.data.from);
  }
  return event;
}
