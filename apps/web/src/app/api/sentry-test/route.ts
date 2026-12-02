// TEMPORARY (removed before merge): proves server errors reach Sentry from a preview deployment.
export const dynamic = "force-dynamic";

export function GET() {
  if (process.env.VERCEL_ENV === "production") return new Response("Not found", { status: 404 });
  throw new Error(`Sentry test error ${new Date().toISOString()}`);
}
