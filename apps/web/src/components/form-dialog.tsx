"use client";

import { Plus } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ActionState } from "@/lib/actions";
import { ActionForm, SubmitButton } from "./action-form";
import { buttonClass, type ButtonSize, type ButtonVariant } from "./ui/button";
import { Dialog, Sheet } from "./ui/overlay";

/** What's filled in, to tell whether anything changed since the form opened. */
const filledIn = (form: HTMLFormElement) => JSON.stringify([...new FormData(form)].map(([k, v]) => [k, typeof v === "string" ? v.trim() : `${v.name} ${v.size}`]));

/** Inside the form, after its fields: gives the dialog a way to ask whether anything was changed since it opened. */
function WatchEdits({ edited }: { edited: { current: () => boolean } }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    const start = filledIn(form);
    edited.current = () => filledIn(form) !== start;
    return () => void (edited.current = () => false);
  }, [edited]);
  return <span ref={ref} hidden />;
}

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
  discardTitle,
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
  /** For forms whose result must stay visible. */
  keepOpenOnSuccess?: boolean;
  wide?: boolean;
  submitVariant?: ButtonVariant;
  /** Runs after a successful submit (the dialog closes too, unless keepOpenOnSuccess or the result has a link to copy). */
  onSuccess?: () => void;
  /** Asks this ("Discard this contact?") before closing a form with something filled in: X, Cancel, Esc, a click outside or Android's Back. */
  discardTitle?: string;
  /** Opened from outside (e.g. a menu item), with no trigger button of its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const open = openProp ?? own;
  const edited = useRef(() => false);
  const [asking, setAsking] = useState(false);
  const setOpen = (next: boolean) => {
    setAsking(false);
    (onOpenChange ?? setOwn)(next);
  };
  const close = () => (discardTitle && edited.current() ? setAsking(true) : setOpen(false));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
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
        onSuccess={(state) => {
          if (!keepOpenOnSuccess && !state.link) setOpen(false);
          onSuccess?.();
        }}
      >
        {children}
        {discardTitle ? <WatchEdits edited={edited} /> : null}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className={buttonClass("secondary")} onClick={close}>
            {keepOpenOnSuccess ? "Done" : "Cancel"}
          </button>
          <SubmitButton variant={submitVariant}>{submitLabel}</SubmitButton>
        </div>
      </ActionForm>
      {discardTitle ? (
        <Dialog over open={asking} onOpenChange={setAsking} title={discardTitle} description="What you filled in won't be saved.">
          <div className="flex justify-end gap-2">
            <button type="button" className={buttonClass("secondary")} onClick={() => setAsking(false)}>
              Keep editing
            </button>
            <button type="button" className={buttonClass("danger")} onClick={() => setOpen(false)}>
              Discard
            </button>
          </div>
        </Dialog>
      ) : null}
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
