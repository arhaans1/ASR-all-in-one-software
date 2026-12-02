"use client";

import { formSteps, missingInStep, type FormField, type FormValues } from "@asr/core/form-schema";
import { CheckCircle2, Loader2 } from "lucide-react";
import { countryOptions, getCountryCallingCode, isCountryCode, normalizePhone, type CountryCode } from "@asr/core/phone";
import { useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { cn } from "../ui/cn";

export type PublicFormData = {
  id: string;
  fields: FormField[];
  settings: { submitLabel: string; successMessage: string; primaryColor: string | null };
  customDefs: { key: string; label: string; type: string; options: string[]; placeholder: string | null }[];
  status: string;
};

const inputCls =
  "w-full rounded-xl border border-current/15 bg-white/90 px-3.5 py-2.5 text-[15px] text-[#0b0b10] shadow-xs outline-none placeholder:text-black/35 focus:border-[var(--fp)] focus:ring-2 focus:ring-[var(--fp)]/25";

function captureMeta(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const meta: Record<string, string> = { page: window.location.href.slice(0, 300) };
  if (document.referrer) meta.referrer = document.referrer.slice(0, 300);
  const params = new URLSearchParams(window.location.search);
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "fbclid"]) {
    const v = params.get(k);
    if (v) meta[k] = v;
  }
  return meta;
}

/**
 * A form as visitors see it, on a hosted link, an embed or inside a page. `preview` disables
 * submitting (used in the builder and the page editor).
 */
