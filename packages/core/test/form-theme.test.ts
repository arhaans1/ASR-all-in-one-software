import { describe, expect, it } from "vitest";
import {
  cleanFont,
  cleanShadow,
  decodePageLook,
  formButtonStyle,
  formSettingsSchema,
  formsScript,
  formThemeCss,
  formThemeInputSchema,
  formThemeSchema,
  googleFontFamily,
  googleFontHref,
  hasFormTheme,
  mergeFormTheme,
  resolveFormTheme,
  DEFAULT_FORM_SETTINGS,
} from "../src";

const ID = "6f1d2b8e-5a4c-4d3e-9f2a-1b2c3d4e5f60";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

describe("form theme: what can be stored", () => {
  it("accepts colours, a Google font, corners and a shadow; rejects anything that isn't one", () => {
    const ok = formThemeInputSchema.parse({ preset: "dark", background: "#0F172A", buttonBg: "#f4a300", font: "Poppins", radius: 12, buttonShadow: "0 4px 12px #00000033" });
    expect(ok).toMatchObject({ preset: "dark", background: "#0f172a", font: "Poppins", radius: 12, buttonShadow: "0 4px 12px #00000033" });
    expect(formThemeInputSchema.safeParse({ background: "red;}body{display:none" }).success).toBe(false);
    expect(formThemeInputSchema.safeParse({ background: "url(x)" }).success).toBe(false);
    expect(formThemeInputSchema.safeParse({ font: "Poppins;}</style>" }).success).toBe(false);
    expect(formThemeInputSchema.safeParse({ radius: 99 }).success).toBe(false);
    expect(formThemeInputSchema.safeParse({ buttonShadow: "0 0 0 red, url(x)" }).success).toBe(false);
  });

  it("a bad stored value is dropped instead of breaking the form, and old forms get the default (light, no theme)", () => {
    expect(formThemeSchema.parse({ preset: "neon", background: "javascript:1", text: "#111" })).toEqual({ preset: "light", matchPage: false, text: "#111" });
    const old = formSettingsSchema.parse({ ...DEFAULT_FORM_SETTINGS, theme: undefined });
    expect(old.theme).toEqual({ preset: "light", matchPage: false });
    expect(hasFormTheme(old.theme)).toBe(false);
    expect(hasFormTheme({ preset: "light", matchPage: false, font: "" })).toBe(false);
    expect(hasFormTheme({ preset: "light", matchPage: true })).toBe(true);
    expect(hasFormTheme({ preset: "dark", matchPage: false })).toBe(true);
  });

  it("update_form merges changes and null clears a setting", () => {
    const next = mergeFormTheme({ preset: "light", matchPage: false, buttonBg: "#ff0000", radius: 8 }, { buttonBg: null, text: "#222222", matchPage: true, junk: 1 });
    expect(next).toEqual({ preset: "light", matchPage: true, radius: 8, text: "#222222" });
  });

  it("shadows: only lengths and colours, up to three layers", () => {
    expect(cleanShadow("rgb(138, 86, 0) 3px 4px 0px 0px, rgba(138, 86, 0, 0.55) 5px 12px 20px -8px")).toBe("rgb(138, 86, 0) 3px 4px 0px 0px, rgba(138, 86, 0, 0.55) 5px 12px 20px -8px");
    expect(cleanShadow("none")).toBe("none");
    expect(cleanShadow("inset 0 1px 0 #ffffff40")).toBe("inset 0 1px 0 #ffffff40");
    expect(cleanShadow("0 0 0 red")).toBeNull();
    expect(cleanShadow("0 0 0 #000, 0 0 0 #000, 0 0 0 #000, 0 0 0 #000")).toBeNull();
    expect(cleanShadow("0 0 0 rgb(1,2,3)) ;color:red")).toBeNull();
  });

  it("fonts: family names only; system fonts aren't fetched from Google", () => {
    expect(cleanFont("'DM Sans', Arial, Helvetica, sans-serif")).toBe("DM Sans, Arial, Helvetica, sans-serif");
    expect(cleanFont("Poppins")).toBe("Poppins");
    expect(cleanFont("x</style>")).toBeNull();
    expect(googleFontFamily("DM Sans, Arial, sans-serif")).toBe("DM Sans");
    expect(googleFontFamily("system-ui, sans-serif")).toBeNull();
    expect(googleFontFamily("serif")).toBeNull();
    expect(googleFontHref("Plus Jakarta Sans")).toBe("https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap");
  });
});

