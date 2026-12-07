import { accountTimeZone, canManage, eventInputValue, getCommunity, listCommunityEvents, listCourses, listMembers, listPosts, listProducts, productsForCommunity, type CommunityEvent, oneByOne } from "@asr/core";
import { ArrowLeft, Heart, Mail, MessageCircle, Pin } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { Badge, Card, CardBody, CardHeader, Field, Input, Label, PageHeader, Select, Textarea, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { SHORT_TIME, zoneTime } from "@/lib/zone-time";
import { PostImageField } from "./post-image-field";
import { addMemberAction, announceAction, deleteChannelAction, deleteCommunityAction, deleteEventAction, deletePostAction, linkGroupAction, memberChatAction, pinAction, pollClosedAction, productGrantAction, saveChannelAction, saveEventAction, setMemberAction, teamPostAction, updateCommunityAction } from "../actions";
import { plural } from "@/lib/plural";

export const metadata = { title: "Community" };

export default async function CommunityPage({ params, searchParams }: { params: Promise<{ subAccountId: string; communityId: string }>; searchParams: Promise<{ tab?: string; ch?: string }> }) {
  const { subAccountId, communityId } = await params;
  const { tab = "feed", ch } = await searchParams;
  const validId = /^[0-9a-f-]{36}$/i.test(communityId);
  const channelId = ch && /^[0-9a-f-]{36}$/i.test(ch) ? ch : undefined;
  // Loads while the access check runs (RLS applies); after the community, the tab's queries run one by one.
  const loaded = startLoading(
    validId
      ? asUser(async (tx) => {
          const c = await getCommunity(tx, subAccountId, communityId);
          if (!c) return null;
          const settings = tab === "settings";
          const [posts, members, courses, grants, products, events] = await oneByOne(
            () => tab === "feed" ? listPosts(tx, communityId, channelId) : [],
            () => tab === "members" ? listMembers(tx, communityId) : [],
            () => settings && c.kind === "group" ? listCourses(tx, subAccountId).catch(() => []) : [],
            () => settings ? productsForCommunity(tx, subAccountId, communityId) : [],
            () => settings ? listProducts(tx, subAccountId).catch(() => []) : [],
            () => tab === "events"
              ? oneByOne(() => listCommunityEvents(tx, communityId), () => listCommunityEvents(tx, communityId, "past"), () => accountTimeZone(tx, subAccountId)).then(([upcoming, past, tz]) => ({ upcoming, past, tz }))
              : null,
          );
          return { c, posts, members, courses, grants, products, events };
        })
      : Promise.resolve(null),
  );
  const ctx = await requireModule(subAccountId, "community");
  if (!validId) notFound();
  const data = await loaded();
  if (!data) notFound();
  const { c, posts, members, courses, grants, products, events } = data;
  const manager = canManage(ctx.level);
  // Moderators delete and pin posts: managers plus staff given "Moderate the community".
  const moderator = manager || ctx.permissions.includes("community.moderate");
  const base = `/s/${subAccountId}/community/${communityId}`;
  const chName = Object.fromEntries(c.channels.map((x) => [x.id, x.name]));
  const tabs = [["feed", "Feed"], ["events", "Events"], ["members", "Members"], ...(manager ? [["settings", "Settings"]] : [])] as const;

  return (
    <>
      <Link href={`/s/${subAccountId}/community`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" /> Community</Link>
      <PageHeader title={c.name} description={c.description ?? undefined} actions={c.status === "published" ? <Badge tone="success">Live</Badge> : <Badge>Draft — members can't see it yet</Badge>} />
      <nav className="mb-6 flex gap-1 border-b border-line">
        {tabs.map(([key, label]) => (
          <Link key={key} href={`${base}?tab=${key}`} className={cn("-mb-px border-b-2 px-3 py-2 text-sm", tab === key ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink")}>{label}</Link>
        ))}
      </nav>

      {tab === "feed" ? (
        <div className="grid gap-6 lg:grid-cols-[180px_minmax(0,1fr)]">
          <nav className="flex gap-1 overflow-x-auto lg:flex-col">
            <Link href={`${base}?tab=feed`} className={cn("rounded-md px-3 py-1.5 text-sm", !channelId ? "bg-brand/10 font-medium text-brand" : "text-muted hover:text-ink")}>All posts</Link>
            {c.channels.map((x) => (
              <Link key={x.id} href={`${base}?tab=feed&ch=${x.id}`} className={cn("rounded-md px-3 py-1.5 text-sm whitespace-nowrap", channelId === x.id ? "bg-brand/10 font-medium text-brand" : "text-muted hover:text-ink")}># {x.name}</Link>
            ))}
          </nav>
          <div className="max-w-2xl space-y-4">
            <Card>
              <CardBody>
                <ActionForm action={teamPostAction.bind(null, subAccountId, communityId)} resetOnSuccess className="space-y-3">
                  <div className="flex gap-2">
                    <Select name="channelId" defaultValue={channelId ?? c.channels[0]?.id} aria-label="Channel" className="w-auto">
                      {c.channels.map((x) => <option key={x.id} value={x.id}># {x.name}</option>)}
                    </Select>
                    <Input name="title" placeholder="Title (optional)" aria-label="Title" />
                  </div>
                  <Textarea name="body" rows={3} required placeholder="Share an update with members…" aria-label="Post" />
                  <PostImageField />
                  <details className="text-sm">
                    <summary className="cursor-pointer text-muted">Add a poll</summary>
                    <div className="mt-2 space-y-1">
                      <Label htmlFor="pollOptions">Poll answers</Label>
                      <Textarea id="pollOptions" name="pollOptions" rows={3} placeholder={"Morning\nEvening\nWeekend"} />
                      <p className="text-xs text-muted">One per line, 2 to 6. Members pick one and see the results. Answers can&apos;t be changed after posting.</p>
                    </div>
                  </details>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {manager ? (
                      <label className="flex items-center gap-1.5 text-xs text-muted">
                        <input type="checkbox" name="emailMembers" className="accent-brand" /> Also email it to members{c.status === "published" ? "" : " (once the community is live)"}
                      </label>
                    ) : <span />}
                    <SubmitButton size="sm">Post as team</SubmitButton>
                  </div>
                </ActionForm>
              </CardBody>
            </Card>
            {posts.length === 0 ? <p className="py-6 text-center text-sm text-muted">No posts yet.</p> : null}
            {posts.map((p) => (
              <Card key={p.id} className={cn(p.pinned && "ring-1 ring-brand/30")}>
                <CardBody className="space-y-2">
                  <div className="flex items-center gap-2 text-xs text-muted">
                    <span className="font-medium text-ink">{p.authorName}</span>
                    {p.authorIsTeam ? <Badge tone="brand">Team</Badge> : null}
                    <span>in # {chName[p.channelId]}</span>
                    <span>· {zoneTime(p.createdAt, ctx.subAccount.timezone, SHORT_TIME)}</span>
                    {p.pinned ? <span className="ml-auto inline-flex items-center gap-1 text-brand"><Pin className="size-3" /> Pinned</span> : null}
                  </div>
                  {p.title ? <p className="font-semibold text-ink">{p.title}</p> : null}
                  <p className="text-sm whitespace-pre-wrap text-ink">{p.body}</p>
                  {p.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- any https image, chosen by the team
                    <img src={p.imageUrl} alt="" loading="lazy" className="max-h-96 w-full rounded-md border border-line object-contain" />
                  ) : null}
                  {p.pollOptions ? <PollResults options={p.pollOptions} counts={p.pollCounts ?? []} closed={Boolean(p.pollClosedAt)} /> : null}
                  <div className="flex items-center gap-4 pt-1 text-xs text-muted">
                    <span className="inline-flex items-center gap-1"><Heart className="size-3.5" /> {p.likeCount}</span>
                    <Link href={`${base}/p/${p.id}`} className="inline-flex items-center gap-1 hover:text-ink"><MessageCircle className="size-3.5" /> {plural(p.commentCount, "comment")}</Link>
                    {p.broadcastId ? <span className="inline-flex items-center gap-1" title="Emailed to members"><Mail className="size-3.5" /> Emailed</span> : null}
                    {moderator ? (
                      <div className="ml-auto flex items-center gap-1">
                        {manager && p.authorIsTeam && !p.broadcastId && c.status === "published" ? (
                          <ActionForm action={announceAction.bind(null, subAccountId, communityId, p.id)}>
                            <SubmitButton variant="ghost" size="sm" className="h-6 text-xs">Email members</SubmitButton>
                          </ActionForm>
                        ) : null}
                        {p.pollOptions ? (
                          <ActionForm action={pollClosedAction.bind(null, subAccountId, communityId, p.id, !p.pollClosedAt)}>
                            <SubmitButton variant="ghost" size="sm" className="h-6 text-xs">{p.pollClosedAt ? "Reopen poll" : "Close poll"}</SubmitButton>
                          </ActionForm>
                        ) : null}
                        <ActionForm action={pinAction.bind(null, subAccountId, communityId, p.id, !p.pinned)}>
                          <SubmitButton variant="ghost" size="sm" className="h-6 text-xs">{p.pinned ? "Unpin" : "Pin"}</SubmitButton>
                        </ActionForm>
                        <ActionForm action={deletePostAction.bind(null, subAccountId, communityId, p.id)}>
                          <SubmitButton variant="ghost" size="sm" className="h-6 text-xs text-danger">Delete</SubmitButton>
                        </ActionForm>
                      </div>
                    ) : null}
                  </div>
                </CardBody>
              </Card>
            ))}
          </div>
        </div>
      ) : null}

      {tab === "events" && events ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
          <div className="space-y-4">
            {events.upcoming.length === 0 ? <Card><CardBody><p className="text-sm text-muted">No upcoming events. Add a live call, a Q&amp;A or a meet-up; members who can open this {c.kind === "general" ? "community" : "group"} see it on the portal&apos;s Calendar tab.</p></CardBody></Card> : null}
            {events.upcoming.map((e) => <EventCard key={e.id} subAccountId={subAccountId} communityId={communityId} event={e} tz={events.tz} canEdit={manager} />)}
            {events.past.length ? (
              <details className="rounded-lg border border-line p-4">
                <summary className="cursor-pointer text-sm font-medium text-ink">Past events ({events.past.length})</summary>
                <ul className="mt-3 space-y-1 text-sm">
                  {events.past.map((e) => <li key={e.id} className="text-muted"><span className="text-ink">{e.title}</span> · {eventWhen(e, events.tz)}</li>)}
                </ul>
              </details>
            ) : null}
          </div>
          {manager ? (
            <Card>
              <CardHeader title="Add an event" description={`Times are on the account's clock (${events.tz}).`} />
              <CardBody><EventForm action={saveEventAction.bind(null, subAccountId, communityId, null)} tz={events.tz} submitLabel="Add event" /></CardBody>
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === "members" ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
          <div className={table.wrap}>
            <table className={table.table}>
              <thead className={table.head}><tr><th className={table.th}>Member</th><th className={table.th}>Posts</th><th className={table.th}>Joined</th><th className={table.th}><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {members.length === 0 ? <tr><td className={`${table.td} text-muted`} colSpan={4}>No members yet.</td></tr> : null}
                {members.map((m) => (
                  <tr key={m.id} className={table.row}>
                    <td className={table.td}><Link href={`/s/${subAccountId}/contacts/${m.contactId}`} className="font-medium text-ink hover:underline">{m.name}</Link><p className="text-xs text-muted">{m.email} · {m.source}{m.status === "removed" ? " · removed" : ""}</p></td>
                    <td className={table.td}>{m.posts}</td>
                    <td className={`${table.td} text-muted`}>{zoneTime(m.joinedAt, ctx.subAccount.timezone, SHORT_TIME)}</td>
                    <td className={`${table.td} text-right`}>
                      <ActionForm action={setMemberAction.bind(null, subAccountId, communityId, m.id, m.status === "active" ? "removed" : "active")}><SubmitButton variant="ghost" size="sm">{m.status === "active" ? "Remove" : "Restore"}</SubmitButton></ActionForm>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="space-y-6">
            <Card>
              <CardHeader title="Add a member" />
              <CardBody>
                <ActionForm action={addMemberAction.bind(null, subAccountId, communityId)} resetOnSuccess className="space-y-3">
                  <Field label="Email" name="email" type="email" required />
                  <Field label="Name" name="name" hint="optional" />
                  <SubmitButton size="sm">Add member</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
            <Card><CardHeader title="Where members sign in" /><CardBody><CopyLink url={`${await requestOrigin()}/learn/${subAccountId}`} /></CardBody></Card>
          </div>
        </div>
      ) : null}

      {tab === "settings" && manager ? (
        <div className="grid max-w-3xl gap-6">
          <Card>
            <CardHeader title="Details" />
            <CardBody>
              <ActionForm action={updateCommunityAction.bind(null, subAccountId, communityId)} className="space-y-4">
                <Field label="Name" name="name" defaultValue={c.name} required />
                <div><Label htmlFor="desc">Description</Label><Textarea id="desc" name="description" rows={2} defaultValue={c.description ?? ""} /></div>
                <div><Label htmlFor="status">Visibility</Label><Select id="status" name="status" defaultValue={c.status}><option value="draft">Draft (hidden from members)</option><option value="published">Live</option></Select></div>
                <SubmitButton>Save</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
          {c.kind === "group" ? (
            <Card>
              <CardHeader title="Course" description="A course's group comes with the course: buying it gives both, and revoking or cancelling takes both away. Members you add by hand stay." />
              <CardBody>
                <ActionForm action={linkGroupAction.bind(null, subAccountId, communityId)} className="flex flex-wrap items-center gap-2">
                  <Select name="courseId" defaultValue={c.courseId ?? ""} aria-label="Course" className="w-auto max-w-72">
                    <option value="">No course (a standalone group)</option>
                    {courses.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
                  </Select>
                  <SubmitButton variant="secondary" size="sm">Save</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
          ) : (
            <Card>
              <CardHeader title="Main community" description="Everyone with access to any of your courses or groups can open it. It's the first thing members see in the portal." />
              <CardBody>
                <ActionForm action={memberChatAction.bind(null, subAccountId, communityId)} className="space-y-3">
                  <label className="flex items-start gap-2 text-sm text-ink">
                    <input type="checkbox" name="memberChat" defaultChecked={c.memberChat} className="mt-0.5 accent-brand" />
                    <span>Let members message each other<span className="block text-xs text-muted">Members get a Chats tab and a Message button on the Members page. Chats are private between the two members: your team doesn&apos;t see them. Members can block someone, and get an email when a new message waits.</span></span>
                  </label>
                  <SubmitButton variant="secondary" size="sm">Save</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
          )}
          <Card>
            <CardHeader
              title="Who gets access"
              description={c.kind === "general" ? "Anyone with access to a course or group gets the main community too. Products can also give it on its own." : "Buying any of these products gives this group. Products that give the group's course give the group too."}
            />
            <ul className="divide-y divide-line">
              {grants.length === 0 ? <li className="px-5 py-3 text-sm text-muted">{c.kind === "general" ? "No products give it on its own." : "No products give this group yet."}</li> : null}
              {grants.map((g) => (
                <li key={g.id} className="flex flex-wrap items-center gap-2 px-5 py-2 text-sm">
                  <span className="font-medium text-ink">{g.name}</span>
                  {g.status === "archived" ? <Badge>Archived</Badge> : null}
                  <span className="text-xs text-muted">{g.via === "course" ? "through the course" : "gives this directly"}</span>
                  {g.via === "direct" ? (
                    <ActionForm action={productGrantAction.bind(null, subAccountId, communityId, g.id)} className="ml-auto">
                      <SubmitButton variant="ghost" size="sm" className="text-danger">Remove</SubmitButton>
                    </ActionForm>
                  ) : null}
                </li>
              ))}
            </ul>
            {products.some((p) => p.status === "active" && !grants.some((g) => g.id === p.id && g.via === "direct")) ? (
              <CardBody>
                <ActionForm action={productGrantAction.bind(null, subAccountId, communityId, null)} className="flex flex-wrap items-center gap-2">
                  <Select name="productId" defaultValue="" aria-label="Product" className="w-auto max-w-72">
                    <option value="" disabled>Pick a product…</option>
                    {products.filter((p) => p.status === "active" && !grants.some((g) => g.id === p.id && g.via === "direct")).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                  <SubmitButton variant="secondary" size="sm">Give access</SubmitButton>
                </ActionForm>
                <p className="mt-2 text-xs text-muted">A product gives one community or group directly (picking it here replaces any other). People who already bought keep what they have. Manage products under <Link href={`/s/${subAccountId}/payments`} className="underline">Payments</Link>.</p>
              </CardBody>
            ) : (
              <CardBody><p className="text-xs text-muted">Add products under <Link href={`/s/${subAccountId}/payments`} className="underline">Payments</Link>.</p></CardBody>
            )}
          </Card>
          <Card>
            <CardHeader title="Channels" description="“Team only” channels: only your team starts posts; members can still comment and like." />
            <ul className="divide-y divide-line">
              {c.channels.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center gap-2 px-5 py-2">
                  <ActionForm action={saveChannelAction.bind(null, subAccountId, communityId, x.id)} className="flex flex-1 flex-wrap items-center gap-2">
                    <Input name="name" defaultValue={x.name} aria-label="Channel name" className="h-8 max-w-56" />
                    <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" name="teamOnly" defaultChecked={x.teamOnly} className="accent-brand" /> Team only</label>
                    <SubmitButton variant="secondary" size="sm">Save</SubmitButton>
                  </ActionForm>
                  <ActionForm action={deleteChannelAction.bind(null, subAccountId, communityId, x.id)}><SubmitButton variant="ghost" size="sm" className="text-danger" confirm={`Delete the ${x.name} channel? Its posts move to the general feed.`}>Delete</SubmitButton></ActionForm>
                </li>
              ))}
            </ul>
            <CardBody>
              <ActionForm action={saveChannelAction.bind(null, subAccountId, communityId, null)} resetOnSuccess className="flex flex-wrap items-center gap-2">
                <Input name="name" placeholder="New channel" required aria-label="New channel name" className="h-8 max-w-56" />
                <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" name="teamOnly" className="accent-brand" /> Team only</label>
                <SubmitButton size="sm">Add channel</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
          {c.kind === "group" ? (
            <Card>
              <CardHeader title="Delete group" description="Removes all posts, comments and members." />
              <CardBody><ActionForm action={deleteCommunityAction.bind(null, subAccountId, communityId)}><SubmitButton variant="danger" size="sm" confirm="Delete this group for good, with its posts, comments and events? It can't be undone.">Delete group</SubmitButton></ActionForm></CardBody>
            </Card>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240];

function eventWhen(e: CommunityEvent, tz: string) {
  const f = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: tz });
  return `${f.format(e.startsAt)} · ${e.durationMinutes} min`;
}

function EventForm({ action, tz, event, submitLabel }: { action: (state: { error?: string; message?: string } | undefined, form: FormData) => Promise<{ error?: string; message?: string } | undefined>; tz: string; event?: CommunityEvent; submitLabel: string }) {
  const durations = event && !DURATIONS.includes(event.durationMinutes) ? [...DURATIONS, event.durationMinutes].sort((a, b) => a - b) : DURATIONS;
  return (
    <ActionForm action={action} className="space-y-3">
      <Field label="Name" name="title" defaultValue={event?.title ?? ""} required maxLength={200} placeholder="Weekly live Q&A" />
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor={`start-${event?.id ?? "new"}`}>Starts</Label><Input id={`start-${event?.id ?? "new"}`} type="datetime-local" name="startsAt" required defaultValue={event ? eventInputValue(event.startsAt, tz) : ""} /></div>
        <div>
          <Label htmlFor={`dur-${event?.id ?? "new"}`}>Length</Label>
          <Select id={`dur-${event?.id ?? "new"}`} name="durationMinutes" defaultValue={String(event?.durationMinutes ?? 60)}>
            {durations.map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : m % 60 ? `${m / 60} hours` : m === 60 ? "1 hour" : `${m / 60} hours`}</option>)}
          </Select>
        </div>
      </div>
      <Field label="Meeting link or place" name="location" defaultValue={event?.location ?? ""} hint="optional; a Zoom, Meet or webinar link, or an address" maxLength={500} />
      <div><Label htmlFor={`desc-${event?.id ?? "new"}`}>Description</Label><Textarea id={`desc-${event?.id ?? "new"}`} name="description" rows={3} defaultValue={event?.description ?? ""} maxLength={5000} /></div>
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium text-ink">Email members a reminder</legend>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="reminders" value="1d" defaultChecked={event?.reminders.includes("1d") ?? false} className="size-4" /> A day before</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="reminders" value="1h" defaultChecked={event?.reminders.includes("1h") ?? false} className="size-4" /> An hour before</label>
        <p className="text-xs text-muted">Sent from your email to members with access who haven&apos;t turned off announcement emails.</p>
      </fieldset>
      <SubmitButton>{submitLabel}</SubmitButton>
    </ActionForm>
  );
}

function EventCard({ subAccountId, communityId, event, tz, canEdit }: { subAccountId: string; communityId: string; event: CommunityEvent; tz: string; canEdit: boolean }) {
  return (
    <Card>
      <CardBody className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-medium text-ink">{event.title}</p>
            <p className="text-xs text-muted">{eventWhen(event, tz)}</p>
            {event.reminders.length ? <p className="text-xs text-muted">Reminder emails: {event.reminders.map((r) => (r === "1d" ? "a day before" : "an hour before")).join(" and ")}</p> : null}
          </div>
          {canEdit ? (
            <ActionForm action={deleteEventAction.bind(null, subAccountId, communityId, event.id)}>
              <SubmitButton variant="ghost" size="sm" confirm={`Delete the event "${event.title}"?`}>Delete</SubmitButton>
            </ActionForm>
          ) : null}
        </div>
        {event.location ? <p className="text-sm break-all text-muted">{event.location}</p> : null}
        {event.description ? <p className="text-sm whitespace-pre-wrap text-ink">{event.description}</p> : null}
        {canEdit ? (
          <details>
            <summary className="cursor-pointer text-sm text-brand">Edit</summary>
            <div className="mt-3"><EventForm action={saveEventAction.bind(null, subAccountId, communityId, event.id)} tz={tz} event={event} submitLabel="Save event" /></div>
          </details>
        ) : null}
      </CardBody>
    </Card>
  );
}

/** A poll's results on the team's view of a post. */
function PollResults({ options, counts, closed }: { options: string[]; counts: number[]; closed: boolean }) {
  const total = counts.reduce((a, b) => a + (b ?? 0), 0);
  return (
    <div className="space-y-1.5 rounded-md border border-line p-3" role="group" aria-label="Poll results">
      {options.map((o, i) => {
        const n = counts[i] ?? 0;
        const pct = total ? Math.round((n / total) * 100) : 0;
        return (
          <div key={i} className="text-sm">
            <div className="flex justify-between gap-2">
              <span className="text-ink">{o}</span>
              <span className="text-muted tabular-nums">{plural(n, "vote")} · {pct}%</span>
            </div>
            <div className="mt-0.5 h-1.5 rounded-full bg-line">
              <div className="h-1.5 rounded-full bg-brand" style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
      <p className="text-xs text-muted">{plural(total, "vote")}{closed ? " · Closed" : ""}</p>
    </div>
  );
}
