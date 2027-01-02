"use client";

import { formSteps, missingInStep, safeFormCss, visibleFields, type FormValues } from "@asr/core/form-steps";
import type { FormField, FormLayout } from "@asr/core/form-schema";
import { pageParams, prefillFromParams } from "@asr/core/form-prefill";
import { fetchKnownContact, keepLeadPass, knownContactParams, knownContactToken } from "@asr/core/known-contact";
import type { PopupHeader } from "@asr/core/popup-header";
import { googleFontFamily, googleFontHref } from "@asr/core/fonts";
import { FormFontLinks } from "./font-links";
import type { FormTheme } from "@asr/core/form-theme";
import { formButtonStyle, formThemeCss, hasFormTheme, resolveFormTheme, type PageLook, type ResolvedFormTheme } from "@asr/core/form-theme-look";
import { CheckCircle2, Loader2, Star } from "lucide-react";
import { checkEmailTypo, checkLeadPhone, parseEmail, suggestEmail } from "@asr/core/lead-check";
import { getCountryCallingCode, isCountryCode, normalizePhone, type CountryCode } from "@asr/core/phone";
import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { browserTracking, firePixelEvent, identifyVisitor, parentReferrer, sendFormEvent, syncParentTracking } from "@/lib/tracker-client";
import { cn } from "../ui/cn";
import { CountryPicker, useVisitorCountry } from "./phone-input";
import { SignaturePad } from "./signature-pad";
import { FileField } from "./file-field";
import { formFileAccept, formFileMaxCount, formFileMaxMb, formFileTypesText } from "@asr/core/form-file";

export type PublicFormData = {
  id: string;
  fields: FormField[];
  /** validateLeads: emails and phones are checked as people leave the field, and again on the server. */
  settings: { submitLabel: string; successMessage: string; primaryColor: string | null; validateLeads?: boolean; saveFirstStep?: boolean; metaEvent?: string; layout?: FormLayout; customCss?: string; theme?: Partial<FormTheme>; popup?: PopupHeader; phoneCountry?: string | null;
    /** "AI answer check": the visitor waits a few seconds, and may be asked to fix some answers (docs/FORMS.md). */
    aiCheck?: boolean };
  customDefs: { key: string; label: string; type: string; options: string[]; placeholder: string | null }[];
  status: string;
};

const inputCls =
  "asr-input w-full rounded-xl border border-current/15 bg-white/90 px-3.5 py-2.5 text-[15px] text-[#0b0b10] shadow-xs outline-none placeholder:text-black/35 focus:border-[var(--fp)] focus:ring-2 focus:ring-[var(--fp)]/25";

/**
 * Runs a field check after the tap that moved focus away has landed. On phones, the blur comes in the middle of a
 * tap: an error line shown right then pushes what was tapped (the consent box) down, and the tap misses it.
 */
type AfterTap = (fn: () => void) => void;
const AfterTapContext = createContext<AfterTap>((fn) => fn());
const TAP_WINDOW_MS = 800;

/** The server's answer when the AI answer check wants something fixed (form-ai-check.ts FormReview). */
type Review = { final: boolean; message: string; token: string | null; fixesLeft: number; metaEvent: string | null; eventId: string | null };

/** What a correction shows: the answers to fix and the questions that hang on them (all questions when none is named). */
function fieldsToFix(form: PublicFormData, values: FormValues, flagged: string[]): FormField[] {
  const shown = visibleFields(form.fields, values, form.settings.layout).filter((f) => !["hidden", "page_break", "heading", "file"].includes(f.kind));
  const ids = new Set(flagged);
  const picked = shown.filter((f) => {
    const on = ids.has(f.id) || (f.showIf != null && ids.has(f.showIf.fieldId));
    if (on) ids.add(f.id);
    // A question the corrected answers open up that still needs an answer.
    return on || missingInStep({ title: null, fields: [f] }, values).length > 0;
  });
  return shown.some((f) => flagged.includes(f.id)) ? picked : shown;
}

/**
 * The page and referrer (kept on the submission as before; ad parameters now come with `tracking`). In a forms.js pop-up
 * or embed the page is the one around the form (`parentPage`), not the frame's own address, and the referrer is that
 * page's (sent by the page; inside the frame document.referrer is the page itself, so it's never used there).
 */
function captureMeta(parentPage?: string, parentRef?: string): Record<string, string> {
  if (typeof window === "undefined") return {};
  const meta: Record<string, string> = { page: (parentPage || window.location.href).slice(0, 300) };
  if (parentPage) {
    if (parentRef) meta.referrer = parentRef.slice(0, 300);
  } else if (document.referrer) meta.referrer = document.referrer.slice(0, 300);
  return meta;
}

