/**
 * Supabase sends sign-in failures back as query params (`error`, `error_code`, `error_description`), for example
 * "OAuth state has expired" when the Google step took too long. This turns them into the login page's own error key,
 * so people see a clear line instead of a silent return to /login.
 */
export function authErrorKind(params: URLSearchParams): "expired" | "google" | null {
  const code = params.get("error_code") ?? "";
  const desc = (params.get("error_description") ?? "").toLowerCase();
  // Only Supabase's own error fields count (a bare ?error= on some other page isn't a sign-in failure).
  if (!code && !desc) return null;
  if (/expired|bad_oauth_state|flow_state/.test(`${code} ${desc}`)) return "expired";
  return "google";
}
