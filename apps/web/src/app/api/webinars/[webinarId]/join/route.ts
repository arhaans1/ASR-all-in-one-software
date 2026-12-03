import { joinWebinar, joinWebinarByEmail, UserFacingError, type JoinResult } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { cookies } from "next/headers";
import { ZodError } from "zod";
import { joinCookieName } from "@/lib/webinar-join";
import { requestTracking } from "@/lib/tracker";

export const dynamic = "force-dynamic";
const hits = new Map<string, number[]>();

/**
 * The tracked join link's one request: `{ t }` (the signed link), `{ cookie: true }`
 * (came back on this device) or `{ email, name, password }` (the email step). Logs attendance when the
 * session is open and answers where to send them. The visitor's tracking (cookies, browser values, IP
 * and browser from the headers) goes on the registration and the contact, like a registration.
 */
export async function POST(request: Request, { params }: { params: Promise<{ webinarId: string }> }) {
  const { webinarId } = await params;
  const text = await request.text();
  if (text.length > 20_000) return Response.json({ error: "Too much data." }, { status: 413 });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  if (typeof body.hp === "string" && body.hp) return Response.json({ error: "Please try again." }, { status: 400 });
  const jar = await cookies();
  const name = joinCookieName(webinarId);
  const remember = (token: string) =>
    jar.set(name, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 60 });
  // Link scanners never get this far: joining is a POST from the page's script.
  const tracking = requestTracking(request, body.tracking);
  const answer = (r: JoinResult) => Response.json({ state: r.state, url: r.url, sessionAt: r.sessionAt });

  try {
    if (typeof body.t === "string" || body.cookie === true) {
      const token = typeof body.t === "string" ? body.t.slice(0, 200) : (jar.get(name)?.value ?? "");
      const r = token ? await withService(getDatabase(), (tx) => joinWebinar(tx, webinarId, token, tracking)) : null;
      if (!r) {
        if (body.cookie === true) jar.delete(name);
        return Response.json({ needEmail: true });
      }
      if (typeof body.t === "string") remember(token);
      return answer(r);
    }

    const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
    const recent = (hits.get(`${webinarId}:${ip}`) ?? []).filter((t) => Date.now() - t < 600_000);
    if (recent.length >= 10) return Response.json({ error: "Too many attempts. Please try again later." }, { status: 429 });
    hits.set(`${webinarId}:${ip}`, [...recent, Date.now()]);
    if (hits.size > 5000) hits.clear();

    const r = await withService(getDatabase(), (tx) =>
      joinWebinarByEmail(tx, webinarId, { email: String(body.email ?? ""), name: String(body.name ?? ""), password: String(body.password ?? "") }, tracking),
    );
    if ("register" in r) return Response.json({ register: r.register });
    remember(r.token);
    return answer(r);
  } catch (error) {
    if (error instanceof ZodError) return Response.json({ error: error.issues[0]?.message ?? "Check your details." }, { status: 422 });
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 409 });
    console.error("webinar join failed", error);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
