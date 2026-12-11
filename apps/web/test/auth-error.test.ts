import { describe, expect, it } from "vitest";
import { authErrorKind } from "../src/lib/auth-error";

describe("authErrorKind", () => {
  it("reads Supabase's expired OAuth state as expired", () => {
    expect(authErrorKind(new URLSearchParams("error=invalid_request&error_code=bad_oauth_state&error_description=OAuth+state+has+expired"))).toBe("expired");
    expect(authErrorKind(new URLSearchParams("error_description=OAuth state has expired"))).toBe("expired");
  });
  it("reads other Supabase sign-in failures as a Google failure", () => {
    expect(authErrorKind(new URLSearchParams("error=access_denied&error_description=User+cancelled"))).toBe("google");
  });
  it("ignores pages without Supabase's error fields", () => {
    expect(authErrorKind(new URLSearchParams(""))).toBeNull();
    expect(authErrorKind(new URLSearchParams("error=link"))).toBeNull();
    expect(authErrorKind(new URLSearchParams("next=/s/abc"))).toBeNull();
  });
});
