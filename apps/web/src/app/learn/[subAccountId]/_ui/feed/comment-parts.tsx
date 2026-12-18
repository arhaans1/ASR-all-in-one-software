"use client";

import { Flag } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MentionTextarea } from "./mention-textarea";
import { ReportDialog } from "./post-parts";

/** The comment (or reply) text inside an ActionForm, with @mention suggestions; empties when the form resets. */
export function CommentField({ sub, initial = "", ...rest }: { sub: string; initial?: string } & Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange" | "value" | "defaultValue">) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const reset = () => setValue("");
    form.addEventListener("reset", reset);
    return () => form.removeEventListener("reset", reset);
  }, []);
  useEffect(() => {
    // A reply box opens with "@Name ": put the caret after it.
    if (initial && ref.current && document.activeElement === ref.current) ref.current.setSelectionRange(initial.length, initial.length);
  }, [initial]);
  return <MentionTextarea ref={ref} sub={sub} name="body" value={value} onValueChange={setValue} {...rest} />;
}

/** "Report" under someone else's comment (or on a profile). */
export function ReportButton({ sub, target, label = "Report", className = "" }: { sub: string; target: { type: "comment" | "member" | "post"; id: string }; label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} data-report={target.type} aria-label={`Report this ${target.type}`} className={`inline-flex items-center gap-1 hover:underline ${className}`}>
        {target.type === "member" ? <Flag className="size-4" aria-hidden="true" /> : null}
        {label}
      </button>
      {open ? <ReportDialog sub={sub} target={target} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
