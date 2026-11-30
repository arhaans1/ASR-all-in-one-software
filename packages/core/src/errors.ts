/** An error that is safe to show to the user as-is. */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserFacingError";
  }
}

function pgCode(error: unknown): string | undefined {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.cause?.code ?? e?.code;
}

export const isUniqueViolation = (error: unknown) => pgCode(error) === "23505";
export const isPermissionDenied = (error: unknown) => pgCode(error) === "42501";
export const isForeignKeyViolation = (error: unknown) => pgCode(error) === "23503";
