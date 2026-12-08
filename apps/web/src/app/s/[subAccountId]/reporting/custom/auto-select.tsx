"use client";

import type { ComponentProps } from "react";
import { SelectField } from "@/components/ui";

/** A builder field that redraws the preview as soon as it changes (the form's Preview button does the same without JavaScript). */
export function AutoSelect(props: ComponentProps<typeof SelectField>) {
  return <SelectField {...props} onChange={(e) => e.currentTarget.form?.requestSubmit()} />;
}
