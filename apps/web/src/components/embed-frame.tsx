"use client";

import { useEffect, type ComponentProps, type RefObject } from "react";

/** HTML with something that needs a real origin to run: another site's frame or player. Everything else stays in srcdoc. */
export const needsRealOrigin = (html: string) => /<iframe|youtu|vimeo|wistia/i.test(html);

type Props = Omit<ComponentProps<"iframe">, "srcDoc" | "src" | "sandbox" | "ref"> & { html: string; sandbox: string; frameRef: RefObject<HTMLIFrameElement | null> };

/**
 * Someone's own HTML in a sandboxed frame. Normally `srcdoc` with an opaque origin. HTML with a video player runs on the
 * isolated pages host instead (lib/isolated-frame.ts) when there is one: a sandbox without a real origin reaches the
 * player inside and leaves it blank. In the light pages' script, which has a size budget: keep it small.
 */
export function EmbedFrame({ html, sandbox, frameRef, ...rest }: Props) {
  const isolated = !!process.env.NEXT_PUBLIC_PAGES_ORIGIN && needsRealOrigin(html);

  useEffect(() => {
    const frame = frameRef.current!;
    if (isolated)
      import("@/lib/isolated-frame").then(
        (m) => m.isolateFrame(frame, html),
        () => (frame.srcdoc = html),
      );
  }, [isolated, html, frameRef]);

  return <iframe key={+isolated} ref={frameRef} {...rest} srcDoc={isolated ? undefined : html} sandbox={sandbox} />;
}
