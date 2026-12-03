import { canManage, getCommunity, listCourses, listMembers, listPosts, listProducts, productsForCommunity } from "@asr/core";
import { ArrowLeft, Heart, Mail, MessageCircle, Pin } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { Badge, Card, CardBody, CardHeader, Field, Input, Label, PageHeader, Select, Textarea, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { addMemberAction, announceAction, deleteChannelAction, deleteCommunityAction, deletePostAction, linkGroupAction, pinAction, productGrantAction, saveChannelAction, setMemberAction, teamPostAction, updateCommunityAction } from "../actions";

export const metadata = { title: "Community" };
const TIME = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export default async function CommunityPage({ params, searchParams }: { params: Promise<{ subAccountId: string; communityId: string }>; searchParams: Promise<{ tab?: string; ch?: string }> }) {
  const { subAccountId, communityId } = await params;
  const { tab = "feed", ch } = await searchParams;
  const ctx = await requireModule(subAccountId, "community");
  if (!/^[0-9a-f-]{36}$/i.test(communityId)) notFound();
  const channelId = ch && /^[0-9a-f-]{36}$/i.test(ch) ? ch : undefined;
  const data = await asUser(async (tx) => {
    const c = await getCommunity(tx, subAccountId, communityId);
    if (!c) return null;
    return {
      c,
      posts: tab === "feed" ? await listPosts(tx, communityId, channelId) : [],
      members: tab === "members" ? await listMembers(tx, communityId) : [],
      courses: tab === "settings" && c.kind === "group" ? await listCourses(tx, subAccountId).catch(() => []) : [],
      grants: tab === "settings" ? await productsForCommunity(tx, subAccountId, communityId) : [],
      products: tab === "settings" ? await listProducts(tx, subAccountId).catch(() => []) : [],
    };
  });
  if (!data) notFound();
  const { c, posts, members, courses, grants, products } = data;
  const manager = canManage(ctx.level);
  const base = `/s/${subAccountId}/community/${communityId}`;
  const chName = Object.fromEntries(c.channels.map((x) => [x.id, x.name]));
  const tabs = [["feed", "Feed"], ["members", "Members"], ...(manager ? [["settings", "Settings"]] : [])] as const;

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
                    <span>· {TIME.format(p.createdAt)}</span>
                    {p.pinned ? <span className="ml-auto inline-flex items-center gap-1 text-brand"><Pin className="size-3" /> Pinned</span> : null}
                  </div>
                  {p.title ? <p className="font-semibold text-ink">{p.title}</p> : null}
                  <p className="text-sm whitespace-pre-wrap text-ink">{p.body}</p>
                  <div className="flex items-center gap-4 pt-1 text-xs text-muted">
                    <span className="inline-flex items-center gap-1"><Heart className="size-3.5" /> {p.likeCount}</span>
                    <Link href={`${base}/p/${p.id}`} className="inline-flex items-center gap-1 hover:text-ink"><MessageCircle className="size-3.5" /> {p.commentCount} comments</Link>
                    {p.broadcastId ? <span className="inline-flex items-center gap-1" title="Emailed to members"><Mail className="size-3.5" /> Emailed</span> : null}
                    {manager ? (
                      <div className="ml-auto flex items-center gap-1">
                        {p.authorIsTeam && !p.broadcastId && c.status === "published" ? (
                          <ActionForm action={announceAction.bind(null, subAccountId, communityId, p.id)}>
                            <SubmitButton variant="ghost" size="sm" className="h-6 text-xs">Email members</SubmitButton>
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
                    <td className={`${table.td} text-muted`}>{TIME.format(m.joinedAt)}</td>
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
                  <ActionForm action={deleteChannelAction.bind(null, subAccountId, communityId, x.id)}><SubmitButton variant="ghost" size="sm" className="text-danger">Delete</SubmitButton></ActionForm>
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
              <CardBody><ActionForm action={deleteCommunityAction.bind(null, subAccountId, communityId)}><SubmitButton variant="danger" size="sm">Delete group</SubmitButton></ActionForm></CardBody>
            </Card>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
