import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";

// What the sample member can open (docs/COURSES.md "Preview as member"): everything a buyer of the portal's lowest paid
// tier gets, so the feed, channels, journey, rewards, apps and courses show as they will after launch. Read as the
// signed-in team member (RLS), then added for the length of one read in a transaction that is always rolled back
// (withStandInRolledBack). Nothing here is ever committed.

export type SampleAccess = {
  agencyId: string;
  subAccountId: string;
  portalId: string;
  tierId: string | null;
  courseIds: string[];
  communityIds: string[];
};

/** Who the sample member is: their name on the pages. */
export const SAMPLE_MEMBER_NAME = { first: "Sample", last: "Member" };

/**
 * The lowest tier an active product sells (its cheapest product), else the lowest tier; without tiers, the cheapest
 * product that opens a course or group here. Always the main community. If that opens no course, the published ones that
 * nothing sells yet. Null when the person can't see the portal or can't add contacts.
 */
export async function readSampleAccess(tx: UserTx, portalId: string): Promise<SampleAccess | null> {
  const [r] = await tx.execute<{ agency_id: string; sub_account_id: string; tier_id: string | null; course_ids: string[]; community_ids: string[] }>(sql`
    with po as (
      select id, agency_id, sub_account_id from public.portals where id = ${portalId}::uuid and app.has_module(sub_account_id, 'contacts')
    ), live as (
      select c.id from public.courses c join po on po.id = c.portal_id where c.status = 'published'
    ), rooms as (
      select c.id, c.kind from public.communities c join po on po.id = c.portal_id where c.status = 'published'
    ), sold as (
      select p.id, p.amount, p.created_at, p.course_id, p.community_id, a.tier_id
      from public.products p join po on po.sub_account_id = p.sub_account_id
      left join public.product_tier_access a on a.product_id = p.id
      where p.status = 'active'
    ), tier as (
      select t.id from public.community_tiers t join po on po.id = t.portal_id
      order by exists (select 1 from sold s where s.tier_id = t.id) desc, t.rank limit 1
    ), bought as (
      select s.* from sold s
      where case when exists (select 1 from tier) then s.tier_id = (select id from tier)
                 else s.course_id in (select id from live) or s.community_id in (select id from rooms) end
      order by s.amount, s.created_at limit 1
    ), groups as (
      select id from rooms where kind = 'general' or id = (select community_id from bought)
        or id in (select g.community_id from public.community_tier_groups g where g.tier_id = (select id from tier))
    ), opened as (
      select id from live where id = (select course_id from bought)
        or id in (select c.course_id from public.community_tier_courses c where c.tier_id = (select id from tier))
    ), unsold as (
      select id from live
      where not exists (select 1 from opened)
        and not exists (select 1 from public.community_course_access a where a.mode = 'included' and a.community_id in (select id from groups))
        and id not in (select course_id from public.community_tier_courses)
        and id not in (select course_id from sold where course_id is not null)
    )
    select po.agency_id, po.sub_account_id, (select id from tier) as tier_id,
      array(select id::text from opened union select id::text from unsold) as course_ids,
      array(select id::text from groups) as community_ids
    from po`);
  return r ? { agencyId: r.agency_id, subAccountId: r.sub_account_id, portalId, tierId: r.tier_id, courseIds: r.course_ids, communityIds: r.community_ids } : null;
}

const ids = (list: string[]) => sql`(select value::uuid from jsonb_array_elements_text(${JSON.stringify(list)}::jsonb))`;

/**
 * Adds the sample member as a contact with that access and these points and badges. Only ever inside
 * withStandInRolledBack. RLS applies: what the person may not give (a tier, points) is left out, a contact they may
 * not add refuses the whole thing. No "Contact created" automation runs (app.merging).
 */
export async function addSampleMember(tx: UserTx, a: SampleAccess, contactId: string, got: { points: number; badgeIds: string[] }): Promise<void> {
  const own = sql`${a.agencyId}::uuid, ${a.subAccountId}::uuid`;
  const manage = sql`app.can_manage_sub_account(${a.subAccountId}::uuid)`;
  await tx.execute(sql`
    with person as (
      insert into public.contacts (id, agency_id, sub_account_id, first_name, last_name, source)
      values (${contactId}::uuid, ${own}, ${SAMPLE_MEMBER_NAME.first}, ${SAMPLE_MEMBER_NAME.last}, 'preview')
    ), tier as (
      insert into public.community_member_tiers (agency_id, sub_account_id, portal_id, contact_id, tier_id, source)
      select ${own}, ${a.portalId}::uuid, ${contactId}::uuid, ${a.tierId}::uuid, 'manual'
      where ${a.tierId}::uuid is not null and (${manage} or app.can(${a.subAccountId}::uuid, 'courses.edit'))
    ), learning as (
      insert into public.course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
      select ${own}, c.value, ${contactId}::uuid, 'payment' from ${ids(a.courseIds)} c where app.has_module(${a.subAccountId}::uuid, 'courses')
    ), rooms as (
      insert into public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
      select ${own}, c.value, ${contactId}::uuid, 'payment' from ${ids(a.communityIds)} c where app.has_module(${a.subAccountId}::uuid, 'community')
    )
    select set_config('app.merging', 'on', true)`);
  await tx.execute(sql`
    with points as (
      insert into public.community_points_ledger (agency_id, sub_account_id, portal_id, contact_id, rule_key, source_type, points, created_by, day)
      select ${own}, ${a.portalId}::uuid, ${contactId}::uuid, 'manual', 'manual', ${got.points}::int, auth.uid(), current_date
      where ${got.points}::int > 0 and app.has_module(${a.subAccountId}::uuid, 'community') and (${manage} or app.can(${a.subAccountId}::uuid, 'community.moderate'))
    )
    insert into public.community_member_badges (agency_id, sub_account_id, portal_id, badge_id, contact_id)
    select ${own}, ${a.portalId}::uuid, b.value, ${contactId}::uuid from ${ids(got.badgeIds)} b
    where app.has_module(${a.subAccountId}::uuid, 'community') and (${manage} or app.can(${a.subAccountId}::uuid, 'community.moderate'))
    on conflict do nothing`);
}
