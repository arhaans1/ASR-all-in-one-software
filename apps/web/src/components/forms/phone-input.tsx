"use client";

import { countryOptions, flag, getCountryCallingCode, isCountryCode, normalizePhone, type CountryCode } from "@asr/core/phone";
import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../ui/cn";

let COUNTRIES: ReturnType<typeof countryOptions> | null = null;

/** The visitor's country for phone fields: `initial` if the page knows it, else from /api/geo (the hosting header), else India. */
export function useVisitorCountry(initial?: CountryCode | null, enabled = true): [CountryCode, (c: CountryCode) => void] {
  const [country, setCountry] = useState<CountryCode>(initial ?? "IN");
  useEffect(() => {
    if (initial || !enabled) return;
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
  }, [initial, enabled]);
  return [country, setCountry];
}

/**
 * The country box of a phone field. Closed, it shows only the flag and dial code ("🇮🇳 +91"), like most web forms, so it
 * fits on a phone; open, the native list has the country names too, so people can find theirs.
 */
export function CountryPicker({ country, onCountry, className }: { country: CountryCode; onCountry: (c: CountryCode) => void; className?: string }) {
  // The full list (names from the browser's Intl) is built after mount, so server and browser HTML match.
  const [options, setOptions] = useState<ReturnType<typeof countryOptions> | null>(null);
  useEffect(() => setOptions((COUNTRIES ??= countryOptions())), []);
  const dial = `+${getCountryCallingCode(country)}`;
  return (
    <div className={cn(className, "relative flex w-[6.25rem] shrink-0 items-center gap-1 px-2.5")}>
      <span aria-hidden className="asr-dial min-w-0 flex-1 truncate">
        {flag(country)} {dial}
      </span>
      <ChevronDown aria-hidden className="size-3.5 shrink-0 opacity-50" />
      <select
        aria-label="Country"
        value={country}
        onChange={(e) => onCountry(e.target.value as CountryCode)}
        className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0"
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
    </div>
  );
}

/**
 * A phone field with the country box, for forms that read `FormData` (booking, webinar registration, checkout).
 * The form gets the number in international format (+919876543210) under `name`; a number that doesn't parse is sent
 * as typed, so the server's own check still applies.
 */
export function PhoneInput({
  id,
  name = "phone",
  label,
  labelClassName = "block text-sm font-medium",
  inputClassName,
  required,
  defaultCountry,
  defaultValue,
  onValue,
}: {
  id: string;
  name?: string;
  label: ReactNode;
  labelClassName?: string;
  /** The look of the form's inputs, used for the country box and the number box. */
  inputClassName: string;
  required?: boolean;
  defaultCountry?: CountryCode | null;
  /** A number to start with (e.g. +919876543210 from the form before the checkout). */
  defaultValue?: string;
  /** Told what's typed, for a form where another field depends on it. */
  onValue?: (value: string) => void;
}) {
  const [country, setCountry] = useVisitorCountry(defaultCountry);
  const [value, setValue] = useState(defaultValue ?? "");
  const [hint, setHint] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const start = defaultValue ?? "";
  // A form that's reset after sending (resetOnSuccess) clears this field too: its value lives in state.
  const told = useRef(onValue);
  told.current = onValue;
  useEffect(() => {
    const form = input.current?.form;
    if (!form) return;
    const clear = () => {
      setValue(start);
      setHint(null);
      told.current?.(start);
    };
    form.addEventListener("reset", clear);
    return () => form.removeEventListener("reset", clear);
  }, [start]);
  const dial = `+${getCountryCallingCode(country)}`;
  const parsed = value.trim() ? normalizePhone(value, country) : null;
  const submitted = parsed ? (parsed.ok ? parsed.e164 : value.trim()) : "";
  return (
    <div>
      <label htmlFor={id} className={labelClassName}>
        {label}
      </label>
      <div className="mt-1.5 flex gap-2">
        <CountryPicker
          country={country}
          onCountry={(c) => {
            setCountry(c);
            setHint(null);
          }}
          className={cn(inputClassName, "mt-0 w-auto focus-within:ring-2")}
        />
        <input
          ref={input}
          id={id}
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          required={required}
          value={value}
          aria-invalid={!!hint}
          aria-describedby={hint ? `${id}-err` : undefined}
          placeholder={country === "IN" ? "98765 43210" : `Number without ${dial}`}
          onChange={(e) => {
            setValue(e.target.value);
            onValue?.(e.target.value.trim());
            if (hint) setHint(null);
          }}
          onBlur={() => {
            if (!value.trim()) return;
            const r = normalizePhone(value, country);
            setHint(r.ok ? null : r.error);
            if (r.ok && r.country !== country) setCountry(r.country);
          }}
          className={cn(inputClassName, "mt-0 min-w-0 flex-1")}
        />
        <input type="hidden" name={name} value={submitted} />
      </div>
      {hint ? (
        <p id={`${id}-err`} className="mt-1 text-sm text-red-600">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
