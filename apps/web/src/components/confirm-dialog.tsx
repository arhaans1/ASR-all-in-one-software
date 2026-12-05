import type { ReactNode } from "react";
import type { ActionState } from "@/lib/actions";
import { FormDialog } from "./form-dialog";
import type { ButtonVariant } from "./ui/button";
import { Field } from "./ui";

/**
 * A small button that asks before running a server action (remove, cancel, pause…). With `typeToConfirm`,
 * the person has to type that name; the server checks it again (archive_agency / archive_sub_account).
 */
export function ConfirmDialog({
  trigger,
  title,
  description,
  action,
  confirmLabel,
  successMessage,
  typeToConfirm,
  triggerVariant = "ghost",
  triggerClassName,
  danger = true,
  children,
}: {
  trigger: ReactNode;
  title: string;
  description?: string;
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  confirmLabel: string;
  successMessage?: string;
  typeToConfirm?: string;
  triggerVariant?: ButtonVariant;
  triggerClassName?: string;
  /** Red confirm button (off for harmless confirmations such as "Resume"). */
  danger?: boolean;
  children?: ReactNode;
}) {
  return (
    <FormDialog
      trigger={trigger}
      triggerVariant={triggerVariant}
      triggerSize="sm"
      triggerClassName={triggerClassName}
      plusIcon={false}
      title={title}
      description={description}
      action={action}
      submitLabel={confirmLabel}
      submitVariant={danger ? "danger" : "primary"}
      successMessage={successMessage}
    >
      {children ?? null}
      {typeToConfirm ? (
        <Field label={`Type “${typeToConfirm}” to confirm`} name="confirm" required autoComplete="off" spellCheck={false} placeholder={typeToConfirm} />
      ) : null}
    </FormDialog>
  );
}