/**
 * A form as visitors see it, on a hosted link, an embed or inside a page. `preview` disables
 * submitting (used in the builder and the page editor). `parent`: in a forms.js pop-up or embed, the page
 * around the frame fires the Pixel event and follows the redirect (it gets the result by postMessage).
 */
export function PublicForm({
  form,
  preview = false,
  color,
  defaultCountry,
  onSuccess,
  parent = false,
  pageLook,
  theme: themeOverride,
}: {
  form: PublicFormData;
  preview?: boolean;
  color?: string;
  defaultCountry?: CountryCode;
  onSuccess?: () => void;
  parent?: boolean;
  /** The look of the page around the form, used when the form's theme has "Match page" on. */
  pageLook?: PageLook | null;
  /** A look already worked out by the page (hosted and embed pages); otherwise worked out here. */
  theme?: ResolvedFormTheme | null;
}) {
  // Phone fields default to the visitor's country (from the hosting header), else India.
  // (or the form's / client account's country when the page passes one: docs/FORMS.md "Phone country").
  const fontLinks = useContext(FormFontLinks);
  const formCountry = isCountryCode(form.settings.phoneCountry) ? (form.settings.phoneCountry!.toUpperCase() as CountryCode) : undefined;
  const [country, setCountry] = useVisitorCountry(defaultCountry ?? formCountry, !preview && form.fields.some((f) => f.kind === "phone"));
  const [values, setValues] = useState<FormValues>(() => {
    const init: FormValues = {};
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      for (const f of form.fields) if (f.kind === "hidden" && f.param) init[f.id] = params.get(f.param) ?? "";
    }
    return init;
  });
  // Answers from the link (docs/FORMS.md "Fill in from the link"): after hydration, so the server's empty inputs are
  // redrawn with them. In a pop-up or embed the page around the frame's parameters count (pageParams); hidden fields
  // the frame's own address left empty take them too. Never over an answer already typed.
  useEffect(() => {
    if (preview) return;
    const fill = (filled: FormValues) => {
      if (!Object.keys(filled).length) return;
      setValues((s) => {
        const next = { ...s };
        for (const [id, v] of Object.entries(filled)) {
          const cur = next[id];
          if (cur == null || cur === "" || (Array.isArray(cur) && !cur.length)) next[id] = v;
        }
        return next;
      });
    };
    const params = pageParams(window.location);
    const filled = prefillFromParams(form.fields, params, form.customDefs);
    for (const f of form.fields) if (f.kind === "hidden" && f.param && params.get(f.param)) filled[f.id] = params.get(f.param)!;
    fill(filled);
    // The person this page already knows (a signed contact link after a form or a payment): their own details, under
    // anything the link itself fills in.
    const known = knownContactToken(window.location);
    if (known) void fetchKnownContact(known).then((k) => k && fill(prefillFromParams(form.fields, knownContactParams(k), form.customDefs)));
    // Once, for the form as it loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.id, preview]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // "AI answer check": what has to be fixed, which questions, and the final "no".
  const [review, setReview] = useState<Review | null>(null);
  const [flagged, setFlagged] = useState<string[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const [step, setStep] = useState(0);
  // Lead validation: the last check per email/phone field (for the value it checked).
  const [checks, setChecks] = useState<Record<string, { value: string; status: "checking" | "ok" | "bad"; error?: string }>>({});
  const primary = form.settings.primaryColor && /^#[0-9a-f]{6}$/i.test(form.settings.primaryColor) ? form.settings.primaryColor : (color ?? "#4f46e5");
  // Form analytics (docs/FORMS.md "Analytics"): shown once per load, started at the first answer typed or picked.
  const startedRef = useRef(false);
  useEffect(() => {
    if (!preview) sendFormEvent(form.id, "view");
  }, [form.id, preview]);
  const set = (id: string, v: string | string[]) => {
    if (!preview && !startedRef.current) {
      startedRef.current = true;
      sendFormEvent(form.id, "start");
    }
    setValues((s) => ({ ...s, [id]: v }));
    setErrors((e) => (e[id] ? { ...e, [id]: "" } : e));
  };
  const leads = !!form.settings.validateLeads && !preview;
  const countryOf = (f: FormField) => (values[`${f.id}__country`] as CountryCode | undefined) ?? country;
  const valueOf = (f: FormField) => (Array.isArray(values[f.id]) ? "" : String(values[f.id] ?? "")).trim();

  const pointerAt = useRef(0);
  // Email checks still waiting for the server, by field and value: a submit while one runs waits for it.
  const pendingChecks = useRef(new Map<string, Promise<boolean>>());
  const afterTap: AfterTap = (fn) => {
    if (Date.now() - pointerAt.current > TAP_WINDOW_MS) return fn();
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      document.removeEventListener("click", run, true);
      // After the click has reached what was tapped.
      setTimeout(fn, 0);
    };
    document.addEventListener("click", run, true);
    setTimeout(run, 500);
  };

  /** Checks one email or phone field (phones in the browser; emails also on the server: mail servers, throwaway domains). */
  const check = async (f: FormField): Promise<boolean> => {
    const value = valueOf(f);
    if (!leads || !value || (f.kind !== "email" && f.kind !== "phone")) return true;
    const known = checks[f.id];
    if (known?.value === value && known.status !== "checking") return known.status === "ok";
    const done = (ok: boolean, error?: string) => {
      setChecks((c) => (valueOf(f) === value || c[f.id]?.value === value ? { ...c, [f.id]: { value, status: ok ? "ok" : "bad", error } } : c));
      return ok;
    };
    if (f.kind === "phone") {
      const r = checkLeadPhone(value, countryOf(f));
      return done(r.ok, r.ok ? undefined : r.error);
    }
    const p = parseEmail(value);
    if (!p.ok) return done(false, p.error);
    // Lookalikes of the big providers (gmaio.com) are stopped here, with a one-tap fix; the server checks again.
    const typo = checkEmailTypo(p.email);
    if (!typo.ok) return done(false, typo.error);
    const key = `${f.id}\u0000${value}`;
    const pending = pendingChecks.current.get(key);
    if (pending) return pending;
    setChecks((c) => ({ ...c, [f.id]: { value, status: "checking" } }));
    const run = (async () => {
      try {
        const res = await fetch(`/api/forms/${form.id}/check`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fieldId: f.id, value }) });
        const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        // If the check itself fails (network, rate limit), the server checks again on submit.
        return res.ok ? done(body.ok === true, body.error) : done(true);
      } catch {
        return done(true);
      } finally {
        pendingChecks.current.delete(key);
      }
    })();
    pendingChecks.current.set(key, run);
    return run;
  };

  if (form.status !== "active" && !preview) {
    return <p className="rounded-xl bg-current/5 p-6 text-center text-sm opacity-70">This form isn't accepting responses right now.</p>;
  }
  // The form's own CSS (docs/FORMS.md "Design"): selectors start with .asr-form.
  // The form's theme (docs/FORMS.md "Design") comes first so the custom CSS can still change anything.
  const look = themeOverride !== undefined ? themeOverride : hasFormTheme(form.settings.theme) ? resolveFormTheme(form.settings.theme, primary, pageLook) : null;
  const fontFamily = googleFontFamily(look?.font);
  const headingFamily = googleFontFamily(look?.headingFont);
  const css = (
    <>
      {fontLinks && fontFamily ? <link rel="stylesheet" href={googleFontHref(fontFamily)} /> : null}
      {fontLinks && headingFamily && headingFamily !== fontFamily ? <link rel="stylesheet" href={googleFontHref(headingFamily)} /> : null}
      {look ? <style data-asr-form-theme={form.id} dangerouslySetInnerHTML={{ __html: formThemeCss(form.id, look) }} /> : null}
      {form.settings.customCss ? <style data-asr-form-css={form.id} dangerouslySetInnerHTML={{ __html: safeFormCss(form.settings.customCss) }} /> : null}
    </>
  );
  if (message) {
    return (
      <div className="asr-form asr-success flex flex-col items-center gap-3 rounded-2xl bg-current/[0.04] p-8 text-center" role="status" data-form-id={form.id}>
        {css}
        {review?.final ? null : <CheckCircle2 className="size-10" style={{ color: look && look.buttonBg !== "transparent" ? look.buttonBg : primary }} />}
        <p className="text-lg font-medium whitespace-pre-line">{message}</p>
      </div>
    );
  }

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (preview) return;
    const formEl = e.currentTarget;
    setBusy(true);
    setFailure(null);
    try {
      if (!(await checkStep())) return;
      const hp = (new FormData(formEl).get("company_website") as string) ?? "";
      // In a pop-up or embed, the page's tracking as it is now (not as it was when the frame loaded).
      if (parent) await syncParentTracking();
      const tracking = browserTracking();
      if (form.settings.aiCheck) setReviewing(true);
      const res = await fetch(`/api/forms/${form.id}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ values, meta: captureMeta(parent ? tracking.event_source_url : undefined, parent ? parentReferrer() : undefined), tracking, hp, ...(review?.token ? { review: review.token } : {}) }),
      });
      const body = (await res.json().catch(() => ({}))) as { errors?: Record<string, string>; error?: string; successMessage?: string; redirectUrl?: string | null; am?: unknown; ak?: unknown; metaEvent?: string | null; review?: Review; pass?: string | null };
      // The server's event for this response (null: the person's repeat Lead in the same funnel, nothing to fire).
      const metaEvent = body.metaEvent === undefined ? form.settings.metaEvent || "Lead" : body.metaEvent;
      if (res.ok) {
        sendFormEvent(form.id, "submit");
        onSuccess?.();
        // Their pass to the booking page, for a calendar on this same page (docs/CALENDARS.md).
        if (body.pass) keepLeadPass(body.pass);
        // The person for the Pixel (advanced matching, hashes only) before its Lead, here or on the page around the frame.
        if (!preview) identifyVisitor(body.am, body.ak);
        if (parent && window.parent !== window) {
          window.parent.postMessage({ type: "asr:form:submitted", formId: form.id, eventId: tracking.event_id, metaEvent, redirectUrl: body.redirectUrl ?? null, successMessage: body.successMessage ?? null, pass: body.pass ?? null, ...(preview ? {} : { am: body.am, ak: body.ak }) }, "*");
          setMessage(body.redirectUrl ? "Thank you! Taking you to the next page…" : body.successMessage || "Thank you!");
          return;
        }
        // The browser copy of the server's Lead (same event id: Meta counts it once).
        if (!preview && metaEvent) firePixelEvent(metaEvent, tracking.event_id, "lead");
        if (body.redirectUrl) {
          try {
            (window.top ?? window).location.href = body.redirectUrl; // leave an embedding iframe too
          } catch {
            window.location.href = body.redirectUrl;
          }
        }
        else setMessage(body.successMessage || "Thank you!");
      } else if (body.review) {
        const r = body.review;
        const errs = body.errors ?? {};
        // A rejected lead's own event (never Lead), once, with the id the server sends too.
        if (r.metaEvent && r.eventId) {
          if (parent && window.parent !== window) window.parent.postMessage({ type: "asr:form:rejected", formId: form.id, eventId: r.eventId, metaEvent: r.metaEvent }, "*");
          else firePixelEvent(r.metaEvent, r.eventId, "lead");
        }
        setReview(r);
        if (r.final) return setMessage(r.message);
        setErrors(errs);
        setFlagged(Object.keys(errs));
        setStep(0);
        setTimeout(() => {
          const top = formRef.current;
          top?.scrollIntoView({ block: "nearest" });
          top?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus({ preventScroll: true });
        }, 50);
      } else if (body.errors) {
        setErrors(body.errors);
        // While fixing answers, a question with a new problem is shown too.
        if (review) return setFlagged((ids) => [...new Set([...ids, ...Object.keys(body.errors!)])]);
        // Go back to the first step with a problem.
        const bad = formSteps(form.fields, values, form.settings.layout).findIndex((st) => st.fields.some((f) => body.errors![f.id]));
        if (bad >= 0) setStep(bad);
      }
      else setFailure(body.error ?? "Something went wrong. Please try again.");
    } catch {
      setFailure("Couldn't send. Check your connection and try again.");
    } finally {
      setBusy(false);
      setReviewing(false);
    }
  };

  const fixing = !!review && !review.final;
  const steps = fixing ? [{ title: null, fields: fieldsToFix(form, values, flagged) }] : formSteps(form.fields, values, form.settings.layout);
  const at = Math.min(step, steps.length - 1);
  const current = steps[at] ?? { title: null, fields: [] };
  const last = at >= steps.length - 1;
  const leadFields = leads ? current.fields.filter((f) => (f.kind === "email" || f.kind === "phone") && valueOf(f)) : [];
  // Next / Submit stay off while an email or phone on this step didn't pass. While one is still being checked they
  // stay on (a click then waits for the check): turning the button off as the check starts could swallow a click
  // that was already on its way.
  const blocked = leadFields.some((f) => checks[f.id]?.value === valueOf(f) && checks[f.id]!.status === "bad");
  async function checkStep() {
    const results = await Promise.all(leadFields.map((f) => check(f)));
    return results.every(Boolean);
  }
  const next = async () => {
    const missing = preview ? [] : missingInStep(current, values);
    if (missing.length) {
      setErrors((e) => ({ ...e, ...Object.fromEntries(missing.map((id) => [id, "This field is required."])) }));
      return;
    }
    if (!(await checkStep())) return;
    if (at === 0 && form.settings.saveFirstStep && !preview && !(await saveFirstStep())) return;
    setStep(at + 1);
    if (!preview) sendFormEvent(form.id, "step", at + 2);
  };
  /** Two-step forms: save the lead after the first step. Only field errors stop the visitor; anything else, they carry on. */
  async function saveFirstStep() {
    setBusy(true);
    try {
      const hp = formRef.current ? ((new FormData(formRef.current).get("company_website") as string) ?? "") : "";
      const res = await fetch(`/api/forms/${form.id}/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ values, hp }) });
      if (res.status === 422) {
        const body = (await res.json().catch(() => ({}))) as { errors?: Record<string, string> };
        if (body.errors && Object.keys(body.errors).length) {
          setErrors((e) => ({ ...e, ...body.errors }));
          return false;
        }
      }
    } catch {
      // Offline or blocked: the full submission saves them anyway.
    } finally {
      setBusy(false);
    }
    return true;
  }
  const leadError = (f: FormField) => {
    const c = checks[f.id];
    return c && c.value === valueOf(f) && c.status === "bad" ? c.error : undefined;
  };
  /** Passed every check for the value now in the field (email: also the server's mail-server and throwaway checks). */
  const verified = (f: FormField) => {
    const c = checks[f.id];
    return leads && !errors[f.id] && !!c && c.value === valueOf(f) && c.status === "ok";
  };
  return (
    <AfterTapContext.Provider value={afterTap}>
    {reviewing ? (
      <div className="asr-form asr-reviewing flex flex-col items-center gap-3 rounded-2xl bg-current/[0.04] p-8 text-center" role="status" data-form-id={form.id}>
        {css}
        <Loader2 className="size-9 animate-spin motion-reduce:animate-none" style={{ color: look && look.buttonBg !== "transparent" ? look.buttonBg : primary }} aria-hidden />
        <p className="text-lg font-medium">Your application is being reviewed…</p>
        <p className="text-sm opacity-70">This takes a few seconds. Please keep this page open.</p>
      </div>
    ) : null}
    <form
      ref={formRef}
      onSubmit={(e) => {
        if (!last) {
          e.preventDefault();
          void next();
        } else void onSubmit(e);
      }}
      noValidate
      hidden={reviewing}
      onPointerDownCapture={() => (pointerAt.current = Date.now())}
      className={cn("asr-form space-y-4 text-left", form.settings.layout === "one_per_screen" && "asr-one-per-screen")}
      data-form-id={form.id}
      data-step={at + 1}
      style={{ "--fp": primary } as CSSProperties}
    >
      {css}
      {/* Spam trap: humans never see or fill this. */}
      <input type="text" name="company_website" tabIndex={-1} autoComplete="off" aria-hidden className="absolute -left-[9999px] h-0 w-0 opacity-0" />
      {fixing ? (
        <div className="asr-review rounded-xl border border-current/15 bg-current/[0.04] px-4 py-3" role="status">
          <p className="text-[15px] font-medium">{review.message}</p>
          <p className="mt-1 text-sm opacity-70">Your other answers are saved. You can send this {review.fixesLeft === 1 ? "one more time" : `${review.fixesLeft} more times`}.</p>
        </div>
      ) : null}
      {steps.length > 1 ? (
        <div className="asr-progress space-y-1.5">
          <div className="flex items-center justify-between text-xs opacity-70">
            <span>
              Step {at + 1} of {steps.length}
            </span>
            {current.title ? <span className="font-medium">{current.title}</span> : null}
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-current/10" role="progressbar" aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={at + 1} aria-label="Form progress">
            <div className="h-full rounded-full transition-all" style={{ width: `${((at + 1) / steps.length) * 100}%`, backgroundColor: primary }} />
          </div>
        </div>
      ) : null}
      {current.fields.map((f) => f.kind === "hidden" ? null : (
        <div key={f.id} className="asr-field" data-kind={f.kind}>
        <FieldInput
          field={f}
          value={values[f.id]}
          error={errors[f.id] || leadError(f)}
          suggestion={leads && f.kind === "email" && (errors[f.id] || leadError(f)) ? (suggestEmail(valueOf(f))?.toLowerCase() ?? undefined) : undefined}
          checking={checks[f.id]?.status === "checking" && checks[f.id]?.value === valueOf(f)}
          verified={verified(f)}
          onChange={(v) => set(f.id, v)}
          onBlur={leads ? () => afterTap(() => void check(f)) : undefined}
          defs={form.customDefs}
          country={countryOf(f)}
          onCountry={(c) => set(`${f.id}__country`, c)}
          formId={form.id}
          preview={preview}
        />
        </div>
      ))}
      {failure ? <p className="asr-form-error text-sm text-red-600" role="alert">{failure}</p> : null}
      <div className="asr-buttons flex gap-2">
        {at > 0 ? (
          <button type="button" onClick={() => setStep(at - 1)} className="asr-back rounded-xl border border-current/15 px-4 py-3 text-[15px] font-medium transition hover:bg-current/5">
            Back
          </button>
        ) : null}
        <button
          type="submit"
          disabled={busy || blocked}
          className={cn(last ? "asr-submit" : "asr-next", "inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-5 py-3 text-[15px] font-semibold text-white shadow-lg transition hover:brightness-110 disabled:opacity-60")}
          style={look ? formButtonStyle(look) : { backgroundColor: primary }}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : null}
          {fixing ? "Send again" : last ? form.settings.submitLabel : "Next"}
        </button>
      </div>
    </form>
    </AfterTapContext.Provider>
  );
}

