import { clientIntake, clientIntakeSecrets, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "./ai";
import { INTAKE_SECTIONS, intakeProgress, parseIntakeSection, type IntakeAnswers, type IntakeSecretKind } from "./client-intake-form";
import { isPermissionDenied, UserFacingError } from "./errors";

export * from "./client-intake-form";

/**
 * The client's onboarding intake (docs/PROJECTS.md "Onboarding intake"): their answers, saved section by section as they
 * type, and the logins they share. Logins are sealed with APP_ENCRYPTION_KEY here, before they reach the database;
 * only agency staff with onboarding.view_secrets can read them back (readIntakeSecrets).
 */

type Scope = { agencyId: string; subAccountId: string; userId: string };
export type IntakeStatus = "not_started" | "in_progress" | "submitted";

export type ClientIntake = {
  answers: IntakeAnswers;
  status: IntakeStatus;
  completion: number;
  submittedAt: string | null;
  updatedAt: string | null;
  /** Which logins are saved (never the values). */
  secretsSaved: { kind: IntakeSecretKind; updatedAt: string }[];
};

const SECRET_KINDS: IntakeSecretKind[] = ["domain_login", "domain_password", "gateway_login", "gateway_password", "gateway_key_secret"];

/** The intake for a client account (empty if nobody has started it). Nothing for people who can't see it. */
export async function getClientIntake(tx: UserTx, subAccountId: string): Promise<ClientIntake> {
  const [row] = await tx.select().from(clientIntake).where(eq(clientIntake.subAccountId, subAccountId));
  const saved = await tx.execute<{ kind: IntakeSecretKind; updated_at: string | Date }>(sql`select kind, updated_at from app.intake_secrets_saved(${subAccountId}::uuid)`);
  return {
    answers: (row?.answers ?? {}) as IntakeAnswers,
    status: (row?.status ?? "not_started") as IntakeStatus,
    completion: row?.completion ?? 0,
    submittedAt: row?.submittedAt?.toISOString() ?? null,
    updatedAt: row?.updatedAt?.toISOString() ?? null,
    secretsSaved: saved.map((s) => ({ kind: s.kind, updatedAt: new Date(s.updated_at).toISOString() })),
  };
}

async function writeAnswers(tx: UserTx, scope: Scope, answers: IntakeAnswers, submit: boolean) {
  const completion = intakeProgress(answers).percent;
  const values = {
    answers,
    completion,
    updatedBy: scope.userId,
    ...(submit ? { status: "submitted" as const, submittedAt: new Date() } : {}),
  };
  try {
    const [row] = await tx
      .insert(clientIntake)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, status: submit ? "submitted" : "in_progress", ...values })
      .onConflictDoUpdate({
        target: clientIntake.subAccountId,
        // A submitted intake stays submitted when the client corrects an answer later.
        set: { ...values, status: submit ? "submitted" : sql`case when ${clientIntake.status} = 'submitted' then 'submitted' else 'in_progress' end` },
      })
      .returning({ status: clientIntake.status, completion: clientIntake.completion });
    return { status: row!.status as IntakeStatus, completion: row!.completion };
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You can't change this onboarding form.");
    throw error;
  }
}

/** Saves one section's answers (merged over what's saved) and returns the new completion. */
export async function saveIntakeSection(tx: UserTx, scope: Scope, sectionKey: string, values: unknown) {
  if (!INTAKE_SECTIONS.some((s) => s.key === sectionKey)) throw new UserFacingError("Unknown section.");
  const section = parseIntakeSection(sectionKey, values);
  const current = await getClientIntake(tx, scope.subAccountId);
  const answers: IntakeAnswers = { ...current.answers, [sectionKey]: { ...(current.answers[sectionKey] ?? {}), ...section } };
  return { ...(await writeAnswers(tx, scope, answers, false)), answers };
}

/** The client says they're done (they can still change answers afterwards). */
export async function submitIntake(tx: UserTx, scope: Scope) {
  const current = await getClientIntake(tx, scope.subAccountId);
  return writeAnswers(tx, scope, current.answers, true);
}

/** Seals and saves one login (or removes it when empty). The value is never returned. */
export async function saveIntakeSecret(tx: UserTx, subAccountId: string, kind: IntakeSecretKind, value: string | null) {
  if (!SECRET_KINDS.includes(kind)) throw new UserFacingError("Unknown login.");
  const plain = (value ?? "").trim();
  if (plain.length > 500) throw new UserFacingError("That's too long.");
  try {
    await tx.execute(sql`select app.save_intake_secret(${subAccountId}::uuid, ${kind}, ${plain ? encryptSecret(plain) : null})`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You can't change this onboarding form.");
    throw error;
  }
}

/** The shared logins, decrypted: only for agency staff with onboarding.view_secrets (row-level security returns none to anyone else). */
export async function readIntakeSecrets(tx: UserTx, subAccountId: string): Promise<{ kind: IntakeSecretKind; value: string; updatedAt: string }[]> {
  const rows = await tx
    .select({ kind: clientIntakeSecrets.kind, encryptedValue: clientIntakeSecrets.encryptedValue, updatedAt: clientIntakeSecrets.updatedAt })
    .from(clientIntakeSecrets)
    .where(eq(clientIntakeSecrets.subAccountId, subAccountId));
  return rows.map((r) => ({ kind: r.kind as IntakeSecretKind, value: decryptSecret(r.encryptedValue), updatedAt: r.updatedAt.toISOString() }));
}
