import {
  APP_BRIDGE_GUIDE,
  APP_PLACEMENTS,
  APP_STARTER,
  APP_STATUSES,
  type CommunityApp,
  type CommunityAppRow,
  type listCommunityAppEvents,
  type listCommunityAppState,
  type TierRow,
} from "@asr/core";
import { AppWindow } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { Badge, Card, CardBody, CardHeader, Checkbox, EmptyState, Field, Select, Textarea, table } from "@/components/ui";
import { AppPreview } from "./app-preview";
import { appAction, appStatusAction, deleteAppAction } from "./apps-actions";

const dt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const PLACEMENT_LABEL: Record<(typeof APP_PLACEMENTS)[number], string> = { community: "In the community (Apps)", courses: "Inside courses (Apps for this course)" };
const json = (v: unknown, max = 160) => {
  const s = JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

type State = Awaited<ReturnType<typeof listCommunityAppState>>;
type Events = Awaited<ReturnType<typeof listCommunityAppEvents>>;

/**
 * Engagement → Mini apps (docs/COMMUNITY.md "Mini apps"): the community's small HTML/CSS/JS apps. Members open published
 * ones under Apps and, when placed there, on every course; tiers lock an app to members of that tier or higher. The
 * team sees what members saved and the events their apps sent.
 */
export function AppsTab({
  sub,
  base,
  list,
  open,
  tiers,
  state,
  events,
}: {
  sub: string;
  base: string;
  list: CommunityAppRow[];
  open: CommunityApp | null;
  tiers: TierRow[];
  state: State | null;
  events: Events | null;
}) {
  if (open) {
    return (
      <div className="grid gap-6" data-app-admin={open.id}>
        <Link href={`${base}?tab=apps`} className="text-sm text-brand hover:underline">
          ← All mini apps
        </Link>
        <Card>
          <CardHeader
            title={open.name}
            description={`Status: ${open.status} · version ${open.version} · opens at /apps/${open.slug} in the portal`}
            actions={
              <ActionForm action={appStatusAction.bind(null, sub, open.id)} className="flex items-center gap-2">
                <Select name="status" defaultValue={open.status} aria-label="Status">
                  {APP_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s === "draft" ? "Draft" : s === "published" ? "Published" : "Archived"}
                    </option>
                  ))}
                </Select>
                <SubmitButton size="sm">Set</SubmitButton>
              </ActionForm>
            }
          />
          <CardBody>
            <AppForm sub={sub} app={open} tiers={tiers} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Preview" description="The saved version, as members see it. Nothing is saved and no one is checked in here; use “Preview as member” to try it in the portal." />
          <CardBody>
            <AppPreview
              code={{ html: open.html, css: open.css, js: open.js }}
              boot={{
                app: { id: open.id, slug: open.slug, name: open.name, version: open.version },
                member: { firstName: "Alex" },
                allowedEvents: open.allowedEvents,
                checkinsEnabled: true,
                placement: "community",
              }}
            />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Events" description="What members' apps sent (newest first). Events count toward levels and journey steps that need an app event." />
          {events?.totals.length ? (
            <CardBody>
              <ul className="flex flex-wrap gap-2" data-app-event-totals>
                {events.totals.map((t) => (
                  <li key={t.event}>
                    <Badge tone="neutral">
                      {t.event}: {t.count} from {t.members} {t.members === 1 ? "member" : "members"}
                    </Badge>
                  </li>
                ))}
              </ul>
            </CardBody>
          ) : null}
          {events?.events.length ? (
            <div className="overflow-x-auto">
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>Member</th>
                    <th className={table.th}>Event</th>
                    <th className={table.th}>Details</th>
                    <th className={table.th}>When</th>
                  </tr>
                </thead>
                <tbody>
                  {events.events.map((e) => (
                    <tr key={e.id} className={table.row}>
                      <td className={table.td}>{e.member}</td>
                      <td className={`${table.td} font-mono text-xs`}>{e.event}</td>
                      <td className={`${table.td} max-w-xs font-mono text-xs break-all text-muted`}>{Object.keys(e.payload ?? {}).length ? json(e.payload) : "—"}</td>
                      <td className={`${table.td} whitespace-nowrap text-muted`}>{dt.format(e.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <CardBody>
              <p className="text-sm text-muted">No events yet.</p>
            </CardBody>
          )}
        </Card>
        <Card>
          <CardHeader title="What members saved" description="Each member's own data in this app (16 KB a key, 100 keys each). Only that member's app reads it." />
          {state?.length ? (
            <div className="overflow-x-auto">
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>Member</th>
                    <th className={table.th}>Key</th>
                    <th className={table.th}>Value</th>
                    <th className={table.th}>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {state.map((r) => (
                    <tr key={`${r.contactId}-${r.key}`} className={table.row}>
                      <td className={table.td}>{r.member}</td>
                      <td className={`${table.td} font-mono text-xs`}>{r.key}</td>
                      <td className={`${table.td} max-w-xs font-mono text-xs break-all text-muted`}>{json(r.value)}</td>
                      <td className={`${table.td} whitespace-nowrap text-muted`}>{dt.format(r.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <CardBody>
              <p className="text-sm text-muted">Nothing saved yet.</p>
            </CardBody>
          )}
        </Card>
        <ActionForm action={deleteAppAction.bind(null, sub, open.id)}>
          <SubmitButton variant="ghost" size="sm" confirm={`Delete "${open.name}" with everything members saved in it and its events? To keep them, archive it instead.`}>
            Delete app
          </SubmitButton>
        </ActionForm>
      </div>
    );
  }
  return (
    <div className="grid gap-6">
      {list.length ? (
        <Card>
          <ul className="divide-y divide-line" data-testid="mini-apps">
            {list.map((a) => (
              <li data-click-row="" key={a.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <AppWindow className="size-4 text-brand" aria-hidden="true" />
                <RowLink href={`${base}?tab=apps&app=${a.id}`} className="min-w-0 flex-1 font-medium text-ink hover:text-brand hover:underline">
                  {a.name}
                </RowLink>
                <Badge tone={a.status === "published" ? "success" : "neutral"}>{a.status}</Badge>
                <span className="text-xs text-muted">
                  /apps/{a.slug} · {a.placements.length ? a.placements.join(" & ") : "link only"} · {a.tierIds.length ? `${a.tierIds.length} ${a.tierIds.length === 1 ? "tier" : "tiers"}` : "everyone"} · {a.members} {a.members === 1 ? "member" : "members"} · {a.events} events
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : (
        <EmptyState icon={AppWindow} title="No mini apps yet">
          A mini app is a small page of your own (a habit tracker, a daily check-in, a quiz) that members open in the community or inside a course.
        </EmptyState>
      )}
      <Card>
        <CardHeader title="New mini app" description="Starts as a draft with a working daily check-in you can change. Save, try it in the preview, then publish." />
        <CardBody>
          <AppForm sub={sub} tiers={tiers} />
        </CardBody>
      </Card>
    </div>
  );
}

function AppForm({ sub, app, tiers }: { sub: string; app?: CommunityApp; tiers: TierRow[] }) {
  const id = app?.id ?? "new";
  const code = app ?? { html: APP_STARTER.html, css: APP_STARTER.css, js: APP_STARTER.js, allowedEvents: APP_STARTER.allowedEvents };
  const mono = "font-mono text-xs leading-relaxed";
  return (
    <ActionForm action={appAction.bind(null, sub)} className="grid gap-3 sm:grid-cols-2" data-app-form={id}>
      {app ? <input type="hidden" name="id" value={app.id} /> : null}
      <input type="hidden" name="tiersSent" value="1" />
      <Field label="Name" name="name" required maxLength={80} defaultValue={app?.name ?? ""} placeholder="Daily check-in" id={`app-name-${id}`} />
      <Field label="Address" name="slug" maxLength={60} defaultValue={app?.slug ?? ""} placeholder="made from the name" hint="Members open it at /apps/<address>. Changing it breaks old links." id={`app-slug-${id}`} />
      <Field label="Icon" name="icon" maxLength={40} defaultValue={app?.icon ?? ""} placeholder="calendar-check or ✅" hint="A Lucide icon name or one emoji." id={`app-icon-${id}`} />
      <Field
        label="Allowed events"
        name="allowedEvents"
        maxLength={3100}
        defaultValue={code.allowedEvents.join(", ")}
        placeholder="checkin, habit.done"
        hint='Comma-separated. Add "checkin" to let the app check members in (once a day, wherever they check in).'
        id={`app-events-${id}`}
      />
      <div className="sm:col-span-2">
        <label htmlFor={`app-desc-${id}`} className="mb-1.5 block text-sm font-medium text-ink">
          Description
        </label>
        <Textarea id={`app-desc-${id}`} name="description" rows={2} maxLength={500} defaultValue={app?.description ?? ""} />
      </div>
      <fieldset className="grid gap-2 sm:col-span-2">
        <legend className="mb-1 text-sm font-medium text-ink">Where members find it</legend>
        {APP_PLACEMENTS.map((p) => (
          <Checkbox key={p} name={`placement_${p}`} defaultChecked={app ? app.placements.includes(p) : true} label={PLACEMENT_LABEL[p]} />
        ))}
        <p className="text-xs text-muted">With neither, it opens only from your own links (a menu tab or a post).</p>
      </fieldset>
      <fieldset className="grid gap-2 sm:col-span-2">
        <legend className="mb-1 text-sm font-medium text-ink">Who can open it</legend>
        {tiers.length ? (
          tiers.map((t) => <Checkbox key={t.id} name="tierIds" value={t.id} defaultChecked={app?.tierIds.includes(t.id) ?? false} label={`${t.name} (and higher tiers)`} />)
        ) : (
          <p className="text-sm text-muted">Every member. Add tiers under Tiers to lock apps to paying members.</p>
        )}
        {tiers.length ? <p className="text-xs text-muted">None ticked: every member. Others see it locked, with the tiers that open it.</p> : null}
      </fieldset>
      <div className="sm:col-span-2">
        <label htmlFor={`app-html-${id}`} className="mb-1.5 block text-sm font-medium text-ink">
          HTML
        </label>
        <Textarea id={`app-html-${id}`} name="html" rows={10} maxLength={200000} defaultValue={code.html} spellCheck={false} className={mono} />
      </div>
      <div className="sm:col-span-2">
        <label htmlFor={`app-css-${id}`} className="mb-1.5 block text-sm font-medium text-ink">
          CSS
        </label>
        <Textarea id={`app-css-${id}`} name="css" rows={8} maxLength={100000} defaultValue={code.css} spellCheck={false} className={mono} />
      </div>
      <div className="sm:col-span-2">
        <label htmlFor={`app-js-${id}`} className="mb-1.5 block text-sm font-medium text-ink">
          JavaScript
        </label>
        <Textarea id={`app-js-${id}`} name="js" rows={12} maxLength={200000} defaultValue={code.js} spellCheck={false} className={mono} />
      </div>
      <details className="rounded-lg bg-black/[0.03] p-3 text-sm sm:col-span-2">
        <summary className="cursor-pointer font-medium text-ink">How apps talk to the portal</summary>
        <pre className="mt-2 text-xs leading-relaxed break-words whitespace-pre-wrap text-muted">{APP_BRIDGE_GUIDE}</pre>
      </details>
      <div className="sm:col-span-2">
        <SubmitButton>{app ? "Save" : "Create app"}</SubmitButton>
      </div>
    </ActionForm>
  );
}
