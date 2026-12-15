import { buildUsesPageTree, runBuildTurn, UserFacingError, type BuildTurnEvent } from "@asr/core";
import { getDatabase, withUser } from "@asr/db";
import { z } from "zod";
import { buildTools, startingGroups } from "@/lib/ai-builder/tools";
import { pageBuilderOn } from "@/lib/page-builder-flag";
import { originOf } from "@/lib/oauth-http";
import { requireModule, requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const body = z.object({
  text: z.string().max(20_000).optional(),
  images: z.array(z.url()).max(4).optional(),
  selection: z
    .object({
      pageId: z.uuid(),
      pageTitle: z.string().max(200).optional(),
      label: z.string().max(200).optional(),
      path: z.string().max(1000).optional(),
      html: z.string().max(8000).optional(),
      nodeId: z.string().max(100).optional(),
    })
    .nullable()
    .optional(),
  continue: z.boolean().optional(),
  /** Sent from the page builder's own AI panel: the page is a tree page, so the tree tools apply whatever the flag. */
  editor: z.literal("builder").optional(),
});

/**
 * One message of a Build with AI chat (docs/AI-BUILDER.md), streamed back as server-sent events: the assistant's text
 * as it's written, each tool call as it starts and ends (with the page or record it changed, so the preview follows),
 * the new version, and done. Everything runs as the signed-in person (row-level security, "log in as" included) with
 * the account's own AI key. A turn that runs out of time ends with stop "time"; the browser then sends continue.
 */
export async function POST(request: Request, { params }: { params: Promise<{ subAccountId: string; sessionId: string }> }) {
  const { subAccountId, sessionId } = await params;
  if (!UUID.test(subAccountId) || !UUID.test(sessionId)) return Response.json({ error: "Not found." }, { status: 404 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const access = await requireModule(subAccountId, "funnels");
  const claims = await requireUser();
  const scope = { agencyId: access.agency.id, subAccountId, userId: claims.sub };
  const db = getDatabase();
  const as = <T,>(fn: Parameters<typeof withUser<T>>[2]) => withUser(db, claims, fn);
  const origin = originOf(request);
  const deadline = Date.now() + 240_000;
  const { editor, ...input } = parsed.data;
  // The page tree tools: from the page builder's own panel, on accounts with the page builder, and in builds about pages
  // that already are trees.
  const pageTree = editor === "builder" || pageBuilderOn(subAccountId) || (await as((tx) => buildUsesPageTree(tx, subAccountId, sessionId)));

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (event: BuildTurnEvent | { type: "error"; message: string }) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          open = false;
        }
      };
      // Keeps proxies from closing a quiet stream while a long page is being written.
      const ping = setInterval(() => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          open = false;
        }
      }, 15_000);
      try {
        await runBuildTurn({
          as,
          scope,
          sessionId,
          input,
          pageTree,
          makeTools: ({ mode, canPublish, hints }) => buildTools({ claims, origin, subAccountId, mode, pageTree, canPublish, groups: startingGroups(hints) }),
          emit: send,
          deadline,
          signal: request.signal,
        });
      } catch (error) {
        send({ type: "error", message: error instanceof UserFacingError ? error.message : "Something went wrong. Try again." });
        if (!(error instanceof UserFacingError)) console.error("ai build route", error);
      } finally {
        clearInterval(ping);
        open = false;
        try {
          controller.close();
        } catch {}
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } });
}
