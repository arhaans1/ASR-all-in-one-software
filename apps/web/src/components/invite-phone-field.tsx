"use client";

import type { CountryCode } from "@asr/core/phone";
import { useState, type ReactNode } from "react";
import { PhoneInput } from "./forms/phone-input";
import { Field, inputClass, Label } from "./ui/form";

/**
 * The phone number someone is invited, or signs up, with (docs/ARCHITECTURE.md "Phone numbers on invitations"): a
 * country box (India unless another is picked) and the number, sent in E.164. Looks like the other fields.
 */
export function InvitePhoneField({
  label = "Phone number",
  name = "phone",
  hint = "WhatsApp",
  required = true,
  help,
  defaultValue,
  defaultCountry = "IN",
  onValue,
}: {
  label?: string;
  name?: string;
  hint?: string;
  required?: boolean;
  help?: ReactNode;
  defaultValue?: string;
  defaultCountry?: CountryCode;
  onValue?: (value: string) => void;
}) {
  return (
    <div>
      <PhoneInput
        id={`f-${name}`}
        name={name}
        label={
          <span className="flex items-baseline justify-between gap-2">
            <span>{label}</span>
            <span className="text-xs font-normal text-muted">{hint}</span>
          </span>
        }
        labelClassName="block text-sm font-medium text-ink"
        inputClassName={`${inputClass} h-9`}
        required={required}
        defaultCountry={defaultCountry}
        defaultValue={defaultValue}
        onValue={onValue}
      />
      {help ? <p className="mt-1 text-xs text-muted">{help}</p> : null}
    </div>
  );
}

/** The new client account's owner: email and phone go together (both, or neither for an account without an owner yet). */
export function OwnerContactFields() {
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const both = "needed with the phone";
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="f-ownerEmail" hint={phone ? both : "optional"}>
            Owner&apos;s email
          </Label>
          <input
            id="f-ownerEmail"
            name="ownerEmail"
            type="email"
            placeholder="owner@clinic.com"
            required={!!phone}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={`${inputClass} h-9`}
          />
        </div>
        <Field label="Owner's name" name="ownerName" hint="optional" />
      </div>
      <InvitePhoneField
        label="Owner's phone"
        name="ownerPhone"
        hint={email.trim() ? "WhatsApp, needed with the email" : "WhatsApp, optional"}
        required={!!email.trim()}
        onValue={setPhone}
      />
    </>
  );
}
