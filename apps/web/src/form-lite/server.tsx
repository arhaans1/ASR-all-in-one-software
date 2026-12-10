import { renderToString } from "react-dom/server";
import { LiteForm, type LiteFormData } from "./app";

/** The light form as HTML (built into generated/server.mjs with Preact; the /cdn/form route serves it). */
export function renderLiteForm(data: LiteFormData): string {
  return renderToString(<LiteForm data={data} />);
}
