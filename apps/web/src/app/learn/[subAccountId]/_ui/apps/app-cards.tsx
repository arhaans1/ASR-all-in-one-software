import type { StudentAppCard } from "@asr/core";
import { AppWindow, Lock } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { NamedIcon } from "../icon";
import { eCard, eMuted } from "../engagement/styles";

/** Who an app is for when it's locked: "For Gold members" ("Gold or Platinum" when several tiers open it). */
export const tierLine = (tiers: { name: string }[]) => (tiers.length ? `For ${tiers.map((t) => t.name).join(" or ")} members` : "Locked");

/**
 * The portal's mini apps as cards (docs/COMMUNITY.md "Mini apps"): the Apps page and a course's "Apps for this course".
 * `from` (a course id) brings the member back to that course from the app.
 */
export function AppCards({ base, apps, from }: { base: string; apps: StudentAppCard[]; from?: string }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2" data-app-cards>
      {apps.map((a) => (
        <li key={a.id}>
          <Link
            href={`${base}/apps/${a.slug}${from ? `?course=${from}` : ""}`}
            data-app-card={a.slug}
            className={`${eCard} flex h-full min-h-[88px] items-start gap-3 p-4 transition duration-200 hover:border-[var(--primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] motion-reduce:transition-none`}
          >
            <span className="flex size-11 shrink-0 items-center justify-center rounded-[var(--radius-control,12px)] bg-[var(--primary-soft)] text-xl text-[var(--primary-ink)]">
              <NamedIcon name={a.icon} fallback={<AppWindow className="size-5" aria-hidden="true" />} className="size-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 font-semibold break-words">
                {a.name}
                {a.locked ? <Lock className="size-3.5 shrink-0 text-[var(--muted)]" aria-label="Locked" /> : null}
              </span>
              {a.locked ? <span className={`mt-0.5 block text-[13px] font-medium ${eMuted}`}>{tierLine(a.tiers)}</span> : null}
              {a.description ? <span className={`mt-1 line-clamp-2 block text-sm ${eMuted}`}>{a.description}</span> : null}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
