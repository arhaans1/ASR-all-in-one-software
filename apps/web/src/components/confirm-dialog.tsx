import type { ReactNode } from "react";
import type { ActionState } from "@/lib/actions";
import { FormDialog } from "./form-dialog";
import type { ButtonSize, ButtonVariant } from "./ui/button";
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
  triggerSize = "sm",
  triggerClassName,
  triggerLabel,
  danger = true,
  onSuccess,
  children,
}: {
  trigger: ReactNode;
  title: string;
  /** What a screen reader says for the trigger, when its text needs more. */
  triggerLabel?: string;
  description?: string;
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  confirmLabel: string;
  successMessage?: string;
  typeToConfirm?: string;
  triggerVariant?: ButtonVariant;
  triggerSize?: ButtonSize;
  triggerClassName?: string;
  /** Red confirm button (off for harmless confirmations such as "Resume"). */
  danger?: boolean;
  onSuccess?: () => void;
  children?: ReactNode;
}) {
  return (
    <FormDialog
      trigger={trigger}
      triggerVariant={triggerVariant}
      triggerSize={triggerSize}
      triggerClassName={triggerClassName}
      triggerLabel={triggerLabel}
      plusIcon={false}
      title={title}
      description={description}
      action={action}
      submitLabel={confirmLabel}
      submitVariant={danger ? "danger" : "primary"}
      successMessage={successMessage}
      onSuccess={onSuccess}
    >
      {children ?? null}
      {typeToConfirm ? (
        <Field label={`Type “${typeToConfirm}” to confirm`} name="confirm" required autoComplete="off" spellCheck={false} placeholder={typeToConfirm} />
      ) : null}
    </FormDialog>
  );
}
