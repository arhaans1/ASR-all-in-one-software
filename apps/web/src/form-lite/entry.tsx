import { hydrateRoot } from "react-dom/client";
import { LiteForm, type LiteFormData } from "./app";
import { loadPhoneMetadata } from "./phone-shim";

// The browser half of the light form: takes over the server's HTML (same Preact markup, so nothing is redrawn).
const el = document.getElementById("asr-form");
const raw = document.getElementById("asr-form-data")?.textContent;
if (el && raw) {
  const data = JSON.parse(raw) as LiteFormData;
  hydrateRoot(el, <LiteForm data={data} />);
  // Phone numbers are checked against libphonenumber's metadata, fetched once the form shows (it's cached for good).
  if (data.form.fields.some((f) => f.kind === "phone")) loadPhoneMetadata();
}
