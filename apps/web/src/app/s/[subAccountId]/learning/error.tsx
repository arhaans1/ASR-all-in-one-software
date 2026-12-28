"use client";

import * as Sentry from "@sentry/nextjs";
import { TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import { Button, EmptyState } from "@/components/ui";

/** The digest a busy database's errors carry (DATABASE_BUSY_DIGEST in @asr/db, which can't be imported in the browser). */
const BUSY = "DATABASE_BUSY";

/**
 * A Courses & Community tab that failed to load: the menu and the area's tabs stay, with a message and a Retry button that
 * asks the server for the tab again. Reports the error to Sentry, as global-error.tsx does.
 */
export default function LearningError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  const [retrying, startRetry] = useTransition();
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);
  const busy = error.digest === BUSY;
  // reset() alone would show the failed result again: the fresh one has to come from the server first.
  const retry = () =>
    startRetry(() => {
      router.refresh();
      reset();
    });
  return (
    <div role="alert" data-testid="learning-error">
      <EmptyState
        icon={TriangleAlert}
        title={busy ? "The app is busy right now" : "This page didn't load"}
        action={<Button onClick={retry} disabled={retrying}>{retrying ? "Retrying…" : "Retry"}</Button>}
      >
        {busy ? "Your courses and members are safe. Please try again in a few seconds." : "Something went wrong while loading it. Nothing was changed. Please try again; if it keeps happening, contact support."}
      </EmptyState>
    </div>
  );
}
