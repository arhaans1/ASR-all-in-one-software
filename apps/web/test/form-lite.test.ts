import { DEFAULT_FIELDS, DEFAULT_FORM_SETTINGS, type PublicForm } from "@asr/core";
import * as real from "libphonenumber-js/min";
import meta from "libphonenumber-js/metadata.min.json";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@asr/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@asr/db")>()), getDatabase: () => null, withService: async () => null }));

(globalThis as { __ASR_PHONE_META__?: string }).__ASR_PHONE_META__ = "/_asr/phone-meta.test.json";

const shim = await import("@/form-lite/phone-shim");
const { FORM_LITE_CSS, FORM_LITE_SCRIPT, FORM_LITE_SIZES } = await import("@/form-lite/generated");
const { liteFormDocument } = await import("@/app/cdn/form/[formId]/[mode]/[style]/route");

const NUMBERS: [string, real.CountryCode][] = [
  ["98765 43210", "IN"],
  ["098765 43210", "IN"],
  ["+91 98765 43210", "IN"],
  ["919876543210", "IN"],
  ["12345", "IN"],
  ["+44 7911 123456", "IN"],
  ["07911 123456", "GB"],
  ["(201) 555-0123", "US"],
  ["+971 50 123 4567", "AE"],
  ["+1 999 555 0000", "US"],
  ["", "IN"],
];

describe("light form (docs/FUNNELS.md \"Speed\")", () => {
  it("stays within the size budget", () => {
    expect(FORM_LITE_SCRIPT).toMatch(/^\/_asr\/form-lite\.[0-9a-f]{12}\.js$/);
    expect(FORM_LITE_SIZES.jsGzip).toBeLessThan(50 * 1024);
    expect(FORM_LITE_SIZES.cssGzip).toBeLessThan(10 * 1024);
    // Tailwind built from the form's own classes only.
    expect(FORM_LITE_CSS).toContain(".rounded-xl{");
    expect(FORM_LITE_CSS).not.toContain(".grid-cols-12{");
  });

  it("knows every country and dial code before the phone metadata arrives", () => {
    expect(new Set(shim.getCountries())).toEqual(new Set(real.getCountries()));
    for (const c of real.getCountries()) expect(shim.getCountryCallingCode(c)).toBe(real.getCountryCallingCode(c));
    // A rough check meanwhile: dial code split off, length checked.
    expect(shim.parsePhoneNumberFromString("9876543210", "IN")).toMatchObject({ countryCallingCode: "91", nationalNumber: "9876543210", number: "+919876543210" });
    expect(shim.parsePhoneNumberFromString("+44 7911 123456")).toMatchObject({ countryCallingCode: "44", nationalNumber: "7911123456" });
    expect(shim.parsePhoneNumberFromString("12", "IN")).toBeUndefined();
  });

  it("reads numbers exactly like libphonenumber once the metadata is loaded", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(meta)));
    vi.stubGlobal("fetch", fetch);
    await shim.loadPhoneMetadata();
    expect(fetch).toHaveBeenCalledWith("/_asr/phone-meta.test.json");
    const view = (p: ReturnType<typeof real.parsePhoneNumberFromString>) => (p ? { country: p.country, cc: p.countryCallingCode, national: p.nationalNumber, number: p.number, valid: p.isValid() } : null);
    for (const [text, country] of NUMBERS) {
      const options = text.startsWith("+") ? undefined : country;
      expect(view(shim.parsePhoneNumberFromString(text, options) as ReturnType<typeof real.parsePhoneNumberFromString>), text).toEqual(view(real.parsePhoneNumberFromString(text, options)));
    }
  });

  it("serves the form as HTML with its stylesheet inline and one small script", () => {
    const form: PublicForm = {
      id: "6c0a3f7e-2b8d-4f7e-9a51-6e1f2a3b4c5d",
      name: "Book </script><b>a call</b>",
      status: "active",
      fields: DEFAULT_FIELDS,
      settings: { ...DEFAULT_FORM_SETTINGS, theme: { preset: "dark", matchPage: false } },
      updatedAt: new Date(),
      subAccountId: "00000000-0000-4000-8000-000000000001",
      businessName: "Acme",
      branding: { primaryColor: "#123456" },
      customDefs: [],
    } as PublicForm;
    const html = liteFormDocument(form, true, null, "IN");
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain(`<script src="${FORM_LITE_SCRIPT}" defer></script>`);
    expect(html).toContain(`<style>${FORM_LITE_CSS}</style>`);
    expect(html).not.toContain("/_next/");
    // The form itself is in the HTML (the script takes it over), with every field.
    const body = html.slice(html.indexOf('id="asr-form"'), html.indexOf('id="asr-form-data"'));
    expect(body).toContain("<input");
    for (const f of DEFAULT_FIELDS) expect(body).toContain(f.label);
    expect(body).toContain("+91");
    // Nothing from the form can close the data script early.
    const data = html.slice(html.indexOf('id="asr-form-data"'));
    expect(data.indexOf("</script>")).toBe(data.length - "</script></body></html>".length);
    expect(html).toContain("Book &lt;/script&gt;&lt;b&gt;a call&lt;/b&gt; · Acme");
    const json = JSON.parse(data.slice(data.indexOf(">") + 1, data.indexOf("</script>")));
    expect(json.embed).toMatchObject({ formId: form.id, popupHeader: {} });
    expect(json.theme.dark).toBe(true);
    expect(json.defaultCountry).toBe("IN");
  });

  it("adds no Google Fonts link of its own: the theme fonts come with the document (self-hosted by the route)", () => {
    const form = {
      id: "6c0a3f7e-2b8d-4f7e-9a51-6e1f2a3b4c5e",
      name: "Guide",
      status: "active",
      fields: DEFAULT_FIELDS,
      settings: { ...DEFAULT_FORM_SETTINGS, theme: { font: "Poppins", headingFont: "Fraunces" } },
      updatedAt: new Date(),
      subAccountId: "00000000-0000-4000-8000-000000000001",
      businessName: "Acme",
      branding: { primaryColor: "#123456" },
      customDefs: [],
    } as unknown as PublicForm;
    const html = liteFormDocument(form, true, null, "IN");
    const head = html.slice(0, html.indexOf("</head>"));
    const body = html.slice(html.indexOf("<body"));
    // In the head for the route to replace with this site's copies; never in the form itself (the script keeps it out too).
    expect(head).toContain("family=Poppins");
    expect(head).toContain("family=Fraunces");
    // (forms.js gets the stylesheet's address in the data, to draw the pop-up header: webfont() in forms-script.ts.)
    expect(body).not.toMatch(/<link[^>]*fonts\.googleapis\.com/);
    expect(body).toContain("data-asr-form-theme");
  });
});

afterAll(() => vi.unstubAllGlobals());
