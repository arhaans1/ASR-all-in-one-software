# Community and courses (member portal)

Members (contacts) use one portal per client account, at `/learn/<sub-account>`, that blends the
community and the courses, Skool-style. This page describes how it fits together.

## Spaces

- **Main community** (`communities.kind = 'general'`): one per client account, made the first time
  it's needed (the first course, an admin opening Community, or a member opening the portal). Its
  channels start as Announcements (team only), General and Wins. **Everyone with access to anything**
  (a published course or a published group) can open it. Products can also grant it directly. It
  can't be deleted or tied to a course; set it to Draft to hide it.
- **Groups** (`kind = 'group'`): any number. A group can belong to a course (`course_id`, at most one
  group per course).

## Courses and their groups

- **Every new course gets its own group** (database trigger `course_group`): same name and cover, one
  "Discussion" channel, published. Renaming the course renames the group unless the team renamed it.
- **Course access drives group access** (trigger `course_group_member` on `course_enrollments`):
  every way of granting or taking away a course (payments, order bumps, refunds with access removal,
  subscriptions and instalments ending, plan changes, automations, the team) goes through the
  enrollment, so the group follows. People the team added to a group by hand (`source = 'manual'`)
  keep it when their course access ends.
- **Linking**: in a group's Settings, pick a course (its current students join) or "No course"
  (members stay). A course without a group gets one from its Settings → Discussion group. Deleting a
  course keeps its group, unlinked.
- **Drafts**: a course's group opens with the course. While the course is a draft, its group doesn't
  show in the portal and doesn't count for signing in or for the main community.

## Locked items

`app.student_space(sub, contact)` returns the main community, every group and every course with
`access`, and for locked ones `offers`: the account's active products that grant it (the course's
products for a course and its group; products granting the group itself), cheapest first, only when
the product's payment provider is connected.

## Database functions (portal, `withService` after the signed session)

`student_space`, `student_communities` (what the member can open), `community_feed` / `community_post`
/ `community_create_post` / `community_add_comment` / `community_toggle_like` / `community_delete_own`
(all gated by `community_is_member`), `ensure_general_community`. Staff use the tables under RLS
(`community` module; admins manage).
