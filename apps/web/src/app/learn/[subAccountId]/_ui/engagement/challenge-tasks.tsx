"use client";

import type { ChallengeTask } from "@asr/core";
import { CheckCircle2, Circle, Lock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { challengeCheckAction, challengeJoinAction } from "./actions";
import { eCard, eGhost, eInput, eMuted, ePrimary } from "./styles";

/** Join or leave a challenge (docs/COMMUNITY.md "Challenges"). */
export function ChallengeJoin({ sub, challengeId, joined, ended }: { sub: string; challengeId: string; joined: boolean; ended: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (ended && !joined) return null;
  const go = (join: boolean) =>
    start(async () => {
      setError(null);
      const r = await challengeJoinAction(sub, challengeId, join);
      if ("error" in r) return setError(r.error ?? null);
      router.refresh();
    });
  return (
    <div>
      {joined ? (
        ended ? null : (
          <button type="button" onClick={() => go(false)} disabled={pending} className={eGhost}>
            Leave the challenge
          </button>
        )
      ) : (
        <button type="button" onClick={() => go(true)} disabled={pending} data-challenge-join className={`${ePrimary} w-full sm:w-auto`}>
          Join the challenge
        </button>
      )}
      {error ? (
        <p role="alert" className="mt-1 text-sm text-[var(--danger)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The challenge's tasks by day; a member ticks the open ones (with an optional short note when the team allows it). */
export function ChallengeTasks({ sub, challengeId, tasks: first, joined, allowNotes }: { sub: string; challengeId: string; tasks: ChallengeTask[]; joined: boolean; allowNotes: boolean }) {
  const router = useRouter();
  const [tasks, setTasks] = useState(first);
  // The page's fresh tasks after router.refresh() replace the ticks shown here.
  const [fromServer, setFromServer] = useState(first);
  if (first !== fromServer) {
    setFromServer(first);
    setTasks(first);
  }
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [, start] = useTransition();
  const toggle = (t: ChallengeTask) =>
    start(async () => {
      setError(null);
      setBusy(t.id);
      const note = allowNotes && !t.done ? (notes[t.id] ?? "").trim() || null : null;
      const r = await challengeCheckAction(sub, challengeId, t.id, !t.done, note);
      setBusy(null);
      if ("error" in r) return setError(r.error ?? null);
      setTasks((all) => all.map((x) => (x.id === t.id ? { ...x, done: !t.done, note: !t.done ? note : null } : x)));
      // "Your progress" and "Everyone's progress" are on the page around this list: load them again.
      router.refresh();
    });
  const days = [...new Set(tasks.map((t) => t.day))].sort((a, b) => a - b);
  return (
    <div className="space-y-3">
      {error ? (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error}
        </p>
      ) : null}
      {days.map((d) => (
        <section key={d} className={`${eCard} p-4`} aria-label={`Day ${d}`}>
          <h3 className="text-base font-bold">Day {d}</h3>
          <ul className="mt-2 space-y-1">
            {tasks
              .filter((t) => t.day === d)
              .map((t) => {
                const can = joined && t.open;
                return (
                  <li key={t.id} data-task={t.id} data-done={t.done ? "true" : "false"}>
                    <div className="flex items-start gap-3">
                      <button
                        type="button"
                        onClick={() => toggle(t)}
                        disabled={!can || busy === t.id}
                        aria-pressed={t.done}
                        aria-label={t.done ? `Mark "${t.title}" not done` : `Mark "${t.title}" done`}
                        className="flex size-11 shrink-0 items-center justify-center rounded-[var(--radius-control,12px)] transition duration-150 hover:bg-[var(--surface-alt)] focus-visible:outline-2 focus-visible:outline-[var(--primary)] disabled:cursor-not-allowed disabled:hover:bg-transparent motion-reduce:transition-none"
                      >
                        {t.done ? (
                          <CheckCircle2 className="size-6 text-[var(--success)]" aria-hidden="true" />
                        ) : t.open ? (
                          <Circle className={`size-6 ${eMuted}`} aria-hidden="true" />
                        ) : (
                          <Lock className={`size-5 ${eMuted}`} aria-hidden="true" />
                        )}
                      </button>
                      <div className="min-w-0 flex-1 py-2.5">
                        <p className={`text-[15px] leading-snug ${t.done ? `line-through ${eMuted}` : ""}`}>{t.title}</p>
                        {t.description ? <p className={`mt-0.5 text-sm leading-relaxed whitespace-pre-wrap ${eMuted}`}>{t.description}</p> : null}
                        {!t.open ? <p className={`mt-0.5 text-[13px] ${eMuted}`}>Opens on day {t.day}</p> : null}
                        {t.done && t.note ? <p className={`mt-1 text-sm ${eMuted}`}>“{t.note}”</p> : null}
                        {allowNotes && can && !t.done ? (
                          <input
                            value={notes[t.id] ?? ""}
                            onChange={(e) => setNotes((n) => ({ ...n, [t.id]: e.target.value }))}
                            maxLength={280}
                            placeholder="Add a short note (optional)"
                            aria-label={`Note for "${t.title}"`}
                            className={`${eInput} mt-2`}
                          />
                        ) : null}
                      </div>
                    </div>
                  </li>
                );
              })}
          </ul>
        </section>
      ))}
    </div>
  );
}
