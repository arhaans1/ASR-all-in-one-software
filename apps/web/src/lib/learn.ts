import "server-only";
import { verifyStudentToken } from "@asr/core";
import { cookies } from "next/headers";

export const LEARN_COOKIE = "asr_learn";

/** The signed-in student (contact id) for this client's portal, or null. */
export async function currentStudent(subAccountId: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) return null;
  return verifyStudentToken((await cookies()).get(LEARN_COOKIE)?.value, subAccountId);
}
