"use client";

import { createContext, startTransition, useActionState, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import type { ActionState } from "@/lib/actions";
import { CopyLink } from "./copy-link";
import { useUnsavedChanges } from "./unsaved-changes";
import { buttonClass, type ButtonSize, type ButtonVariant } from "./ui/button";

type Props = {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  children: ReactNode;
  className?: string;
  /** Clear the inputs after a successful submit (e.g. "add contact" forms). */
  resetOnSuccess?: boolean;
  /** Shown as a toast after success (the action can also return its own `message`). */
  successMessage?: string;
  /** Called after a successful submit, e.g. to close a dialog. */
  onSuccess?: (state: NonNullable<ActionState>) => void;
  /** Asks before leaving the page with edits that weren't saved (docs: components/unsaved-changes.ts). */
  guardUnsaved?: boolean;
};

const PendingContext = createContext(false);
const StateContext = createContext<ActionState>(undefined);

/** The form's last result, for fields that appear only after a particular error (e.g. "Open contact" and "Merge" for a number that's taken). */
export const useActionFormState = () => useContext(StateContext);

/**
 * A form wired to a server action. Errors show inline under the form; success shows a toast.
 *
 * Submits through onSubmit rather than the `action` prop on purpose: React resets a form after
 * an `action` completes, which would wipe what the user typed when the server returns an error.
 */
export function ActionForm({ action, children, className, resetOnSuccess, successMessage, onSuccess, guardUnsaved }: Props) {
  // Typed in since the last successful save (only read when guardUnsaved is on).
  const edited = useRef(false);
  useUnsavedChanges(() => !!guardUnsaved && edited.current);
  // Toast as soon as the server answers, not after the page redraws: the form may not exist then
  // (e.g. "add the first field" replaces the empty state that contained this form).
  // Locked from the click until the action returns: a fast double click arrives before React re-renders
  // (so `pending` is still false), and an action that redirects (e.g. "Create" → the new workflow) never
  // returns, so the form stays locked while the next page loads instead of allowing a second create.
  const busy = useRef(false);
  const [locked, setLocked] = useState(false);
  const [state, formAction, pending] = useActionState(async (prev: ActionState, data: FormData) => {
    let result: ActionState;
    try {
      result = await action(prev, data);
    } catch (error) {
      // A redirect means the next page is on its way: stay locked. Anything else (e.g. offline): unlock.
      if (!String((error as { digest?: unknown })?.digest ?? "").startsWith("NEXT_REDIRECT")) {
        busy.current = false;
        setLocked(false);
      }
      throw error;
    }
    busy.current = false;
    setLocked(false);
    const message = result?.message ?? successMessage;
    if (result?.ok && message && !result.link) toast.success(message);
    return result;
  }, undefined);
  const ref = useRef<HTMLFormElement>(null);
  const lastHandled = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!state?.ok || state.at === lastHandled.current) return;
    lastHandled.current = state.at;
    edited.current = false;
    if (resetOnSuccess) ref.current?.reset();
    onSuccess?.(state);
  }, [state, resetOnSuccess, onSuccess]);

  return (
    <form
      ref={ref}
      className={className}
      onInput={() => (edited.current = true)}
      onChange={() => (edited.current = true)}
      onSubmit={(event) => {
        event.preventDefault();
        if (pending || busy.current) return;
        busy.current = true;
        setLocked(true);
        const data = new FormData(event.currentTarget);
        startTransition(() => formAction(data));
      }}
    >
      <PendingContext.Provider value={pending || locked}>
        <StateContext.Provider value={state}>{children}</StateContext.Provider>
      </PendingContext.Provider>
      {state?.error ? (
        <p role="alert" className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      {state?.ok && state.link ? (
        <CopyLink
          url={state.link}
          note={`${state.message ? `${state.message} ` : ""}Send this link to them (e.g. on WhatsApp or email). It works once and expires in 7 days.`}
        />
      ) : null}
    </form>
  );
}

export function SubmitButton({
  children,
  className,
  variant = "primary",
  size = "md",
  small = false,
  confirm,
  disabled = false,
  "aria-label": ariaLabel,
}: {
  children: ReactNode;
  className?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** @deprecated use size="sm" */
  small?: boolean;
  /** Asks this first (for something hard to undo); declining doesn't submit. */
  confirm?: string;
  /** Can't be used right now (the form still shows). */
  disabled?: boolean;
  /** For a button whose text alone doesn't say what it acts on (e.g. one "Remove" per row). */
  "aria-label"?: string;
}) {
  const pending = useContext(PendingContext);
  return (
    <button
      type="submit"
      disabled={pending || disabled}
      aria-label={ariaLabel}
      onClick={confirm ? (e) => void (window.confirm(confirm) || e.preventDefault()) : undefined}
      className={buttonClass(variant, small ? "sm" : size, className)}
    >
      {pending ? <Loader2 className="animate-spin" /> : null}
      {children}
    </button>
  );
}

/** A <select> that submits its form as soon as the value changes. */
export function AutoSubmitSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  const pending = useContext(PendingContext);
  return <select {...props} disabled={pending || props.disabled} onChange={(e) => e.currentTarget.form?.requestSubmit()} />;
}

export function useFormPending() {
  return useContext(PendingContext);
}
