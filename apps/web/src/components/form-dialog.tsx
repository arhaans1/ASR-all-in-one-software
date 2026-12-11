"use client";

import { Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ActionState } from "@/lib/actions";
import { ActionForm, SubmitButton } from "./action-form";
import { buttonClass, type ButtonSize, type ButtonVariant } from "./ui/button";
import { Dialog, Sheet } from "./ui/overlay";

/** A button that opens a dialog containing a server-action form; closes on success. */
export function FormDialog({
  trigger,
  triggerVariant = "primary",
  triggerSize = "md",
  title,
  description,
  action,
  submitLabel,
  successMessage,
  children,
  keepOpenOnSuccess,
  wide,
  submitVariant = "primary",
  triggerClassName,
  triggerLabel,
  plusIcon = true,
  onSuccess,
  open: openProp,
  onOpenChange,
}: {
  /** The button that opens it; null when something else opens it (`open` / `onOpenChange`). */
  trigger: ReactNode;
  triggerVariant?: ButtonVariant;
  triggerSize?: ButtonSize;
  triggerClassName?: string;
  /** The button's accessible name, for icon-only triggers (e.g. a pencil). */
  triggerLabel?: string;
  /** The "+" on primary triggers (off for buttons that don't create something). */
  plusIcon?: boolean;
  title: string;
  description?: string;
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  submitLabel: string;
  successMessage?: string;
  children: ReactNode;
  /** For forms whose result must stay visible (e.g. an invite link). */
  keepOpenOnSuccess?: boolean;
  wide?: boolean;
  submitVariant?: ButtonVariant;
  /** Runs after a successful submit (the dialog closes too, unless keepOpenOnSuccess). */
  onSuccess?: () => void;
  /** Opened from outside (e.g. a menu item), with no trigger button of its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const open = openProp ?? own;
  const setOpen = onOpenChange ?? setOwn;
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={title}
      description={description}
      wide={wide}
      trigger={
        trigger === null ? undefined : (
          <button type="button" aria-label={triggerLabel} className={buttonClass(triggerVariant, triggerSize, triggerClassName)}>
            {triggerVariant === "primary" && plusIcon ? <Plus /> : null}
            {trigger}
          </button>
        )
      }
    >
      <ActionForm
        action={action}
        className="space-y-4"
        successMessage={successMessage}
        resetOnSuccess={keepOpenOnSuccess}
        onSuccess={
          keepOpenOnSuccess
            ? onSuccess
            : () => {
                setOpen(false);
                onSuccess?.();
              }
        }
      >
        {children}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className={buttonClass("secondary")} onClick={() => setOpen(false)}>
            {keepOpenOnSuccess ? "Done" : "Cancel"}
          </button>
          <SubmitButton variant={submitVariant}>{submitLabel}</SubmitButton>
        </div>
      </ActionForm>
    </Dialog>
  );
}

/** Same as FormDialog but as a right-hand side panel, with a custom trigger element. */
export function FormSheet({
  trigger,
  title,
  description,
  children,
}: {
  trigger: ReactNode;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <Sheet trigger={trigger} title={title} description={description}>
      {children}
    </Sheet>
  );
}
