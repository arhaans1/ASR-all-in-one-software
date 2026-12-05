"use client";

import type { ReactNode } from "react";

/** A form's submit button that asks first (members delete their own posts and comments with it). */
export function ConfirmSubmit({ message, className, children }: { message: string; className?: string; children: ReactNode }) {
  return (
    <button type="submit" className={className} onClick={(e) => !confirm(message) && e.preventDefault()}>
      {children}
    </button>
  );
}
