/** An error that is safe to show to the user as-is. */
export class UserFacingError extends Error {
  /** Optional machine-readable reason, so a form can react (e.g. "duplicate_phone" offers Open contact and Merge). */
  readonly code?: string;
  /** What the code is about, when there is one: the id of the contact that has the number. */
  readonly ref?: string;
  constructor(message: string, code?: string, ref?: string) {
    super(message);
    this.name = "UserFacingError";
    this.code = code;
    this.ref = ref;
  }
}

function pgCode(error: unknown): string | undefined {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.cause?.code ?? e?.code;
}

export const isUniqueViolation = (error: unknown) => pgCode(error) === "23505";
export const isPermissionDenied = (error: unknown) => pgCode(error) === "42501";
export const isForeignKeyViolation = (error: unknown) => pgCode(error) === "23503";
/** A foreign key violation of this constraint (e.g. a doc pointed at a Library folder of another account). */
export function isMissingFolder(error: unknown, constraint: string): boolean {
  const e = error as { constraint_name?: string; message?: string; cause?: { constraint_name?: string; message?: string } } | null;
  const name = e?.cause?.constraint_name ?? e?.constraint_name;
  return pgCode(error) === "23503" && (name === constraint || String(e?.cause?.message ?? e?.message ?? "").includes(constraint));
}
/** True when the database error has this SQLSTATE (e.g. "22023" raised by a function's own check). */
export const hasPgCode = (error: unknown, code: string) => pgCode(error) === code;

/** Raised when the team gives course or community access to someone who is blocked (docs/COURSES.md "Remove a member"). */
export const MEMBER_BLOCKED_MESSAGE = "This person is blocked from your courses and community. Unblock them on their contact page first.";
/** The words for a file refused by the account's storage limit (app.storage_guard, migration 1502), or null. */
export function storageLimitMessage(error: unknown): string | null {
  if (pgCode(error) !== "22023") return null;
  const e = error as { message?: string; cause?: { message?: string } };
  const m = [e.cause?.message, e.message].find((x) => x?.startsWith("this account's storage limit"));
  return m ? `${m[0]!.toUpperCase()}${m.slice(1)}.` : null;
}
export const isMemberBlocked = (error: unknown) => pgCode(error) === "P0B01";