export function PublicForm({ form, preview = false, color, defaultCountry, onSuccess }: { form: PublicFormData; preview?: boolean; color?: string; defaultCountry?: CountryCode; onSuccess?: () => void }) {
  // Phone fields default to the visitor's country (from the hosting header), else India.
  const [country, setCountry] = useState<CountryCode>(defaultCountry ?? "IN");
  useEffect(() => {
    if (defaultCountry || preview || !form.fields.some((f) => f.kind === "phone")) return;
    let off = false;
    fetch("/api/geo")
      .then((r) => r.json())
      .then((j: { country?: string }) => {
        if (!off && isCountryCode(j.country)) setCountry(j.country as CountryCode);
      })
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [defaultCountry, preview, form.fields]);
  const [values, setValues] = useState<FormValues>(() => {
    const init: FormValues = {};
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      for (const f of form.fields) if (f.kind === "hidden" && f.param) init[f.id] = params.get(f.param) ?? "";
    }
    return init;
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);
  const primary = form.settings.primaryColor && /^#[0-9a-f]{6}$/i.test(form.settings.primaryColor) ? form.settings.primaryColor : (color ?? "#4f46e5");
  const set = (id: string, v: string | string[]) => setValues((s) => ({ ...s, [id]: v }));

  if (form.status !== "active" && !preview) {
    return <p className="rounded-xl bg-current/5 p-6 text-center text-sm opacity-70">This form isn't accepting responses right now.</p>;
  }
  if (message) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-2xl bg-current/[0.04] p-8 text-center" role="status">
        <CheckCircle2 className="size-10" style={{ color: primary }} />
        <p className="text-lg font-medium whitespace-pre-line">{message}</p>
      </div>
    );
  }

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (preview) return;
    setBusy(true);
    setFailure(null);
    try {
      const hp = (new FormData(e.currentTarget).get("company_website") as string) ?? "";
      const res = await fetch(`/api/forms/${form.id}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ values, meta: captureMeta(), hp }),
      });
      const body = (await res.json().catch(() => ({}))) as { errors?: Record<string, string>; error?: string; successMessage?: string; redirectUrl?: string | null };
      if (res.ok) {
        onSuccess?.();
        if (body.redirectUrl) {
          try {
            (window.top ?? window).location.href = body.redirectUrl; // leave an embedding iframe too
          } catch {
            window.location.href = body.redirectUrl;
          }
        }
        else setMessage(body.successMessage || "Thank you!");
      } else if (body.errors) {
        setErrors(body.errors);
        // Go back to the first step with a problem.
        const bad = formSteps(form.fields, values).findIndex((st) => st.fields.some((f) => body.errors![f.id]));
        if (bad >= 0) setStep(bad);
      }
      else setFailure(body.error ?? "Something went wrong. Please try again.");
    } catch {
      setFailure("Couldn't send. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const steps = formSteps(form.fields, values);
  const at = Math.min(step, steps.length - 1);
  const current = steps[at] ?? { title: null, fields: [] };
  const last = at >= steps.length - 1;
  const next = () => {
    const missing = preview ? [] : missingInStep(current, values);
    if (missing.length) {
      setErrors((e) => ({ ...e, ...Object.fromEntries(missing.map((id) => [id, "This field is required."])) }));
      return;
    }
    setStep(at + 1);
  };
  return (
    <form
      onSubmit={(e) => {
        if (!last) {
          e.preventDefault();
          next();
        } else void onSubmit(e);
      }}
      noValidate
      className="space-y-4 text-left"
      style={{ "--fp": primary } as CSSProperties}
    >
      {/* Spam trap: humans never see or fill this. */}
      <input type="text" name="company_website" tabIndex={-1} autoComplete="off" aria-hidden className="absolute -left-[9999px] h-0 w-0 opacity-0" />
      {steps.length > 1 ? (
        <div className="space-y-1.5">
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
      {current.fields.map((f) => (
        <FieldInput
          key={f.id}
          field={f}
          value={values[f.id]}
          error={errors[f.id]}
          onChange={(v) => set(f.id, v)}
          defs={form.customDefs}
          country={(values[`${f.id}__country`] as CountryCode | undefined) ?? country}
          onCountry={(c) => set(`${f.id}__country`, c)}
        />
      ))}
      {failure ? <p className="text-sm text-red-600" role="alert">{failure}</p> : null}
      <div className="flex gap-2">
        {at > 0 ? (
          <button type="button" onClick={() => setStep(at - 1)} className="rounded-xl border border-current/15 px-4 py-3 text-[15px] font-medium transition hover:bg-current/5">
            Back
          </button>
        ) : null}
        <button
          type="submit"
          disabled={busy}
          className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-5 py-3 text-[15px] font-semibold text-white shadow-lg transition hover:brightness-110 disabled:opacity-60"
          style={{ backgroundColor: primary }}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : null}
          {last ? form.settings.submitLabel : "Next"}
        </button>
      </div>
    </form>
  );
}

const AUTOCOMPLETE = { first_name: "given-name", last_name: "family-name", email: "email", phone: "tel", company: "organization" };

function FieldInput({
  field: f,
  value,
  error,
  onChange,
  defs,
  country = "IN",
  onCountry,
}: {
  field: FormField;
  value: FormValues[string];
  error?: string;
  onChange: (v: string | string[]) => void;
  defs: PublicFormData["customDefs"];
  country?: CountryCode;
  onCountry?: (c: CountryCode) => void;
}) {
  const id = `ff-${f.id}`;
  if (f.kind === "phone") return <PhoneField id={id} field={f} value={Array.isArray(value) ? "" : (value ?? "")} error={error} onChange={onChange} country={country} onCountry={onCountry ?? (() => {})} />;
  if (f.kind === "hidden") return null;
  if (f.kind === "heading") return <p className="text-[15px] whitespace-pre-line opacity-80">{f.label}</p>;
  const str = Array.isArray(value) ? "" : (value ?? "");
  const label = (
    <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
      {f.label}
      {f.required ? <span className="ml-0.5 text-red-500">*</span> : null}
    </label>
  );
  const err = error ? (
    <p id={`${id}-err`} className="mt-1 text-sm text-red-600">
      {error}
    </p>
  ) : null;
  const common = { id, "aria-invalid": error ? true : undefined, "aria-describedby": error ? `${id}-err` : undefined, required: f.required };

  // Contact custom fields render like their custom-field type.
  let kind: string = f.kind;
  let options = f.options;
  if (f.kind === "custom") {
    const def = defs.find((d) => d.key === f.customFieldKey);
    const map: Record<string, string> = { textarea: "textarea", select: "select", multi_select: "checkboxes", radio: "radio", checkbox: "consent", number: "number", monetary: "number", date: "date", email: "email", phone: "phone" };
    kind = map[def?.type ?? "text"] ?? "text";
    options = def?.options ?? [];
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
        <legend className="mb-1.5 text-sm font-medium">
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
        <input
          {...common}
          type={kind === "email" ? "email" : kind === "phone" ? "tel" : kind === "date" ? "date" : kind === "number" ? "text" : "text"}
          inputMode={kind === "number" ? "decimal" : kind === "phone" ? "tel" : undefined}
          autoComplete={(AUTOCOMPLETE as Record<string, string>)[f.kind]}
          value={str}
          placeholder={f.placeholder ?? undefined}
          onChange={(e) => onChange(e.target.value)}
          className={inputCls}
        />
      )}
      {err}
    </div>
  );
}

let COUNTRIES: ReturnType<typeof countryOptions> | null = null;

/** Country (flag + dial code, India first) and the number as people type it; checked as they leave the field. */
function PhoneField({ id, field: f, value, error, onChange, country, onCountry }: { id: string; field: FormField; value: string; error?: string; onChange: (v: string) => void; country: CountryCode; onCountry: (c: CountryCode) => void }) {
  // The full list (names from the browser's Intl) is built after mount, so server and browser HTML match.
  const [options, setOptions] = useState<ReturnType<typeof countryOptions> | null>(null);
  useEffect(() => setOptions((COUNTRIES ??= countryOptions())), []);
  const [hint, setHint] = useState<string | null>(null);
  const dial = `+${getCountryCallingCode(country)}`;
  const message = error ?? hint;
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        {f.label}
        {f.required ? <span className="ml-0.5 text-red-500">*</span> : null}
      </label>
      <div className="flex gap-2">
        <select
          aria-label="Country"
          value={country}
          onChange={(e) => {
            onCountry(e.target.value as CountryCode);
            setHint(null);
          }}
          className={cn(inputCls, "w-[7.5rem] shrink-0 px-2")}
        >
          {options ? (
            options.map((o) => (
              <option key={o.code} value={o.code}>
                {o.label.split(" ")[0]} {o.dial} {o.label.slice(o.label.indexOf(" ") + 1)}
              </option>
            ))
          ) : (
            <option value={country}>
              {country} {dial}
            </option>
          )}
        </select>
        <input
          id={id}
          name={f.id}
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          required={f.required}
          aria-invalid={!!message}
          aria-describedby={message ? `${id}-err` : undefined}
          value={value}
          placeholder={f.placeholder ?? (country === "IN" ? "98765 43210" : `Number without ${dial}`)}
          onChange={(e) => {
            onChange(e.target.value);
            if (hint) setHint(null);
          }}
          onBlur={() => {
            if (!value.trim()) return;
            const r = normalizePhone(value, country);
            setHint(r.ok ? null : r.error);
            if (r.ok && r.country !== country) onCountry(r.country);
          }}
          className={inputCls}
        />
      </div>
      {message ? (
        <p id={`${id}-err`} className="mt-1 text-sm text-red-600">
          {message}
        </p>
      ) : null}
    </div>
  );
}
