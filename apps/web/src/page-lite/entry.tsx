import { hydrateRoot } from "react-dom/client";
import { LitePage, type LitePageData } from "./app";
import { preloadDynamic } from "./dynamic-shim";

// The browser half of a light section page: loads the lazy parts the server showed, then takes over its HTML.
const el = document.getElementById("asr-page");
const raw = document.getElementById("asr-page-data")?.textContent;
if (el && raw) {
  const { data, dynamic } = JSON.parse(raw) as { data: LitePageData; dynamic: string[] };
  void preloadDynamic(dynamic).then(() => hydrateRoot(el, <LitePage data={data} />));
  // Phone numbers (forms, booking) are checked against libphonenumber's metadata, fetched once (cached for good).
  if (JSON.stringify(data.forms ?? {}).includes('"phone"') || data.content.sections.some((s) => s.type === "booking")) void import("../form-lite/phone-shim").then((m) => m.loadPhoneMetadata());
}