const AUTOCOMPLETE = { full_name: "name", first_name: "given-name", last_name: "family-name", email: "email", phone: "tel", company: "organization" };

function FieldInput({
  field: f,
  value,
  error,
  suggestion,
  checking = false,
  verified = false,
  onChange,
  onBlur,
  defs,
  country = "IN",
  onCountry,
  formId = "",
  preview = false,
}: {
  field: FormField;
  value: FormValues[string];
  error?: string;
  /** "Did you mean …?": the corrected address, offered as a one-tap fix. */
  suggestion?: string;
  checking?: boolean;
  /** Email or phone that passed lead validation: green border and a small tick under it. */
  verified?: boolean;
  onChange: (v: string | string[]) => void;
  onBlur?: () => void;
  defs: PublicFormData["customDefs"];
  country?: CountryCode;
  onCountry?: (c: CountryCode) => void;
  formId?: string;
  preview?: boolean;
}) {
  const id = `ff-${f.id}`;
  if (f.kind === "phone") return <PhoneField id={id} field={f} value={Array.isArray(value) ? "" : (value ?? "")} error={error} verified={verified} onChange={onChange} onBlur={onBlur} country={country} onCountry={onCountry ?? (() => {})} />;
  if (f.kind === "hidden") return null;
  if (f.kind === "heading") return <p className="text-[15px] whitespace-pre-line opacity-80">{f.label}</p>;
  const str = Array.isArray(value) ? "" : (value ?? "");
  const label = (
    <label htmlFor={id} className="asr-label mb-1.5 block text-sm font-medium">
      {f.label}
      {f.required ? <span className="ml-0.5 text-red-500">*</span> : null}
    </label>
  );
  const err = error && suggestion ? (
    <p id={`${id}-err`} className="asr-field-error mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-red-600">
      <span>{error}</span>
      <button
        type="button"
        onClick={() => onChange(suggestion)}
        className="rounded-lg border border-current/30 px-2 py-0.5 text-sm font-medium text-[var(--fp)] hover:bg-current/5"
        aria-label={`Use ${suggestion}`}
      >
        Use {suggestion}
      </button>
    </p>
  ) : error ? (
    <p id={`${id}-err`} className="asr-field-error mt-1 text-sm text-red-600">
      {error}
    </p>
  ) : null;
  const common = { id, "aria-invalid": error ? true : undefined, "aria-describedby": error ? `${id}-err` : verified ? `${id}-ok` : undefined, required: f.required };

  // Contact custom fields render like their custom-field type.
  let kind: string = f.kind;
  let options = f.options;
  if (f.kind === "custom") {
    const def = defs.find((d) => d.key === f.customFieldKey);
    const map: Record<string, string> = { textarea: "textarea", list: "textarea", select: "select", multi_select: "checkboxes", radio: "radio", checkbox: "consent", number: "number", monetary: "number", date: "date", time: "time", datetime: "datetime", email: "email", phone: "phone" };
    kind = map[def?.type ?? "text"] ?? "text";
    options = def?.options ?? [];
  }

  if (kind === "file") {
    return (
      <div>
        {label}
        <FileField
          id={id}
          formId={formId ?? ""}
          fieldId={f.id}
          value={value}
          invalid={!!error}
          describedBy={error ? `${id}-err` : undefined}
          required={f.required}
          maxMb={formFileMaxMb(f)}
          maxFiles={formFileMaxCount(f)}
          accept={formFileAccept(f)}
          typesText={formFileTypesText(f)}
          preview={!!preview}
          onChange={onChange}
        />
        {err}
      </div>
    );
  }
  if (kind === "signature") {
    return (
      <div>
        {label}
        <SignaturePad id={id} value={str} invalid={!!error} describedBy={error ? `${id}-err` : undefined} onChange={onChange} />
        {err}
      </div>
    );
  }
  if (kind === "rating") {
    return (
      <fieldset aria-describedby={error ? `${id}-err` : undefined}>
        <legend className="asr-label mb-1.5 text-sm font-medium">
          {f.label}
          {f.required ? <span className="ml-0.5 text-red-500">*</span> : null}
        </legend>
        <RatingInput id={id} options={options} value={str} onChange={onChange} />
        {err}
      </fieldset>
    );
  }
  if (kind === "consent") {
    return (
      <div>
        <label className="flex items-start gap-2.5 text-sm">
          <input {...common} type="checkbox" checked={str === "yes"} onChange={(e) => onChange(e.target.checked ? "yes" : "")} className="mt-0.5 size-4 accent-[var(--fp)]" />
          <span>
            {f.label}
            {f.required ? <span className="ml-0.5 text-red-500">*</span> : null}
          </span>
        </label>
        {err}
      </div>
    );
  }
  if (kind === "radio" || kind === "checkboxes") {
    const picked = Array.isArray(value) ? value : value ? [value] : [];
    return (
      <fieldset aria-describedby={error ? `${id}-err` : undefined}>
        <legend className="asr-label mb-1.5 text-sm font-medium">
          {f.label}
          {f.required ? <span className="ml-0.5 text-red-500">*</span> : null}
        </legend>
        <div className="space-y-1.5">
          {options.map((o) => (
            <label key={o} className="flex items-center gap-2.5 text-[15px]">
              <input
                type={kind === "radio" ? "radio" : "checkbox"}
                name={id}
                checked={picked.includes(o)}
                onChange={(e) => (kind === "radio" ? onChange(o) : onChange(e.target.checked ? [...picked, o] : picked.filter((p) => p !== o)))}
                className="size-4 accent-[var(--fp)]"
              />
              {o}
            </label>
          ))}
        </div>
        {err}
      </fieldset>
    );
  }
  return (
    <div>
      {label}
      {kind === "textarea" ? (
        <textarea {...common} rows={4} value={str} placeholder={f.placeholder ?? undefined} onChange={(e) => onChange(e.target.value)} className={inputCls} />
      ) : kind === "select" ? (
        <select {...common} value={str} onChange={(e) => onChange(e.target.value)} className={cn(inputCls, !str && "text-black/40")}>
          <option value="">{f.placeholder ?? "Choose…"}</option>
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      ) : (
        <div className="relative">
          <input
            {...common}
            type={kind === "email" ? "email" : kind === "phone" ? "tel" : kind === "date" ? "date" : kind === "time" ? "time" : kind === "datetime" ? "datetime-local" : "text"}
            inputMode={kind === "number" ? "decimal" : kind === "phone" ? "tel" : undefined}
            autoComplete={(AUTOCOMPLETE as Record<string, string>)[f.kind]}
            value={str}
            placeholder={f.placeholder ?? undefined}
            onChange={(e) => onChange(e.target.value)}
            onBlur={kind === "email" || kind === "phone" ? onBlur : undefined}
            className={stateCls(cn(inputCls, (kind === "email" || kind === "phone") && "pr-10"), !!error, verified)}
          />
          {kind === "email" || kind === "phone" ? <FieldStatus id={id} checking={checking && !error} verified={verified && !error} text={kind === "email" ? "Verified email" : "Valid number"} /> : null}
        </div>
      )}
      {err}
    </div>
  );
}

