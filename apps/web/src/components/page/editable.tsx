"use client";

import { createContext, useContext, type ElementType, type KeyboardEvent } from "react";
import { cn } from "../ui/cn";

export type FieldPath = (string | number)[];
export type EditApi = { update: (sectionId: string, path: FieldPath, value: unknown) => void };

/** Present only inside the editor; public pages render plain text. */
export const EditContext = createContext<EditApi | null>(null);
export const SectionIdContext = createContext<string>("");

/**
 * Text that becomes click-to-edit inside the editor. Saves on blur; Enter finishes a
 * single-line field. Empty optional fields are saved as null (and hidden on the live page).
 */
export function T({
  value,
  path,
  as: Tag = "span",
  className,
  multiline = false,
  placeholder,
  optional = false,
}: {
  value: string | null;
  path: FieldPath;
  as?: ElementType;
  className?: string;
  multiline?: boolean;
  placeholder?: string;
  optional?: boolean;
}) {
  const edit = useContext(EditContext);
  const sectionId = useContext(SectionIdContext);
  if (!edit) {
    if (!value) return null;
    return <Tag className={cn(className, multiline && "whitespace-pre-line")}>{value}</Tag>;
  }
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Enter" && !multiline) {
      e.preventDefault();
      e.currentTarget.blur();
    }
    if (e.key === "Escape") e.currentTarget.blur();
  };
  return (
    <Tag
      className={cn(
        className,
        multiline && "whitespace-pre-line",
        "cursor-text rounded-sm outline-none hover:outline-2 hover:outline-offset-4 hover:outline-dashed hover:outline-current/30 focus:outline-2 focus:outline-offset-4 focus:outline-solid focus:outline-current/50",
        "empty:before:text-current/40 empty:before:content-[attr(data-placeholder)]",
      )}
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      spellCheck
      data-placeholder={placeholder ?? (optional ? "Add text (optional)" : "Type here")}
      onKeyDown={onKeyDown}
      onBlur={(e: React.FocusEvent<HTMLElement>) => {
        const text = e.currentTarget.innerText.replace(/ /g, " ").trim();
        if (text === (value ?? "")) return;
        edit.update(sectionId, path, text === "" && optional ? null : text);
      }}
    >
      {value ?? ""}
    </Tag>
  );
}

export function useEditing() {
  return useContext(EditContext) !== null;
}
