import { describe, expect, it } from "vitest";
import { newField, type FormField } from "../src/form-schema";
import { pageParams, prefillFromParams, prefillLink, prefillParam } from "../src/form-prefill";

const f = (kind: FormField["kind"], id: string, extra: Partial<FormField> = {}): FormField => ({ ...newField(kind, id), ...extra });
const FIELDS: FormField[] = [
  f("first_name", "fn"),
  f("last_name", "ln"),
  f("email", "em"),
  f("phone", "ph"),
  f("company", "co"),
  f("custom", "cf", { customFieldKey: "budget" }),
  f("custom", "cs", { customFieldKey: "plan" }),
  f("select", "q1", { options: ["Starter", "Growth"], customFieldKey: "which_plan" }),
  f("checkboxes", "q2", { options: ["Email", "WhatsApp", "Calls"] }),
  f("date", "q3"),
  f("number", "q4"),
  f("rating", "q5"),
  f("textarea", "q6"),
  f("consent", "ok"),
  f("signature", "sg"),
  f("hidden", "hd", { param: "utm_source" }),
];
const DEFS = [
  { key: "budget", type: "text", options: [] },
  { key: "plan", type: "radio", options: ["Monthly", "Yearly"] },
];
const fill = (q: string) => prefillFromParams(FIELDS, new URLSearchParams(q), DEFS);

describe("form prefill from the link", () => {
  it("fills the contact's fields, custom fields and questions by their parameters", () => {
    expect(fill("first_name=Asha&last_name=Rao&email=asha@example.com&phone=9876543210&company_name=Kiln%20%26%20Co&budget=50000&plan=yearly&which_plan=growth")).toEqual({
      fn: "Asha",
      ln: "Rao",
      em: "asha@example.com",
      ph: "9876543210",
      co: "Kiln & Co",
      cf: "50000",
      cs: "Yearly",
      q1: "Growth",
    });
  });

  it("takes only values that fit the field", () => {
    expect(fill("email=not-an-email&which_plan=Enterprise&q3=15/12/2026&q4=lots&q5=9&plan=weekly")).toEqual({});
    expect(fill("q2=whatsapp,calls,fax&q3=2026-12-15&q4=1,200&q5=4&q6=Hello")).toEqual({ q2: ["WhatsApp", "Calls"], q3: "2026-12-15", q4: "1200", q5: "4", q6: "Hello" });
    expect(fill("q2=Email&q2=Calls")).toEqual({ q2: ["Email", "Calls"] });
  });

  it("puts back a + that an unencoded merge tag turned into a space", () => {
    expect(fill("email=asha+news@example.com&phone=+919876543210")).toEqual({ em: "asha+news@example.com", ph: "+919876543210" });
    expect(fill("phone=%2B91%2098765%2043210")).toEqual({ ph: "+919876543210" });
  });

  it("never fills consent, signatures or hidden fields, and accepts other names for contact fields", () => {
    expect(fill("ok=1&sg=x&utm_source=fb&mobile=9876543210&firstname=Asha")).toEqual({ fn: "Asha", ph: "9876543210" });
    expect(prefillParam(FIELDS.find((x) => x.id === "ok")!)).toBeNull();
  });

  it("joins first and last name for a full-name field", () => {
    const full = [f("full_name", "nm")];
    expect(prefillFromParams(full, new URLSearchParams("first_name=Asha&last_name=Rao"))).toEqual({ nm: "Asha Rao" });
    expect(prefillFromParams(full, new URLSearchParams("name=Asha%20R&first_name=X"))).toEqual({ nm: "Asha R" });
  });

  it("builds a link with each contact's own details as merge tags", () => {
    expect(prefillLink("https://crm.example.com/f/abc", FIELDS, DEFS)).toBe(
      "https://crm.example.com/f/abc?first_name={{contact.first_name}}&last_name={{contact.last_name}}&email={{contact.email}}&phone={{contact.phone}}&company_name={{contact.company_name}}&budget={{contact.budget}}&plan={{contact.plan}}&which_plan={{contact.which_plan}}",
    );
    expect(prefillLink("https://x.test/f/1", [f("textarea", "q")])).toBeNull();
  });

  it("reads the page around a pop-up or embed from #asr_trk", () => {
    const trk = Buffer.from(JSON.stringify({ event_source_url: "https://site.test/offer?email=a@b.co&utm_source=ig" })).toString("base64url");
    const p = pageParams({ search: "?embed=1&asr_parent=1&utm_source=own", hash: `#asr_trk=${trk}` });
    expect(p.get("email")).toBe("a@b.co");
    expect(p.get("utm_source")).toBe("ig");
    expect(p.get("embed")).toBe("1");
    expect(pageParams({ search: "?email=x@y.z", hash: "#asr_trk=!!" }).get("email")).toBe("x@y.z");
  });
});
