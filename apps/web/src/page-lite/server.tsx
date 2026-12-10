import { renderToString } from "react-dom/server";
// @ts-expect-error -- the build swaps react-dom for ./react-dom-shim, which has collectHints
import { collectHints } from "react-dom";
import { LitePage, type LitePageData } from "./app";
import { collectDynamic, preloadDynamic } from "./dynamic-shim";

let ready: Promise<void> | null = null;

/** The light section page as HTML, the lazy parts it shows and the origins it connects to (built into generated/page-server.mjs). */
export async function renderLitePage(data: LitePageData): Promise<{ html: string; dynamic: string[]; hints: string[] }> {
  await (ready ??= preloadDynamic());
  const { result, hints } = (collectHints as <T>(r: () => T) => { result: T; hints: string[] })(() => collectDynamic(() => renderToString(<LitePage data={data} />)));
  return { html: result.result, dynamic: result.ids, hints };
}
