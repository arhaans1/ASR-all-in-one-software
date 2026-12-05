"use client";

import { useActionFormState } from "@/components/action-form";
import { Checkbox } from "@/components/ui";

/** Shown in "Add contact" only after the phone matched someone: lets the person add a second contact with it. */
export function AddAnyway() {
  const state = useActionFormState();
  if (state?.code !== "duplicate_phone") return null;
  return <Checkbox name="allowDuplicate" label="Add anyway (a second contact with this phone number)" />;
}
