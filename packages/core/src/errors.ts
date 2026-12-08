/** An error that is safe to show to the user as-is. */
export class UserFacingError extends Error {
  /** Optional machine-readable reason, so a form can react (e.g. "duplicate_phone" shows "Add anyway"). */
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "UserFacingError";
    this.code = code;
  }
}

function pgCode(error: unknown): string | undefined {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.cause?.code ?? e?.code;
}

export const isUniqueViolation = (error: unknown) => pgCode(error) === "23505";
export const isPermissionDenied = (error: unknown) => pgCode(error) === "42501";
export const isForeignKeyViolation = (error: unknown) => pgCode(error) === "23503";
/** True when the database error has this SQLSTATE (e.g. "22023" raised by a function's own check). */
export const hasPgCode = (error: unknown, code: string) => pgCode(error) === code;