/**
 * A rating question: five stars, or a 0 to 10 row of numbers (how likely to recommend). Works like radio
 * buttons (arrow keys move between them); picking the same one again clears an optional answer.
 */
function RatingInput({ id, options, value, onChange }: { id: string; options: string[]; value: string; onChange: (v: string) => void }) {
  const stars = options.length <= 5;
  const [hover, setHover] = useState<string | null>(null);
  const shown = Number(hover ?? value);
  const move = (i: number) => {
    const next = options[Math.max(0, Math.min(options.length - 1, i))]!;
    onChange(next);
    document.getElementById(`${id}-r${next}`)?.focus();
  };
  return (
    <div>
      <div role="radiogroup" className={cn("asr-rating flex flex-wrap", stars ? "gap-1" : "gap-1.5")} onMouseLeave={() => setHover(null)}>
        {options.map((o, i) => {
          const checked = value === o;
          const on = stars && (value !== "" || hover !== null) && Number(o) <= shown;
          return (
            <button
              key={o}
              id={`${id}-r${o}`}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={stars ? `${o} star${o === "1" ? "" : "s"}` : o}
              tabIndex={checked || (value === "" && i === 0) ? 0 : -1}
              onClick={() => onChange(checked ? "" : o)}
              onMouseEnter={() => setHover(o)}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                  e.preventDefault();
                  move(i + 1);
                } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                  e.preventDefault();
                  move(i - 1);
                }
              }}
              className={
                stars
                  ? "rounded p-0.5 text-[var(--fp)] focus-visible:outline-2 focus-visible:outline-[var(--fp)]"
                  : cn(
                      "size-9 rounded-lg border text-sm font-medium tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fp)]",
                      checked ? "border-[var(--fp)] bg-[var(--fp)] text-white" : "border-black/15 hover:border-[var(--fp)]",
                    )
              }
            >
              {stars ? <Star className={cn("size-8", on ? "fill-current" : "fill-transparent opacity-40")} strokeWidth={1.5} /> : o}
            </button>
          );
        })}
      </div>
      {!stars ? (
        <div className="mt-1 flex max-w-[calc(11*2.625rem)] justify-between text-xs opacity-60">
          <span>Not likely</span>
          <span>Very likely</span>
        </div>
      ) : null}
    </div>
  );
}

