import { communityTeamWriters, listCommunities, postAsChoices, recentNewOwners, FEED_PAGE_SIZE, feedView, type FeedSort, aboutStats, getPortalSettings, accountTimeZone, canManage, listGroupCourses, canRemoveMembers, listBlockedMembers, eventInputValue, eventDates, EVENT_REPEAT_LABELS, EVENT_REPEATS, repeatLabel, getCommunity, listCommunityEvents, portalTarget, listCommunityRoles, communityTeamCount, listCourses, listJoinRequests, listMembers, listPendingPosts, listPosts, listProducts, listScheduledPosts, productsForCommunity, type CommunityEvent, oneByOne, portalUrl, listInvites, inviteUrl, recentInviteJoins, setPortalScope } from "@asr/core";
import { ArrowLeft, ChevronLeft, ChevronRight, Mail, MessageCircle, Pin } from "lucide-react";
import { ReactionCounts } from "@/components/community/reaction-counts";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { Badge, Card, CardBody, CardHeader, Field, Input, Label, PageHeader, Select, Textarea, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { AddGroupCourse, GROUP_COURSES_HELP, GroupCourseRow } from "../../group-courses";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { SHORT_TIME, zoneTime } from "@/lib/zone-time";
import { PersonAvatar } from "@/components/person-avatar";
import { BlockedMembersCard } from "@/components/blocked-members-card";
import { RemoveMemberButton } from "@/components/remove-member-button";
import { PostImageField } from "./post-image-field";
import { ChangeAuthor, PostAsSelect } from "../post-as";
import { TransferPosts } from "../transfer-posts";
import { NewOwnerPrompt } from "../new-owner-prompt";
import { MediaUrlInput } from "@/components/library-picker";
import { changeAuthorAction, aboutPageAction, addMemberAction, onboardingAction, announceAction, approveJoinAction, approvePostAction, declineJoinAction, declinePostAction, joinSettingsAction, createInviteAction, setInviteOffAction, deleteInviteAction, postApprovalAction, deleteChannelAction, deleteCommunityAction, deleteEventAction, skipEventDateAction, deletePostAction, deleteScheduledAction, linkGroupAction, memberChatAction, memberLinkAction, previewMemberAction, pinAction, pollClosedAction, postScheduledNowAction, publishCommunityAction, productGrantAction, rescheduleAction, saveChannelAction, saveEventAction, setMemberAction, setModeratorAction, teamPostAction, updateCommunityAction } from "../actions";
import { plural } from "@/lib/plural";
import { LinkedText } from "@/components/linked-text";

export const metadata = { title: "Community" };

export default async function CommunityPage({ params, searchParams }: { params: Promise<{ subAccountId: string; communityId: string }>; searchParams: Promise<{ tab?: string; ch?: string; sort?: string; page?: string; transfer_to?: string }> }) {
  const { subAccountId, communityId } = await params;
  const { tab = "feed", ch, sort: sortParam, page: pageParam, transfer_to: transferTo } = await searchParams;
  // Sort and pages, like the portal's feed (docs/COMMUNITY.md "Sorting and older posts").
  const view = feedView(sortParam, pageParam);
  const validId = /^[0-9a-f-]{36}$/i.test(communityId);
  const channelId = ch && /^[0-9a-f-]{36}$/i.test(ch) ? ch : undefined;
  // Loads while the access check runs (RLS applies); after the community, the tab's queries run one by one.
  const loaded = startLoading(
    validId
      ? asUser(async (tx) => {
          const c = await getCommunity(tx, subAccountId, communityId);
          if (!c) return null;
          // Lists (courses to include, share links) stay within the community's own portal (docs/MULTI-PORTAL.md).
          await setPortalScope(tx, c.portalId);
          const settings = tab === "settings";
          const [posts, scheduled, pending, members, requests, courses, grants, products, events, portal, canRemove, blocked, groupCourses, roles, teamCount] = await oneByOne(
            () => tab === "feed" ? listPosts(tx, communityId, channelId, { sort: view.sort, offset: (view.page - 1) * FEED_PAGE_SIZE, limit: FEED_PAGE_SIZE + 1 }) : [],
            () => tab === "feed" ? listScheduledPosts(tx, subAccountId, communityId) : [],
            () => tab === "feed" ? listPendingPosts(tx, subAccountId, communityId) : [],
            () => tab === "members" ? listMembers(tx, communityId) : [],
            () => tab === "members" ? listJoinRequests(tx, subAccountId, communityId) : [],
            () => settings && c.kind === "group" ? listCourses(tx, subAccountId).catch(() => []) : [],
            () => settings ? productsForCommunity(tx, subAccountId, communityId) : [],
            () => settings ? listProducts(tx, subAccountId).catch(() => []) : [],
            () => tab === "events"
              ? oneByOne(() => listCommunityEvents(tx, communityId), () => listCommunityEvents(tx, communityId, "past"), () => accountTimeZone(tx, subAccountId)).then(async ([upcoming, past, tz]) => {
                  // A repeating event's next dates, to skip one (docs/COMMUNITY.md "Repeating events").
                  const dates: Record<string, Awaited<ReturnType<typeof eventDates>>> = {};
                  for (const e of upcoming) if (e.repeat) dates[e.id] = await eventDates(tx, e.id, 8);
                  return { upcoming, past, tz, dates };
                })
              : null,
            () => tab === "members" ? portalTarget(tx, subAccountId, { communityId }) : null,
            () => tab === "members" ? canRemoveMembers(tx, subAccountId) : false,
            () => tab === "members" ? listBlockedMembers(tx, subAccountId) : [],
            () => settings && c.kind === "group" ? listGroupCourses(tx, communityId).catch(() => []) : [],
            () => tab === "members" ? listCommunityRoles(tx, subAccountId, communityId) : [],
            () => tab === "members" ? communityTeamCount(tx, communityId) : 0,
          );
          // The main community: the portal's About page, where signed-out visitors join it (docs/COURSES.md "About page").
          const about = settings && c.kind === "general"
            ? await oneByOne(() => getPortalSettings(tx, subAccountId, c.portalId), () => aboutStats(tx, subAccountId)).then(([p, stats]) => ({ enabled: p.aboutPage, text: p.aboutText, stats, settings: p }))
            : null;
          // Invite links (docs/COURSES.md "Invite links"): the main community and groups without a course.
          const invites = settings && !c.courseId
            ? await oneByOne(() => listInvites(tx, subAccountId, communityId), () => recentInviteJoins(tx, subAccountId, communityId), async () => portalUrl(tx, c.portalId, await requestOrigin())).then(([list, recent, home]) => ({ list, recent, home }))
            : null;
          // Owners and admins: "Post as", "Change author" and "Transfer posts" (docs/COMMUNITY.md "Post as and changing authors").
          const authors = tab === "feed" || settings ? await postAsChoices(tx, subAccountId) : null;
          const transfer = settings && authors
            ? await oneByOne(() => communityTeamWriters(tx, subAccountId), () => listCommunities(tx, subAccountId)).then(([writers, list]) => ({ writers, communities: list.map((x) => ({ id: x.id, name: x.name })) }))
            : null;
          const newOwners = authors && (tab === "feed" || settings) ? await recentNewOwners(tx, subAccountId).catch(() => []) : [];
          return { c, posts, scheduled, pending, members, requests, courses, grants, products, events, canRemove, blocked, groupCourses, roles, teamCount, about, invites, authors, transfer, newOwners, portalProblem: portal?.problem ?? null };
        })
      : Promise.resolve(null),
  );
  const ctx = await requireModule(subAccountId, "community");
  if (!validId) notFound();
  const data = await loaded();
  if (!data) notFound();
  const { c, posts: fetched, scheduled, pending, members, requests, courses, grants, products, events, canRemove, blocked, groupCourses, roles, teamCount, about, invites, authors, transfer, newOwners } = data;
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const manager = canManage(ctx.level);
  // Moderators delete and pin posts: managers plus staff given "Moderate the community".
  const moderator = manager || ctx.permissions.includes("community.moderate");
  const base = `/s/${subAccountId}/learning/community/${communityId}`;
  const chName = Object.fromEntries(c.channels.map((x) => [x.id, x.name]));
  const posts = fetched.slice(0, FEED_PAGE_SIZE);
  const hasMore = fetched.length > FEED_PAGE_SIZE;
  const feedHref = (v: { ch?: string; sort?: FeedSort; page?: number }) =>
    `${base}?tab=feed${v.ch ? `&ch=${v.ch}` : ""}${v.sort && v.sort !== "new" ? `&sort=${v.sort}` : ""}${v.page && v.page > 1 ? `&page=${v.page}` : ""}`;
  const tabs = [["feed", "Feed"], ["events", "Events"], ["members", "Members"], ...(manager ? [["settings", "Settings"]] : [])] as const;

  return (
    <>
      <Link href={`/s/${subAccountId}/learning/community`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" /> Community</Link>
      <PageHeader
        title={c.name}
        description={c.description ?? undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {c.status === "published" ? <Badge tone="success">Live</Badge> : <Badge>Draft — members can't see it yet</Badge>}
            {manager ? (
              <ActionForm action={publishCommunityAction.bind(null, subAccountId, communityId, c.status !== "published")}>
                {c.status === "published" ? (
                  <SubmitButton variant="ghost" size="sm" confirm="Unpublish? Members can't open it until you publish it again.">Unpublish</SubmitButton>
                ) : (
                  <SubmitButton size="sm">Publish</SubmitButton>
                )}
              </ActionForm>
            ) : null}
          </div>
        }
      />
      {newOwners.length ? <NewOwnerPrompt owners={newOwners.map((o) => ({ key: o.membershipId, userId: o.userId, name: o.name }))} settingsHref={`${base}?tab=settings`} /> : null}
      <nav className="mb-6 flex gap-1 border-b border-line">
        {tabs.map(([key, label]) => (
          <Link key={key} href={`${base}?tab=${key}`} className={cn("-mb-px border-b-2 px-3 py-2 text-sm", tab === key ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink")}>{label}</Link>
        ))}
      </nav>

      {tab === "feed" ? (
        <div className="grid gap-6 lg:grid-cols-[180px_minmax(0,1fr)]">
          <nav className="flex gap-1 overflow-x-auto lg:flex-col">
            <Link href={feedHref({ sort: view.sort })} className={cn("rounded-md px-3 py-1.5 text-sm", !channelId ? "bg-brand/10 font-medium text-brand" : "text-muted hover:text-ink")}>All posts</Link>
            {c.channels.map((x) => (
              <Link key={x.id} href={feedHref({ ch: x.id, sort: view.sort })} className={cn("rounded-md px-3 py-1.5 text-sm whitespace-nowrap", channelId === x.id ? "bg-brand/10 font-medium text-brand" : "text-muted hover:text-ink")}># {x.name}</Link>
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
                  <details className="text-sm">
                    <summary className="cursor-pointer text-muted">Post later</summary>
                    <div className="mt-2 space-y-1">
                      <Label htmlFor="publishAt">Post on</Label>
                      <Input id="publishAt" name="publishAt" type="datetime-local" className="w-auto" />
                      <p className="text-xs text-muted">On the account&apos;s clock ({tz}). It goes live then (within a minute). Leave empty to post now.</p>
                    </div>
                  </details>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {manager ? (
                      <label className="flex items-center gap-1.5 text-xs text-muted">
                        <input type="checkbox" name="emailMembers" className="accent-brand" /> Also email it to members{c.status === "published" ? "" : " (once the community is live)"}
                      </label>
                    ) : <span />}
                    <div className="flex flex-wrap items-center gap-2">
                      <PostAsSelect authors={authors} />
                      <SubmitButton size="sm">Post as team</SubmitButton>
                    </div>
                  </div>
                </ActionForm>
              </CardBody>
            </Card>
            {scheduled.length ? (
              <Card>
                <CardHeader title={`Scheduled (${scheduled.length})`} description="Members see these when their time comes." />
                <ul className="divide-y divide-line">
                  {scheduled.map((sp) => (
                    <li key={sp.id} data-scheduled-post className="space-y-2 px-5 py-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                        <Badge tone="brand">{zoneTime(sp.publishAt, tz, SHORT_TIME)}</Badge>
                        <span>in # {chName[sp.channelId]}</span>
                        <span>· by {sp.authorName}</span>
                        {sp.pollOptions ? <span>· with a poll</span> : null}
                      </div>
                      {sp.title ? <p className="font-semibold text-ink">{sp.title}</p> : null}
                      <p className="line-clamp-3 text-sm whitespace-pre-wrap text-ink">{sp.body}</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <ActionForm action={rescheduleAction.bind(null, subAccountId, communityId, sp.id)} className="flex items-center gap-1.5">
                          <Input name="publishAt" type="datetime-local" defaultValue={eventInputValue(sp.publishAt, tz)} aria-label="New time" className="h-8 w-auto text-xs" />
                          <SubmitButton variant="secondary" size="sm" className="h-8 text-xs">Move</SubmitButton>
                        </ActionForm>
                        <ActionForm action={postScheduledNowAction.bind(null, subAccountId, communityId, sp.id)}>
                          <SubmitButton variant="ghost" size="sm" className="h-8 text-xs">Post now</SubmitButton>
                        </ActionForm>
                        <ActionForm action={deleteScheduledAction.bind(null, subAccountId, communityId, sp.id)}>
                          <SubmitButton variant="ghost" size="sm" className="h-8 text-xs text-danger" confirm="Delete this scheduled post? It won't go out.">Delete</SubmitButton>
                        </ActionForm>
                        <ChangeAuthor authors={authors} current={sp.authorUserId} action={changeAuthorAction.bind(null, subAccountId, communityId, "scheduled", sp.id, null)} />
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}
            {pending.length ? (
              <Card className="ring-1 ring-amber-300">
                <CardHeader title={`Waiting for approval (${pending.length})`} description={moderator ? "Members' posts show up in the feed once you approve them." : "Admins and moderators approve these."} />
                <ul className="divide-y divide-line">
                  {pending.map((q) => (
                    <li key={q.id} data-pending-post className="space-y-2 px-5 py-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                        <span className="font-medium text-ink">{q.authorName}</span>
                        <span>in # {chName[q.channelId]}</span>
                        <span>· {zoneTime(q.createdAt, tz, SHORT_TIME)}</span>
                      </div>
                      {q.title ? <p className="font-semibold text-ink">{q.title}</p> : null}
                      <p className="text-sm whitespace-pre-wrap text-ink">{q.body}</p>
                      {q.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element -- the member's upload, stored by the server
                        <img src={q.imageUrl} alt="" loading="lazy" className="max-h-72 w-full rounded-md border border-line object-contain" />
                      ) : null}
                      {moderator ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <ActionForm action={approvePostAction.bind(null, subAccountId, communityId, q.id)}>
                            <SubmitButton size="sm" className="h-8 text-xs">Approve</SubmitButton>
                          </ActionForm>
                          <ActionForm action={declinePostAction.bind(null, subAccountId, communityId, q.id)}>
                            <SubmitButton variant="ghost" size="sm" className="h-8 text-xs text-danger" confirm="Decline this post? It's deleted and the member isn't told.">Decline</SubmitButton>
                          </ActionForm>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}
            {posts.length > 1 || view.page > 1 ? (
              <nav aria-label="Sort posts" className="flex items-center justify-end gap-1 text-xs">
                <span className="mr-1 text-muted">Sort</span>
                {(
                  [
                    ["new", "New"],
                    ["active", "Active"],
                    ["top", "Top"],
                  ] as const
                ).map(([id, label]) => (
                  <Link key={id} href={feedHref({ ch: channelId, sort: id })} aria-current={view.sort === id ? "true" : undefined} className={cn("rounded-md px-2.5 py-1", view.sort === id ? "bg-brand/10 font-medium text-brand" : "text-muted hover:text-ink")}>
                    {label}
                  </Link>
                ))}
              </nav>
            ) : null}
            {posts.length === 0 ? <p className="py-6 text-center text-sm text-muted">{view.page > 1 ? <>No more posts. <Link href={feedHref({ ch: channelId, sort: view.sort })} className="text-brand underline">Back to the first page</Link></> : "No posts yet."}</p> : null}
            {posts.map((p) => (
              <Card key={p.id} data-post="" className={cn(p.pinned && "ring-1 ring-brand/30")}>
                <CardBody className="space-y-3">
                  <div className="flex items-center gap-3">
                    <PersonAvatar name={p.authorName} team={p.authorIsTeam} brand="var(--brand)" />
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-1.5 text-sm font-medium text-ink">
                        <span className="truncate">{p.authorName}</span>
                        {p.authorIsTeam ? <Badge tone="brand">Team</Badge> : null}
                      </p>
                      <p className="text-xs text-muted">
                        {zoneTime(p.createdAt, ctx.subAccount.timezone, SHORT_TIME)} · # {chName[p.channelId]}
                        {view.sort === "active" && p.activeAt.getTime() > p.createdAt.getTime() ? ` · Last comment ${zoneTime(p.activeAt, ctx.subAccount.timezone, SHORT_TIME)}` : ""}
                      </p>
                    </div>
                    {p.pinned ? <span className="inline-flex items-center gap-1 self-start text-xs font-medium text-brand"><Pin className="size-3" /> Pinned</span> : null}
                  </div>
                  {p.title ? <p className="font-semibold text-ink">{p.title}</p> : null}
                  {p.tags.length ? (
                    <p className="flex flex-wrap gap-1.5" aria-label="Tags">
                      {p.tags.map((t) => <span key={t.name} className="rounded-full border border-line px-2 py-0.5 text-xs text-muted" style={t.color ? { color: t.color, borderColor: t.color } : undefined}>#{t.name}</span>)}
                    </p>
                  ) : null}
                  <LinkedText text={p.body} className="text-sm whitespace-pre-wrap break-words text-ink" linkClassName="text-brand underline underline-offset-2 [overflow-wrap:anywhere]" />
                  {p.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- any https image, chosen by the team
                    <img src={p.imageUrl} alt="" loading="lazy" className="max-h-96 w-full rounded-md border border-line object-contain" />
                  ) : null}
                  {p.pollOptions ? <PollResults options={p.pollOptions} counts={p.pollCounts ?? []} closed={Boolean(p.pollClosedAt)} /> : null}
                  <div className="flex items-center gap-4 border-t border-line pt-3 text-xs text-muted">
                    <ReactionCounts reactions={p.reactions} />
                    <Link href={`${base}/p/${p.id}`} className="inline-flex items-center gap-1 hover:text-ink"><MessageCircle className="size-3.5" /> {plural(p.commentCount, "comment")}</Link>
                    {p.broadcastId ? <span className="inline-flex items-center gap-1" title="Emailed to members"><Mail className="size-3.5" /> Emailed</span> : null}
                    {moderator ? (
                      <div className="ml-auto flex items-center gap-1">
                        {p.authorIsTeam ? <ChangeAuthor authors={authors} current={p.authorUserId} action={changeAuthorAction.bind(null, subAccountId, communityId, "post", p.id, null)} /> : null}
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
                          <SubmitButton variant="ghost" size="sm" className="h-6 text-xs text-danger" confirm="Delete this post with its comments? It can't be undone.">Delete</SubmitButton>
                        </ActionForm>
                      </div>
                    ) : null}
                  </div>
                </CardBody>
              </Card>
            ))}
            {view.page > 1 || hasMore ? (
              <nav aria-label="Pages" className="flex items-center justify-between gap-3 text-sm">
                {view.page > 1 ? (
                  <Link href={feedHref({ ch: channelId, sort: view.sort, page: view.page - 1 })} className="inline-flex items-center gap-1 text-muted hover:text-ink">
                    <ChevronLeft className="size-4" aria-hidden="true" /> {view.sort === "new" ? "Newer posts" : "Previous"}
                  </Link>
                ) : (
                  <span />
                )}
                <span className="text-xs text-muted">Page {view.page}</span>
                {hasMore ? (
                  <Link href={feedHref({ ch: channelId, sort: view.sort, page: view.page + 1 })} className="inline-flex items-center gap-1 text-muted hover:text-ink">
                    {view.sort === "new" ? "Older posts" : "More posts"} <ChevronRight className="size-4" aria-hidden="true" />
                  </Link>
                ) : (
                  <span />
                )}
              </nav>
            ) : null}
          </div>
        </div>
      ) : null}

      {tab === "events" && events ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
          <div className="space-y-4">
            {events.upcoming.length === 0 ? <Card><CardBody><p className="text-sm text-muted">No upcoming events. Add a live call, a Q&amp;A or a meet-up; members who can open this {c.kind === "general" ? "community" : "group"} see it on the portal&apos;s Calendar tab.</p></CardBody></Card> : null}
            {events.upcoming.map((e) => <EventCard key={e.id} subAccountId={subAccountId} communityId={communityId} event={e} tz={events.tz} canEdit={manager} dates={events.dates[e.id]} />)}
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
          <div className="min-w-0 space-y-4">
          {requests.length ? (
            <Card className="ring-1 ring-amber-300">
              <CardHeader title={`Asking to join (${requests.length})`} description={moderator ? "Approve to add them to this group." : "Admins and moderators approve these."} />
              <ul className="divide-y divide-line">
                {requests.map((r) => (
                  <li key={r.id} data-join-request className="space-y-2 px-5 py-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                      <Link href={`/s/${subAccountId}/contacts/${r.contactId}`} className="font-medium text-ink hover:underline">{r.name}</Link>
                      {r.email ? <span>{r.email}</span> : null}
                      <span>· {zoneTime(r.createdAt, tz, SHORT_TIME)}</span>
                    </div>
                    {r.questions.length ? (
                      <dl className="space-y-1 text-sm">
                        {r.questions.map((q, i) => (
                          <div key={i}><dt className="text-xs text-muted">{q}</dt><dd className="whitespace-pre-wrap text-ink">{r.answers[i] ?? ""}</dd></div>
                        ))}
                      </dl>
                    ) : null}
                    {moderator ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <ActionForm action={approveJoinAction.bind(null, subAccountId, communityId, r.id)}><SubmitButton size="sm" className="h-8 text-xs">Approve</SubmitButton></ActionForm>
                        <ActionForm action={declineJoinAction.bind(null, subAccountId, communityId, r.id)}><SubmitButton variant="ghost" size="sm" className="h-8 text-xs text-danger" confirm="Decline this request? They can ask again.">Decline</SubmitButton></ActionForm>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
          <div className={table.wrap}>
            <table className={table.table}>
              <thead className={table.head}><tr><th className={table.th}>Member</th><th className={table.th}>Posts</th><th className={table.th}>Joined</th><th className={table.th}><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {members.length === 0 ? <tr><td className={`${table.td} text-muted`} colSpan={4}>No members yet.</td></tr> : null}
                {members.map((m) => (
                  <tr key={m.id} className={table.row}>
                    <td className={table.td}><Link href={`/s/${subAccountId}/contacts/${m.contactId}`} className="font-medium text-ink hover:underline">{m.name}</Link>{m.role ? <Badge tone="brand" className="ml-1.5">{m.role === "admin" ? "Admin" : "Moderator"}</Badge> : null}<p className="text-xs text-muted">{m.email} · {m.invite ? `invite: ${m.invite}` : m.source}{m.status === "removed" ? " · removed" : ""}</p></td>
                    <td className={table.td}>{m.posts}</td>
                    <td className={`${table.td} text-muted`}>{zoneTime(m.joinedAt, ctx.subAccount.timezone, SHORT_TIME)}</td>
                    <td className={`${table.td} text-right`}>
                      <div className="flex flex-wrap items-start justify-end gap-1">
                        {m.status === "active" ? (
                          <form action={previewMemberAction.bind(null, subAccountId, communityId, m.contactId)}>
                            <SubmitButton variant="ghost" size="sm" aria-label={`Preview the portal as ${m.name}`}>Preview</SubmitButton>
                          </form>
                        ) : null}
                        {m.status === "active" && m.email ? (
                          <ActionForm action={memberLinkAction.bind(null, subAccountId, communityId, m.email)}>
                            <SubmitButton variant="ghost" size="sm" aria-label={`Send sign-in link to ${m.name}`}>Send sign-in link</SubmitButton>
                          </ActionForm>
                        ) : null}
                        {moderator && m.status === "active" ? (
                          <ActionForm action={setModeratorAction.bind(null, subAccountId, communityId, m.contactId, !m.role)}>
                            <SubmitButton variant="ghost" size="sm" aria-label={`${m.role ? "Remove" : "Make"} ${m.name} ${m.role ? "as moderator" : "a moderator"}`}>{m.role ? "Remove moderator" : "Make moderator"}</SubmitButton>
                          </ActionForm>
                        ) : null}
                        <ActionForm action={setMemberAction.bind(null, subAccountId, communityId, m.id, m.status === "active" ? "removed" : "active")}><SubmitButton variant="ghost" size="sm">{m.status === "active" ? "Remove" : "Restore"}</SubmitButton></ActionForm>
                        {canRemove && m.status === "active" ? <RemoveMemberButton subAccountId={subAccountId} contactId={m.contactId} name={m.name} back={base} /> : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {teamCount && c.kind === "group" ? (
            <p className="text-xs text-muted" data-testid="team-count-note">
              {`Your team (${teamCount}) can open this group in the portal too, so the portal shows ${plural(members.filter((m) => m.status === "active").length + teamCount, "member")}. Team access isn't listed here.`}
            </p>
          ) : null}
          </div>
          <div className="space-y-6">
            <Card data-testid="community-roles">
              <CardHeader title="Roles" description={`They moderate right in the member portal: pin and delete posts, remove comments, approve what waits and close polls. The account owner is Owner and team members who can moderate the community are Admins of every ${c.kind === "general" ? "group and the main community" : "group"}, without setting anything.`} />
              <CardBody>
                {roles.length ? (
                  <ul className="space-y-2 text-sm">
                    {roles.map((r) => (
                      <li key={r.contactId} className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate"><Link href={`/s/${subAccountId}/contacts/${r.contactId}`} className="font-medium text-ink hover:underline">{r.name}</Link> <span className="text-xs text-muted">{r.role === "admin" ? "Admin" : "Moderator"}{r.team ? " · team" : ""}</span></span>
                        {moderator ? (
                          <ActionForm action={setModeratorAction.bind(null, subAccountId, communityId, r.contactId, false)}>
                            <SubmitButton variant="ghost" size="sm" className="h-7 text-xs" aria-label={`Remove ${r.name} as moderator`}>Remove</SubmitButton>
                          </ActionForm>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">No moderators yet. Use &ldquo;Make moderator&rdquo; next to a member{c.kind === "general" ? "" : " of this group"}.</p>
                )}
              </CardBody>
            </Card>
            {canRemove ? <BlockedMembersCard subAccountId={subAccountId} blocked={blocked} timeZone={tz} back={base} /> : null}
            <Card>
              <CardHeader title="Add a member" />
              <CardBody>
                {data.portalProblem ? <p className="mb-3 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-ink">{data.portalProblem}</p> : null}
                <ActionForm action={addMemberAction.bind(null, subAccountId, communityId)} resetOnSuccess className="space-y-3">
                  <Field label="Email" name="email" type="email" required />
                  <Field label="Name" name="name" hint="optional" />
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" name="invite" defaultChecked className="mt-0.5 size-4" />
                    <span>Send them a sign-in link<span className="block text-xs text-muted">Sent from this account, with a link that works for 7 days.</span></span>
                  </label>
                  <SubmitButton size="sm">Add member</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
            <Card><CardHeader title="Where members sign in" description="Preview in the list shows the portal as that member sees it." /><CardBody><CopyLink url={await asUser(async (tx) => portalUrl(tx, c.portalId, await requestOrigin()))} /></CardBody></Card>
          </div>
        </div>
      ) : null}

      {tab === "settings" && manager ? (
        <div className="grid gap-8 lg:grid-cols-[200px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="hidden lg:block">
          <ul className="sticky top-6 space-y-0.5 text-sm">
            {[
              ["details", "Details"],
              c.kind === "group" ? ["course", "Course"] : ["main", "Main community"],
              ...(c.kind === "group" ? [["courses", "Courses in this group"]] : []),
              ...(c.kind === "general" ? [["about", "About page"], ["onboarding", "Onboarding"]] : []),
              ...(!c.courseId ? [["joining", "Joining"]] : []),
              ["posts", "Posts"],
              ["access", "Who gets access"],
              ["channels", "Channels"],
              ...(transfer ? [["transfer", "Transfer posts"]] : []),
              ...(c.kind === "group" ? [["danger", "Delete group"]] : []),
            ].map(([id, label]) => (
              <li key={id}>
                <a href={`#${id}`} className={cn("block rounded-md px-3 py-1.5 text-muted hover:bg-surface hover:text-ink", id === "danger" && "text-danger hover:text-danger")}>{label}</a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="grid max-w-3xl gap-6">
          <Card className="relative"><span id="details" aria-hidden className="pointer-events-none absolute -top-6" />
            <CardHeader title="Details" />
            <CardBody>
              <ActionForm action={updateCommunityAction.bind(null, subAccountId, communityId)} className="space-y-4">
                <Field label="Name" name="name" defaultValue={c.name} required />
                <div><Label htmlFor="desc">Description</Label><Textarea id="desc" name="description" rows={2} defaultValue={c.description ?? ""} /></div>
                <div>
                  <Label htmlFor="community-cover" hint={c.kind === "general" ? "optional: shown on the About card beside the feed and across the top of the community in the member portal. Recommended 1600 × 900 (16:9); keep the main subject in the middle, as the top banner shows the middle band." : "optional: shown across the top of the group in the member portal. Recommended 1600 × 900 (16:9); keep the main subject in the middle, as the banner shows the middle band."}>Cover image</Label>
                  <MediaUrlInput kind="image" upload="lms_banners" id="community-cover" name="coverImageUrl" defaultValue={c.coverImageUrl ?? ""} placeholder="https://…" preview={{ className: "aspect-video max-w-xs rounded-lg", label: "Current cover image" }} />
                </div>
                <div>
                  <Label htmlFor="community-icon" hint="optional: a square image beside the name in the member portal. 280 × 280 works best.">Icon</Label>
                  <MediaUrlInput kind="image" upload="lms_banners" id="community-icon" name="iconUrl" defaultValue={c.iconUrl ?? ""} placeholder="https://…" preview={{ className: "size-14 rounded-xl", label: "Current icon" }} />
                </div>
                <p className="text-xs text-muted">{c.status === "published" ? "Live: members see it in the portal. Unpublish at the top of the page hides it." : "Draft: members can't see it yet. Click Publish at the top of the page when it's ready."}</p>
                <SubmitButton>Save details</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
          {c.kind === "group" ? (
            <Card className="relative"><span id="course" aria-hidden className="pointer-events-none absolute -top-6" />
              <CardHeader title="Course" description="A course's group comes with the course: buying it gives both, and revoking or cancelling takes both away. Members you add by hand stay." />
              <CardBody>
                <ActionForm action={linkGroupAction.bind(null, subAccountId, communityId)} className="flex flex-wrap items-center gap-2">
                  <Select name="courseId" defaultValue={c.courseId ?? ""} aria-label="Course" className="w-auto max-w-72">
                    <option value="">No course (a standalone group)</option>
                    {courses.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
                  </Select>
                  <SubmitButton variant="secondary" size="sm">Save course link</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
          ) : (
            <Card className="relative"><span id="main" aria-hidden className="pointer-events-none absolute -top-6" />
              <CardHeader title="Main community" description="Everyone with access to any of your courses or groups can open it. It's the first thing members see in the portal." />
              <CardBody>
                <ActionForm action={memberChatAction.bind(null, subAccountId, communityId)} className="space-y-3">
                  <label className="flex items-start gap-2 text-sm text-ink">
                    <input type="checkbox" name="memberChat" defaultChecked={c.memberChat} className="mt-0.5 accent-brand" />
                    <span>Let members message each other<span className="block text-xs text-muted">Members get a Chats tab and a Message button on the Members page. Chats are private between the two members: your team doesn&apos;t see them. Members can block someone, and get an email when a new message waits.</span></span>
                  </label>
                  <SubmitButton variant="secondary" size="sm">Save member chat</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
          )}
          {c.kind === "group" ? (
            <Card className="relative" data-testid="group-courses"><span id="courses" aria-hidden className="pointer-events-none absolute -top-6" />
              <CardHeader title="Courses in this group" description={GROUP_COURSES_HELP} />
              <ul className="divide-y divide-line">
                {groupCourses.length === 0 ? <li className="px-5 py-3 text-sm text-muted">This group doesn&apos;t give any other course yet.</li> : null}
                {groupCourses.map((g) => (
                  <GroupCourseRow key={g.courseId} subAccountId={subAccountId} communityId={communityId} courseId={g.courseId} title={g.courseTitle} hint={g.courseStatus === "published" ? undefined : "Draft: members see it once you publish it"} rule={g.rule} level={g.level} afterDays={g.afterDays} opensOn={g.opensOn} />
                ))}
              </ul>
              <AddGroupCourse subAccountId={subAccountId} communityId={communityId} options={courses.filter((x) => x.id !== c.courseId && !groupCourses.some((g) => g.courseId === x.id)).map((x) => ({ id: x.id, label: x.status === "published" ? x.title : `${x.title} (draft)` }))} />
            </Card>
          ) : null}
          {about ? (
            <Card className="relative" data-testid="about-settings"><span id="about" aria-hidden className="pointer-events-none absolute -top-6" />
              <CardHeader
                title="About page"
                description={`What signed-out visitors see at the portal's address: your cover, logo and text, the member count, your published courses (with prices), groups and upcoming events, and joining below. Last 30 days: ${plural(about.stats.visits, "visit")}, ${plural(about.stats.joins, "join")}, ${plural(about.stats.requests, "request")}.`}
              />
              <CardBody>
                <ActionForm action={aboutPageAction.bind(null, subAccountId, communityId)} className="space-y-3">
                  <label className="flex items-start gap-2 text-sm text-ink">
                    <input type="checkbox" name="aboutPage" defaultChecked={about.enabled} className="mt-0.5 accent-brand" />
                    <span>Show the About page to signed-out visitors<span className="block text-xs text-muted">Off: they see only the sign-in form, as before.</span></span>
                  </label>
                  <div>
                    <Label htmlFor="aboutText">About text (optional, up to 4,000 characters)</Label>
                    <Textarea id="aboutText" name="aboutText" rows={5} maxLength={4000} defaultValue={about.text ?? ""} placeholder="Who it's for, what members get and how it works." />
                  </div>
                  <SubmitButton variant="secondary" size="sm">Save About page</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
          ) : null}
          {about ? (
            <Card className="relative" data-testid="onboarding-settings"><span id="onboarding" aria-hidden className="pointer-events-none absolute -top-6" />
              <CardHeader title="Onboarding" description="What members see when they first sign in to the portal. Members who joined earlier see it once too." />
              <CardBody>
                <ActionForm action={onboardingAction.bind(null, subAccountId, communityId)} className="space-y-4">
                  <label className="flex items-start gap-2 text-sm text-ink">
                    <input type="checkbox" name="welcomePopup" defaultChecked={about.settings.welcomePopup} className="mt-0.5 accent-brand" />
                    <span>Show a welcome pop-up once<span className="block text-xs text-muted">Write {"{first_name}"} to greet each member by name.</span></span>
                  </label>
                  <div>
                    <Label htmlFor="welcomeTitle">Pop-up title (optional)</Label>
                    <Input id="welcomeTitle" name="welcomeTitle" maxLength={120} defaultValue={about.settings.welcomeTitle ?? ""} placeholder="Welcome, {first_name}!" />
                  </div>
                  <div>
                    <Label htmlFor="welcomeText">Pop-up text (optional, up to 2,000 characters)</Label>
                    <Textarea id="welcomeText" name="welcomeText" rows={4} maxLength={2000} defaultValue={about.settings.welcomeText ?? ""} placeholder="Empty: your Branding welcome message." />
                  </div>
                  <div>
                    <Label htmlFor="guidelines">Community guidelines (optional, up to 4,000 characters)</Label>
                    <Textarea id="guidelines" name="guidelines" rows={6} maxLength={4000} defaultValue={about.settings.guidelines ?? ""} placeholder={"Be kind.\nNo selling in posts.\nKeep client details private."} />
                    <p className="mt-1 text-xs text-muted">
                      Members accept them once before they carry on. Changing the text asks everyone to accept again.
                      {about.settings.guidelinesUpdatedAt ? ` Last changed ${about.settings.guidelinesUpdatedAt.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}.` : ""}
                    </p>
                  </div>
                  <label className="flex items-start gap-2 text-sm text-ink">
                    <input type="checkbox" name="checklist" defaultChecked={about.settings.checklist} className="mt-0.5 accent-brand" />
                    <span>Show a first-week checklist<span className="block text-xs text-muted">On the Community tab for 7 days: accept the guidelines, finish their profile, introduce themselves, start their first course and join a live call (when you have courses and events). It goes away once it&apos;s done.</span></span>
                  </label>
                  <SubmitButton variant="secondary" size="sm">Save onboarding</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
          ) : null}
          {!c.courseId ? (
            <Card className="relative"><span id="joining" aria-hidden className="pointer-events-none absolute -top-6" />
              <CardHeader title="Joining" description={c.kind === "general" ? "Who can join from the portal's About page (turn it on above). Removed and blocked people can't join again." : "Members who are signed in to the portal see this group in Groups."} />
              <CardBody>
                <ActionForm action={joinSettingsAction.bind(null, subAccountId, communityId)} className="space-y-3">
                  <div>
                    <Label htmlFor="joinMode">Who can join</Label>
                    <Select id="joinMode" name="joinMode" defaultValue={c.joinMode}>
                      <option value="closed">Only people you add, or who buy it</option>
                      <option value="open">{c.kind === "general" ? "Anyone: they enter their name and email and get a sign-in link" : "Any member: they join with one click"}</option>
                      <option value="request">{c.kind === "general" ? "Anyone can ask; you approve on Members" : "Any member can ask; you approve"}</option>
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="joinQuestions">Questions when they ask (optional, one per line, up to 3)</Label>
                    <Textarea id="joinQuestions" name="joinQuestions" rows={3} defaultValue={c.joinQuestions.join("\n")} placeholder={"What do you want to get out of this group?"} />
                  </div>
                  <SubmitButton variant="secondary" size="sm">Save joining</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
          ) : null}
          {invites ? (
            <Card className="relative" data-testid="invite-links"><span id="invites" aria-hidden className="pointer-events-none absolute -top-6" />
              <CardHeader
                title="Invite links"
                description={`Anyone with a link joins ${c.kind === "general" ? "the community" : "this group"}, even when joining is closed: new people enter their name and email and get a sign-in link, members join with one click. Removed and blocked people can't join with a link.`}
              />
              <ul className="divide-y divide-line border-t border-line">
                {invites.list.length === 0 ? <li className="px-5 py-3 text-sm text-muted">No invite links yet.</li> : null}
                {invites.list.map((i) => (
                  <li key={i.id} className="space-y-2 px-5 py-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{i.label ?? "Invite link"}</span>
                      {i.state === "ok" ? <Badge tone="success">Works</Badge> : <Badge>{i.state === "off" ? "Off" : i.state === "expired" ? "Ended" : "Used up"}</Badge>}
                      <span className="text-xs text-muted">
                        {i.maxUses ? `${i.uses} of ${i.maxUses} used` : plural(i.uses, "join")}
                        {i.expiresAt ? ` · ${i.state === "expired" ? "ended" : "works until"} ${zoneTime(i.expiresAt, tz, { dateStyle: "medium" })}` : ""}
                      </span>
                      <div className="ml-auto flex items-center gap-1">
                        <ActionForm action={setInviteOffAction.bind(null, subAccountId, communityId, i.id, i.state !== "off")}>
                          <SubmitButton variant="ghost" size="sm">{i.state === "off" ? "Turn on" : "Turn off"}</SubmitButton>
                        </ActionForm>
                        <ActionForm action={deleteInviteAction.bind(null, subAccountId, communityId, i.id)}>
                          <SubmitButton variant="ghost" size="sm" className="text-danger" aria-label={`Delete ${i.label ?? "invite link"}`} confirm="Delete this invite link? People who have it can't join with it any more.">Delete</SubmitButton>
                        </ActionForm>
                      </div>
                    </div>
                    {invites.recent[i.id]?.length ? <p className="text-xs text-muted">Latest: {invites.recent[i.id]!.join(", ")}</p> : null}
                    {i.state === "ok" ? <CopyLink url={inviteUrl(invites.home, i.token)} label={`Invite link: ${i.label ?? "Invite link"}`} qrName={i.label ?? `${c.name} invite`} /> : null}
                  </li>
                ))}
              </ul>
              <CardBody className="border-t border-line">
                <ActionForm action={createInviteAction.bind(null, subAccountId, communityId)} className="grid gap-3 sm:grid-cols-[1fr_auto_auto_auto] sm:items-end">
                  <div>
                    <Label htmlFor="inviteLabel">Name (only you see it)</Label>
                    <Input id="inviteLabel" name="label" maxLength={80} placeholder="Launch webinar" />
                  </div>
                  <div>
                    <Label htmlFor="inviteExpires">Works until (optional)</Label>
                    <Input id="inviteExpires" name="expiresOn" type="date" />
                  </div>
                  <div>
                    <Label htmlFor="inviteMax">Most joins (optional)</Label>
                    <Input id="inviteMax" name="maxUses" type="number" min={1} max={100000} className="w-32" />
                  </div>
                  <SubmitButton variant="secondary" size="sm">Make invite link</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
          ) : null}
          <Card className="relative"><span id="posts" aria-hidden className="pointer-events-none absolute -top-6" />
            <CardHeader title="Posts" />
            <CardBody>
              <ActionForm action={postApprovalAction.bind(null, subAccountId, communityId)} className="space-y-3">
                <label className="flex items-start gap-2 text-sm text-ink">
                  <input type="checkbox" name="postApproval" defaultChecked={c.postApproval} className="mt-0.5 accent-brand" />
                  <span>Check members&apos; posts before they go up<span className="block text-xs text-muted">New posts by members wait under &ldquo;Waiting for approval&rdquo; on the Feed until an admin or moderator approves them. Members see their own waiting posts. Comments and your team&apos;s posts aren&apos;t checked.</span></span>
                </label>
                <SubmitButton variant="secondary" size="sm">Save post approval</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
          <Card className="relative"><span id="access" aria-hidden className="pointer-events-none absolute -top-6" />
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
          <Card className="relative"><span id="channels" aria-hidden className="pointer-events-none absolute -top-6" />
            <CardHeader title="Channels" description="Give a channel an emoji to show before its name (or leave # ). “Team only” channels: only your team starts posts; members can still comment and like." />
            <ul className="divide-y divide-line">
              {c.channels.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center gap-2 px-5 py-2">
                  <ActionForm action={saveChannelAction.bind(null, subAccountId, communityId, x.id)} className="flex flex-1 flex-wrap items-center gap-2">
                    <Input name="emoji" defaultValue={x.emoji ?? ""} aria-label={`Emoji for ${x.name}`} placeholder="#" maxLength={16} className="h-8 w-12 text-center" />
                    <Input name="name" defaultValue={x.name} aria-label="Channel name" className="h-8 max-w-56" />
                    <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" name="teamOnly" defaultChecked={x.teamOnly} className="accent-brand" /> Team only</label>
                    <SubmitButton variant="secondary" size="sm">Save</SubmitButton>
                  </ActionForm>
                  <ActionForm action={deleteChannelAction.bind(null, subAccountId, communityId, x.id)}><SubmitButton variant="ghost" size="sm" className="text-danger" confirm={`Delete the ${x.name} channel and every post in it? This can't be undone.`}>Delete</SubmitButton></ActionForm>
                </li>
              ))}
            </ul>
            <CardBody>
              <ActionForm action={saveChannelAction.bind(null, subAccountId, communityId, null)} resetOnSuccess className="flex flex-wrap items-center gap-2">
                <Input name="emoji" placeholder="#" maxLength={16} aria-label="New channel emoji" className="h-8 w-12 text-center" />
                <Input name="name" placeholder="New channel" required aria-label="New channel name" className="h-8 max-w-56" />
                <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" name="teamOnly" className="accent-brand" /> Team only</label>
                <SubmitButton size="sm">Add channel</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
          {transfer && authors ? (
            <Card className="relative"><span id="transfer" aria-hidden className="pointer-events-none absolute -top-6" />
              <CardHeader title="Transfer posts" description="Move everything one team member wrote (posts, comments and replies, scheduled posts) to someone else on the team, e.g. when the account gets a new owner. Preview the exact counts first." />
              <CardBody>
                <TransferPosts subAccountId={subAccountId} communityId={communityId} team={authors} writers={transfer.writers} communities={transfer.communities} defaultTo={transferTo ?? null} />
              </CardBody>
            </Card>
          ) : null}
          {c.kind === "group" ? (
            <Card className="relative ring-1 ring-danger/20"><span id="danger" aria-hidden className="pointer-events-none absolute -top-6" />
              <CardHeader title="Delete group" description="Removes all posts, comments and members." />
              <CardBody><ActionForm action={deleteCommunityAction.bind(null, subAccountId, communityId)}><SubmitButton variant="danger" size="sm" confirm="Delete this group for good, with its posts, comments and events? It can't be undone.">Delete group</SubmitButton></ActionForm></CardBody>
            </Card>
          ) : null}
        </div>
        </div>
      ) : null}
    </>
  );
}

const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240];

function eventWhen(e: CommunityEvent, tz: string) {
  const f = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: tz });
  // A repeating event: its next date (or its first, once it has ended).
  return `${f.format(e.nextStartsAt ?? e.startsAt)} · ${e.durationMinutes} min`;
}

function EventForm({ action, tz, event, submitLabel }: { action: (state: { error?: string; message?: string } | undefined, form: FormData) => Promise<{ error?: string; message?: string } | undefined>; tz: string; event?: CommunityEvent; submitLabel: string }) {
  const durations = event && !DURATIONS.includes(event.durationMinutes) ? [...DURATIONS, event.durationMinutes].sort((a, b) => a - b) : DURATIONS;
  return (
    // A new event's form empties once it's added, so a second click doesn't add it twice.
    <ActionForm action={action} className="space-y-3" resetOnSuccess={!event}>
      <Field id={`title-${event?.id ?? "new"}`} label="Name" name="title" defaultValue={event?.title ?? ""} required maxLength={200} placeholder="Weekly live Q&A" />
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor={`start-${event?.id ?? "new"}`}>Starts</Label><Input id={`start-${event?.id ?? "new"}`} type="datetime-local" name="startsAt" required defaultValue={event ? eventInputValue(event.startsAt, tz) : ""} /></div>
        <div>
          <Label htmlFor={`dur-${event?.id ?? "new"}`}>Length</Label>
          <Select id={`dur-${event?.id ?? "new"}`} name="durationMinutes" defaultValue={String(event?.durationMinutes ?? 60)}>
            {durations.map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : m % 60 ? `${m / 60} hours` : m === 60 ? "1 hour" : `${m / 60} hours`}</option>)}
          </Select>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`repeat-${event?.id ?? "new"}`}>Repeats</Label>
          <Select id={`repeat-${event?.id ?? "new"}`} name="repeat" defaultValue={event?.repeat ?? ""}>
            <option value="">Doesn&apos;t repeat</option>
            {EVENT_REPEATS.map((r) => <option key={r} value={r}>{EVENT_REPEAT_LABELS[r]}</option>)}
          </Select>
        </div>
        <div>
          <Label htmlFor={`until-${event?.id ?? "new"}`}>Until (optional)</Label>
          <Input id={`until-${event?.id ?? "new"}`} type="date" name="repeatUntil" defaultValue={event?.repeatUntil ?? ""} />
          <p className="mt-1 text-xs text-muted">The last day it can fall on. Leave empty to keep it going.</p>
        </div>
      </div>
      <Field id={`location-${event?.id ?? "new"}`} label="Meeting link or place" name="location" defaultValue={event?.location ?? ""} hint="optional; a Zoom, Meet or webinar link, or an address" maxLength={500} />
      <div><Label htmlFor={`desc-${event?.id ?? "new"}`}>Description</Label><Textarea id={`desc-${event?.id ?? "new"}`} name="description" rows={3} defaultValue={event?.description ?? ""} maxLength={5000} /></div>
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium text-ink">Email members a reminder</legend>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="reminders" value="1d" defaultChecked={event?.reminders.includes("1d") ?? false} className="size-4" /> A day before</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="reminders" value="1h" defaultChecked={event?.reminders.includes("1h") ?? false} className="size-4" /> An hour before</label>
        <p className="text-xs text-muted">Sent from your email to members with access who haven&apos;t turned off announcement emails.</p>
      </fieldset>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="rsvpEnabled" defaultChecked={event?.rsvpEnabled ?? true} className="size-4" /> Members can RSVP (&ldquo;Going&rdquo;)
        <span className="text-xs text-muted">reminders then go only to people going</span>
      </label>
      <SubmitButton>{submitLabel}</SubmitButton>
    </ActionForm>
  );
}

function EventCard({ subAccountId, communityId, event, tz, canEdit, dates }: { subAccountId: string; communityId: string; event: CommunityEvent; tz: string; canEdit: boolean; dates?: { at: Date; date: string; skipped: boolean }[] }) {
  const repeats = repeatLabel(event, tz);
  const day = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: tz });
  return (
    <Card data-event-card={event.title}>
      <CardBody className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-medium text-ink">{event.title}</p>
            <p className="text-xs text-muted">{repeats ? "Next: " : ""}{eventWhen(event, tz)}</p>
            {repeats ? <p data-repeats className="text-xs text-muted">{repeats}</p> : null}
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
        {dates?.length ? (
          <div data-testid="event-dates">
            <p className="text-xs font-medium text-ink">Next dates</p>
            <ul className="mt-1.5 flex flex-wrap gap-1.5">
              {dates.map((d) => (
                <li key={d.date} data-date={d.date} data-skipped={d.skipped ? "" : undefined} className={`inline-flex items-center gap-1 rounded-full py-0.5 pr-1 pl-2.5 text-xs ring-1 ${d.skipped ? "bg-surface text-muted line-through ring-line" : "bg-surface text-ink ring-line-strong"}`}>
                  {day.format(d.at)}
                  {canEdit ? (
                    <ActionForm action={skipEventDateAction.bind(null, subAccountId, communityId, event.id, d.date, !d.skipped)} className="inline">
                      <SubmitButton variant="ghost" size="sm" className="h-6 px-1.5 text-[11px] no-underline" aria-label={`${d.skipped ? "Bring back" : "Skip"} ${day.format(d.at)}`}>{d.skipped ? "Bring back" : "Skip"}</SubmitButton>
                    </ActionForm>
                  ) : null}
                </li>
              ))}
            </ul>
            <p className="mt-1 text-xs text-muted">Skipped days don&apos;t show on the portal and get no reminder emails.</p>
          </div>
        ) : null}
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
