import { describe, expect, it } from "vitest";
import { composio, ComposioError, googleDirectFallback, UserFacingError } from "../src";

/** A fetch that answers like Composio does when COMPOSIO_API_KEY is wrong. */
const badKey = (async () => new Response(JSON.stringify({ error: { message: "Invalid API key: ak_**xyz" } }), { status: 401 })) as unknown as typeof fetch;
const busy = (async () => new Response(JSON.stringify({ error: { message: "Upstream timed out" } }), { status: 502 })) as unknown as typeof fetch;
const withGoogleApp = { GOOGLE_OAUTH_CLIENT_ID: "gid", GOOGLE_OAUTH_CLIENT_SECRET: "gsecret" };

async function failure(f: typeof fetch) {
  const before = process.env.COMPOSIO_API_KEY;
  process.env.COMPOSIO_API_KEY = "ak_test";
  try {
    await composio("GET", "/api/v3.1/auth_configs", undefined, f);
  } catch (error) {
    return error;
  } finally {
    if (before === undefined) delete process.env.COMPOSIO_API_KEY;
    else process.env.COMPOSIO_API_KEY = before;
  }
  throw new Error("expected Composio to fail");
}

describe("Connect Google Calendar: falling back to ASR's own Google app", () => {
  it("falls back when Composio rejects the API key and ASR's Google app is set up", async () => {
    const error = await failure(badKey);
    expect(error).toBeInstanceOf(ComposioError);
    expect(googleDirectFallback(error, withGoogleApp)).toBe(true);
  });

  it("doesn't fall back without ASR's own Google app, or for a passing hiccup, or for our own messages", async () => {
    expect(googleDirectFallback(await failure(badKey), {})).toBe(false);
    expect(googleDirectFallback(await failure(busy), withGoogleApp)).toBe(false);
    expect(googleDirectFallback(new UserFacingError("Couldn't start connecting. Please try again."), withGoogleApp)).toBe(false);
  });

  it("falls back when the Google Calendar auth config is missing at Composio", () => {
    expect(googleDirectFallback(new ComposioError("Composio: auth_config not found", 400, "config"), withGoogleApp)).toBe(true);
  });
});
