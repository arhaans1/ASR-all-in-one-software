"use client";

import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { Input, Label } from "@/components/ui";

/** The sign-in password, with an eye that shows or hides what was typed. */
export function PasswordField() {
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return (
    <div>
      <Label htmlFor="f-password">Password</Label>
      <div className="relative">
        <Input id="f-password" name="password" type={shown ? "text" : "password"} autoComplete="current-password" autoCapitalize="none" autoCorrect="off" spellCheck={false} required className="pr-10" />
        <button
          type="button"
          onClick={() => setShown(!shown)}
          className="absolute inset-y-0 right-0 grid w-10 place-items-center rounded-r-lg text-muted hover:text-ink"
        >
          <Icon aria-hidden className="size-4" />
          <span className="sr-only">{shown ? "Hide password" : "Show password"}</span>
        </button>
      </div>
    </div>
  );
}