describe("form theme: how a form looks", () => {
  it("a light form on any device: dark labels on light inputs (never the app's dark mode)", () => {
    const r = resolveFormTheme({ preset: "light", matchPage: false }, "#4f46e5");
    expect(r).toMatchObject({ dark: false, text: "#0b0b10", inputText: "#0b0b10", buttonBg: "#4f46e5", buttonText: "#ffffff" });
  });

  it("dark preset: light text on dark inputs and a dark pop-up box", () => {
    const r = resolveFormTheme({ preset: "dark", matchPage: false }, "#f4a300");
    expect(r).toMatchObject({ dark: true, background: "#0b0b10", text: "#f4f4f5", inputBg: "#18181b", inputText: "#f4f4f5", buttonBg: "#f4a300", buttonText: "#0b0b10" });
  });

  it("Match page takes the page's background, heading colour, font and main button; the form's own colours still win", () => {
    const look = decodePageLook(b64({ bg: "#0f4c5c", tx: "#ffffff", ff: "'DM Sans', Arial, sans-serif", bb: "#f4a300", bt: "#1b1200", bw: 0, bc: "#000000", sh: "rgb(138, 86, 0) 3px 4px 0px 0px", r: 10 }));
    expect(look).toMatchObject({ background: "#0f4c5c", text: "#ffffff", font: "DM Sans, Arial, sans-serif", buttonBg: "#f4a300", buttonText: "#1b1200", radius: 10, dark: true });
    expect(look.buttonBorder).toBeUndefined();
    const matched = resolveFormTheme({ preset: "light", matchPage: true }, "#4f46e5", look);
    expect(matched).toMatchObject({ dark: true, background: "#0f4c5c", text: "#ffffff", buttonBg: "#f4a300", buttonText: "#1b1200", buttonShadow: "rgb(138, 86, 0) 3px 4px 0px 0px", radius: 10, font: "DM Sans, Arial, sans-serif", inputText: "#f4f4f5" });
    const own = resolveFormTheme({ preset: "light", matchPage: true, buttonBg: "#16a34a", radius: 4 }, "#4f46e5", look);
    expect(own).toMatchObject({ buttonBg: "#16a34a", buttonText: "#0b0b10", radius: 4 });
    // Without Match page the page's look is ignored.
    expect(resolveFormTheme({ preset: "light", matchPage: false }, "#4f46e5", look)).toMatchObject({ background: "#ffffff", buttonBg: "#4f46e5" });
  });

  it("drops a page look that isn't colours, fonts and numbers", () => {
    expect(decodePageLook(b64({ bg: "red", tx: "expression(x)", ff: "a;}b", bb: "#12", sh: "url(x)", r: "9" }))).toEqual({});
    expect(decodePageLook("%%%")).toEqual({});
    expect(decodePageLook("x".repeat(4000))).toEqual({});
  });

  it("the scoped CSS only ever holds checked values, as weak as one class so custom CSS wins", () => {
    const r = resolveFormTheme({ preset: "light", matchPage: false, card: "#fff8ec", inputBorder: "#cdd9dc", font: "Poppins", radius: 10 }, "#4f46e5");
    const css = formThemeCss(ID, r);
    expect(css).toContain(`:where(.asr-form[data-form-id="${ID}"]) .asr-input{background-color:#ffffffe6;border-color:#cdd9dc;color:#0b0b10;border-radius:10px;}`);
    expect(css).toContain('font-family:"Poppins", sans-serif;');
    expect(css).toContain("background:#fff8ec;padding:24px;border-radius:18px;");
    expect(css).not.toMatch(/<|>/);
    expect(formThemeCss("not-an-id", r)).toBe("");
    expect(formButtonStyle({ ...r, buttonBorder: "#000000", buttonShadow: "none" })).toEqual({ backgroundColor: "#4f46e5", color: "#ffffff", border: "2px solid #000000", boxShadow: "none", borderRadius: "10px" });
  });
});

describe("the forms script: reading the page's look", () => {
  // The colour reader from forms.js, run on its own.
  const js = formsScript("https://crm.example.test");
  const src = js.slice(js.indexOf("function hx("), js.indexOf("function cs("));
  const hx = new Function(`${src}; return hx;`)() as (c: string) => string;

  it("turns computed colours into hex, keeps alpha, skips transparent and unknown formats", () => {
    expect(hx("rgb(15, 76, 92)")).toBe("#0f4c5c");
    expect(hx("rgba(138, 86, 0, 0.55)")).toBe("#8a56008c");
    expect(hx("rgba(0, 0, 0, 0)")).toBe("");
    expect(hx("rgb(255 255 255 / 50%)")).toBe("#ffffff80");
    expect(hx("color(srgb 1 0 0)")).toBe("");
  });

  it("sends the look with pop-ups and embeds", () => {
    expect(js).toContain("'&asr_style='+b64(look(at,popup))");
    expect(js).toContain("var fr=frames[frames.length-1];fr.box=box;");
    expect(js).not.toContain("min-height:'+(popup");
  });
});
