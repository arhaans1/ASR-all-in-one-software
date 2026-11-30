"use client";

import { createContext, startTransition, useActionState, useContext, useEffect, useRef, type ReactNode } from "react";
import type { ActionState } from "@/lib/actions";
import { CopyLink } from "./copy-link";

type Props = {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  children: ReactNode;
  className?: string;
  /** Clear the inputs after a successful submit (e.g. "add contact" forms). */
  resetOnSuccess?: boolean;
  successMessage?: string;
};

const PendingContext = createContext(false);

/**
 * A form wired to a server action, showing its error or success message inline.
 *
 * Submits through onSubmit rather than the `action` prop on purpose: React resets a form after
 * an `action` completes, which would wipe what the user typed when the server returns an error.
 */
export function ActionForm({ action, children, className, resetOnSuccess, successMessage }: Props) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const ref = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok && resetOnSuccess) ref.current?.reset();
  }, [state, resetOnSuccess]);

  return (
    <form
      ref={ref}
      className={className}
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const data = new FormData(event.currentTarget);
        startTransition(() => formAction(data));
      }}
    >
      <PendingContext.Provider value={pending}>{children}</PendingContext.Provider>
      {state?.error ? (
        <p role="alert" className="mt-2 text-sm text-red-600">
          {state.error}
        </p>
      ) : state?.ok && (state.message || successMessage) ? (
        <p role="status" className="mt-2 text-sm text-emerald-700">
          {state.message ?? successMessage}
        </p>
      ) : null}
      {state?.ok && state.link ? (
        <CopyLink url={state.link} note="Send this link to them (e.g. on WhatsApp or email). It works once and expires in 7 days." />
      ) : null}
    </form>
  );
}

const VARIANTS = {
  primary: "bg-brand text-white hover:opacity-90",
  secondary: "border border-line bg-surface text-ink hover:bg-canvas",
  danger: "border border-line bg-surface text-red-600 hover:bg-red-50",
};

export function SubmitButton({
  children,
  className,
  variant = "primary",
  small = false,
}: {
  children: ReactNode;
  className?: string;
  variant?: keyof typeof VARIANTS;
  small?: boolean;
}) {
  const pending = useContext(PendingContext);
  return (
    <button
      type="submit"
      disabled={pending}
      className={`inline-flex items-center justify-center rounded-md font-medium disabled:opacity-60 ${
        small ? "px-2.5 py-1 text-xs" : "px-4 py-2 text-sm"
      } ${VARIANTS[variant]} ${className ?? ""}`}
    >
      {pending ? "Working…" : children}
    </button>
  );
}

/** A <select> that submits its form as soon as the value changes. */
export function AutoSubmitSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  const pending = useContext(PendingContext);
  return <select {...props} disabled={pending || props.disabled} onChange={(e) => e.currentTarget.form?.requestSubmit()} />;
}