/** Red border for a field with an error, green for an email or phone that passed every check. */
function stateCls(base: string, invalid: boolean, verified: boolean) {
  return cn(base, invalid && "border-red-500 focus:border-red-500 focus:ring-red-500/25", !invalid && verified && "border-green-600 focus:border-green-600 focus:ring-green-600/25");
}

/**
 * "Checking…" and the verified tick, shown inside the field (right edge) rather than as a new line under it:
 * they appear as the person leaves the field, often on the mousedown of the next checkbox or button, and a
 * line pushing that control down would make the click miss it.
 */
function FieldStatus({ id, checking, verified, text }: { id: string; checking: boolean; verified: boolean; text: string }) {
  return (
    <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center" role="status">
      {checking ? (
        <>
          <Loader2 className="size-4 animate-spin opacity-50" aria-hidden />
          <span className="sr-only">Checking…</span>
        </>
      ) : verified ? (
        <span id={`${id}-ok`} className="flex items-center text-green-700" title={text}>
          <CheckCircle2 className="size-4" aria-hidden />
          <span className="sr-only">{text}</span>
        </span>
      ) : null}
    </span>
  );
}

/** Country (flag + dial code, India first) and the number as people type it; checked as they leave the field. */
function PhoneField({
  id,
  field: f,
  value,
  error,
  verified = false,
  onChange,
  onBlur,
  country,
  onCountry,
}: {
  id: string;
  field: FormField;
  value: string;
  error?: string;
  verified?: boolean;
  onChange: (v: string) => void;
  onBlur?: () => void;
  country: CountryCode;
  onCountry: (c: CountryCode) => void;
}) {
  const [hint, setHint] = useState<string | null>(null);
  const afterTap = useContext(AfterTapContext);
  const dial = `+${getCountryCallingCode(country)}`;
  const message = error ?? hint;
  return (
    <div>
      <label htmlFor={id} className="asr-label mb-1.5 block text-sm font-medium">
        {f.label}
        {f.required ? <span className="ml-0.5 text-red-500">*</span> : null}
      </label>
      <div className="flex gap-2">
        <CountryPicker
          country={country}
          onCountry={(c) => {
            onCountry(c);
            setHint(null);
          }}
          className={cn(inputCls, "focus-within:border-[var(--fp)] focus-within:ring-2 focus-within:ring-[var(--fp)]/25")}
        />
        <div className="relative min-w-0 flex-1">
          <input
            id={id}
            name={f.id}
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            required={f.required}
            aria-invalid={!!message}
            aria-describedby={message ? `${id}-err` : verified ? `${id}-ok` : undefined}
            value={value}
            placeholder={f.placeholder ?? (country === "IN" ? "98765 43210" : `Number without ${dial}`)}
            onChange={(e) => {
              onChange(e.target.value);
              if (hint) setHint(null);
            }}
            onBlur={() => {
              if (!value.trim()) return;
              const r = normalizePhone(value, country);
              afterTap(() => {
                setHint(r.ok ? null : r.error);
                if (r.ok && r.country !== country) onCountry(r.country);
              });
              onBlur?.();
            }}
            className={stateCls(cn(inputCls, "pr-10"), !!message, verified && !message)}
          />
          <FieldStatus id={id} checking={false} verified={verified && !message} text="Valid number" />
        </div>
      </div>
      {message ? (
        <p id={`${id}-err`} className="asr-field-error mt-1 text-sm text-red-600">
          {message}
        </p>
      ) : null}
    </div>
  );
}
