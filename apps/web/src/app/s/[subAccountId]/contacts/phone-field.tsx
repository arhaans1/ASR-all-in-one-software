"use client";

import { typedPhoneError } from "@asr/core/phone-typed";
import { useRef, useState } from "react";
import { Field } from "@/components/ui";

/** The contact form's phone number: letters or too few digits stop the form, with the reason under the box. The server checks too. */
export function PhoneField({ defaultValue }: { defaultValue: string }) {
  const [error, setError] = useState<string | null>(null);
  // A number already saved can stay as it is.
  const initial = useRef(defaultValue);
  const check = (el: HTMLInputElement) => {
    const wrong = el.value.trim() === initial.current.trim() ? null : typedPhoneError(el.value);
    el.setCustomValidity(wrong ?? "");
    return wrong;
  };
  return (
    <div>
      <Field
        label="Phone"
        name="phone"
        type="tel"
        defaultValue={defaultValue}
        placeholder="+91 98100 00000"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "contact-phone-error" : undefined}
        onChange={(e) => {
          if (!check(e.target)) setError(null);
        }}
        onBlur={(e) => setError(check(e.target))}
        onInvalid={(e) => {
          // The line below the box replaces the browser's own bubble.
          e.preventDefault();
          setError(check(e.currentTarget));
          e.currentTarget.focus();
        }}
      />
      {error ? (
        <p id="contact-phone-error" role="alert" className="mt-1.5 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
