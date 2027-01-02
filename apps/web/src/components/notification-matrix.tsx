import { CHANNEL_LABELS, NOTIFICATION_CHANNELS, NOTIFICATION_GROUPS, NOTIFICATION_TYPES, type NotificationSetting } from "@asr/core";
import { Card } from "@/components/ui";

const COLUMNS = "grid grid-cols-[minmax(0,1fr)_repeat(3,2.75rem)] items-center gap-x-1 px-4 sm:grid-cols-[minmax(0,1fr)_repeat(3,4rem)] sm:px-5";

/**
 * One row per notification type with its three switches (push, email, in the app), grouped (docs/PUSH.md "Notification
 * settings"). Goes inside a form; `readMatrix` (lib/notification-form.ts) reads what was sent.
 */
export function NotificationMatrix({ settings, disabled }: { settings: NotificationSetting[]; disabled?: boolean }) {
  const byType = new Map(settings.map((s) => [s.type, s]));
  // The boxes are uncontrolled: draw them afresh when the saved settings change (a reset, another account).
  const saved = settings.map((s) => NOTIFICATION_CHANNELS.map((c) => (s.channels[c] ? 1 : 0)).join("") + (s.sound === false ? "q" : "")).join("");
  return (
    <fieldset key={saved} disabled={disabled} className="min-w-0 space-y-4">
      <legend className="sr-only">Notifications by type</legend>
      {NOTIFICATION_GROUPS.map((g) => {
        const types = NOTIFICATION_TYPES.filter((t) => t.group === g.key && byType.has(t.key));
        if (!types.length) return null;
        return (
          <Card key={g.key} data-notification-group={g.key}>
            <div className={`${COLUMNS} border-b border-line py-3`}>
              <h3 className="text-sm font-semibold text-ink">{g.label}</h3>
              {NOTIFICATION_CHANNELS.map((c) => (
                <span key={c} aria-hidden className="text-center text-xs font-medium text-muted">
                  {CHANNEL_LABELS[c]}
                </span>
              ))}
            </div>
            <ul className="divide-y divide-line">
              {types.map((t) => {
                const s = byType.get(t.key)!;
                return (
                  <li key={t.key} className={`${COLUMNS} py-3`} data-notification-type={t.key}>
                    <input type="hidden" name="type" value={t.key} />
                    <div className="min-w-0 pr-2">
                      <p className="text-sm font-medium text-ink">{t.label}</p>
                      <p className="mt-0.5 text-xs text-muted">{t.description}</p>
                      {s.varies ? <p className="mt-0.5 text-xs text-muted">Depends on the account until you change it.</p> : null}
                      {s.sound === undefined ? null : (
                        <label className="mt-1 inline-flex min-h-8 cursor-pointer items-center gap-2 text-xs text-ink has-disabled:cursor-default">
                          <input type="checkbox" name={`${t.key}:sound`} defaultChecked={s.sound} aria-label={`${t.label}: sound`} className="size-5 shrink-0 rounded border-line-strong accent-[var(--brand)] sm:size-4" />
                          Play the cha-ching sound in the phone app
                        </label>
                      )}
                    </div>
                    {NOTIFICATION_CHANNELS.map((c) => (
                      <label key={c} className="flex h-10 cursor-pointer items-center justify-center has-disabled:cursor-default">
                        <input
                          type="checkbox"
                          name={`${t.key}:${c}`}
                          defaultChecked={s.channels[c]}
                          aria-label={`${t.label}: ${CHANNEL_LABELS[c]}`}
                          className="size-5 shrink-0 rounded border-line-strong accent-[var(--brand)] sm:size-4"
                        />
                      </label>
                    ))}
                  </li>
                );
              })}
            </ul>
          </Card>
        );
      })}
    </fieldset>
  );
}
