"use client";

import type { ContactQuery } from "@asr/core";
import { useEffect } from "react";
import { writeListContext } from "../list-context";

/** Leaves this list view for the contact page's previous / next and "‹ Contacts" (../list-context.ts). Draws nothing. */
export function RememberList(props: { subAccountId: string; base: string; label: string | null; query: ContactQuery; total: number; offset: number; ids: string[] }) {
  const { subAccountId, ...ctx } = props;
  const sig = JSON.stringify(ctx);
  useEffect(() => {
    writeListContext(subAccountId, JSON.parse(sig));
  }, [subAccountId, sig]);
  return null;
}
