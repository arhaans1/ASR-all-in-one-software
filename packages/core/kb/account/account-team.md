---
title: Team, roles and permissions
summary: Add people to a client account, choose their role, which modules they can open and which records they see, fine-tune single permissions, keep your own role templates, remove people, and use Log in as to see the app as a team member.
area: team
position: 300
---

The **Team** page lists the people at this client account who can sign in, and lets admins decide exactly what each person can open. Find it under **Manage** › **Settings**, on the **Team** tab. Your agency's own team always has access to the account and doesn't need to be added here.

## Who can use it

- **Admins of the account** (people who can change its settings, such as the Account owner and Account admin roles, and agency staff) can add, change and remove people, and manage roles.
- People with only the **See the team** permission see a read-only list: names, emails and roles. "Only admins can change the team."
- Everyone else doesn't see the Team page.
- **Log in as** needs the **Log in as a team member** permission, which is off until the platform owner switches it on for your agency. See "Log in as" below.

## How access works

Each person's access is made of four parts:

1. **Role**: a set of permissions, such as Account admin or Team member. Picking a role fills in everything else, which you can still adjust.
2. **Modules they can open**: Contacts, Opportunities, Conversations & Broadcasts and so on, named and ordered like the left menu. A module must be on for any of its other permissions to work.
3. **Records they see**: **All records**, or **Only records assigned to them** (their own contacts, deals, conversations and appointments). This applies to admins too.
4. **Exceptions**: single permissions you **Allow** or **Deny** for this one person, on top of their role. Deny always wins.

What they can open is also limited by the account's plan: a module the plan has locked or hidden stays closed whatever their role says.

### Built-in roles

| Role | What it gives |
| --- | --- |
| **Account owner** | Everything in the account, including billing |
| **Account admin** | Everything except billing. Admins can also add people and change settings |
| **Team member** | Only the Dashboard. Modules are added one by one |
| **Client reviewer** | Project Studio (view, comment, approve), social posts to approve, and reports to read. No CRM |

Your agency may also have its own roles (shown as **Agency roles**), and you can make roles for this account (**This account's roles**).

### Permissions you can set

Each module has an "open" permission plus finer ones. For example:

- **Contacts**: Open contacts, Add contacts, Edit contacts, Delete contacts, Import contacts, Export contacts.
- **Opportunities**: Open opportunities, Add deals, Edit and move deals, Delete deals.
- **Conversations & Broadcasts**: Open conversations, Send messages, Assign conversations, Send broadcasts.
- **Calendars**: Open calendars, Book and move appointments, Create and change calendars.
- **Pages, Funnels & Forms**: Open, Edit, Publish, Delete, Custom code on pages (head/body scripts).
- **Automations**: Open, Edit, Turn automations on and off.
- **Payments**: Open payments, Products, proposals and invoices, Refund payments.
- **Settings**: Open settings; Change settings, custom fields and values; Connect integrations and keys; Billing.
- **Users**: See the team; Invite and change team members; Log in as a team member.

Permissions marked as **sensitive** (deleting, exporting, refunds, billing, integrations, managing the team) are off for team members unless you give them. **Custom code on pages (head/body scripts)** is the exception: anyone who can edit pages has it, until you turn it off for their role or for them. A few permissions show a lock: only the platform owner can switch those on for your agency (for example custom domains, unofficial WhatsApp (QR), and Log in as).

## Add someone

1. On **Team**, click **Add user**.
2. Enter their **Name** (optional), **Email** and **Phone number** (both needed). India is picked as the country; choose another if needed. They can sign in with a WhatsApp code sent to it, so make sure it's their own.
3. Pick a **Role**. The list is grouped into **Built in**, **Agency roles** and **This account's roles**, and shows only roles no higher than your own. **Team member** is selected by default.
4. Check **Records they see**.
5. Under **Can open**, tick or untick modules. They're filled in from the role; untick a module to leave it out for this person, or tick one to add it. Some names cover more than one menu item:
   - **Conversations & Broadcasts** opens Conversations and Broadcasts.
   - **Pages, Funnels & Forms** opens All pages, Funnels, Websites and Forms.
   - **Docs & sheets (in Library)** opens docs and sheets, which live in the Library.
   - **Courses** and **Community** share one menu item, Courses & Community, with a tab for each.
   - **Onboarding** and **Project overview** are tabs at the top of the Dashboard.

   There's no tick for **Team Chat** (everyone has it) or for the **Library**: it opens with Onboarding, Project Studio, Pages, Conversations, Automations, Social planner or Meta Ads.
6. Click **Add to team**.

They're on the team straight away, with nothing to accept, and get an email with a link to sign in and the iPhone app. They sign in at the login page or in the app with a code sent to **that email**, with Google, or with a WhatsApp code sent to their phone. If they already use ASR CRM, their existing account is used.

About the phone number:

- For someone new, it becomes their WhatsApp sign-in number.
- Someone who already uses ASR CRM adds the number themselves in **My profile**, so nobody else can sign in as them.
- If another account already signs in with it, they're added without it and you're told so.

### Pending invitations

People invited before this, who never opened their link, are listed under **Pending invitations** with the role, modules and expiry date (or **Link expired**). They don't need the link: signing in with the invited email puts them on the team, unless the link has expired. You can also:

- **Resend**: emails a fresh link (the old one stops working).
- **Copy new link**: makes a fresh link to send yourself. "New link created; the old one no longer works."
- **Cancel invite**: the link stops working. You can invite them again later.

## Chat with your own team

Open **Team Chat** and click **My team**. It's private to the people on your account: your agency's team can't see, read or join anything there.

- **Direct messages:** click anyone in the list to message them. **Call** and **Video** at the top ring them.
- **Channels:** there are none until someone makes one. The account's owner and admins click **+** next to Channels, name it and tick who's in it. Only those people see it. **Manage channels** lets them change names and members, archive a channel or bring it back.
- **Threads and reactions:** point at a message (or tap it on a phone) and click **Reply in thread** or **Add a reaction**.
- **Huddles:** click **Huddle** in a channel to start a live call its members can join, up to 6 at a time.

**In any chat**, on both tabs:

- Point at a message to **React**, **Reply** (quotes it in the chat) or **Reply in thread**. On a phone, press and hold the message, or swipe it right to reply. Tap a quote to go to the original.
- **See who reacted:** click the emoji under a message. **All** and a tab per emoji list everyone who reacted. To take yours back, click your own row (**Tap to remove**).
- **Format text:** under the box (on a phone, tap **Aa** first), click **B**, **I**, **U** or **S** for bold, italic, underline and strikethrough. Select words first to format them. Or press Ctrl+B, Ctrl+I and Ctrl+U (Cmd on a Mac), or type it as in WhatsApp: `*bold*`, `_italic_`, `~strike~`. For underline, type `__underline__`. Notifications and the chat list show plain text.
- **Emojis:** click the smiley in the message box. Search by name, or pick from the ones you used last. The hand next to the search sets your skin tone.
- Attach files with the paperclip, by dragging them in or by pasting: images, MP4 and MOV videos, MP3 audio, PDF, Word, Excel and PowerPoint files, CSV, TXT and ZIP. Up to 10 at a time, 25 MB each (images 15 MB). MP3s play in the chat. Files in the **Agency** tab's group chat are also saved to your [Library](/help/library), under **Chat Uploads**; files in My team aren't.
- Ticks on your own messages: one grey tick is sent, two grey ticks are delivered, two blue ticks are read (in a group, by everyone). Open **Message info** from the message's menu to see who read it and when.
- A private chat shows **Online** or **Last seen** under the person's name. Click the people icon at the top of a chat to see it for everyone.

Calls and huddles in My team are never recorded. The **Agency** tab is your chat with the agency.

If your account is self-managed, there's no **Agency** tab: Team Chat is only for your own team. When you need your agency, open a support ticket. See [Help and support](/help/help-and-support).

### On an agency's own workspace

An agency's own internal workspace has one Team Chat for the people added to it, without the two tabs and without **Call Account Manager**.

1. Click **My Team** at the top right. It lists everyone added to this workspace on its **Team** page. Agency team members who weren't added aren't on it.
2. Next to a person, click the message, phone or video icon to message or call just them.
3. For several people, click **Group call**, tick who to ring and click **Call**. Or click **Start huddle**: it rings nobody, and anyone in the chat can click **Join**.
4. During a call, click **+ Add people** to ring someone else in. Up to 6 people can be on a call.

**Messages** has your private chats, and **Calls** lists the calls and huddles you were on or missed, with a button to call back.

## Change someone's access

1. Find the person on **Team**. Next to their name you see their role (or **Suspended**), "Assigned records only" if that applies, and how many exceptions they have.
2. Click **Permissions**. A panel opens with their access.
3. Change any of:
   - **Role**: picking a role also fills in its records setting.
   - **Records they see**.
   - **Status**: **Active** or **Suspended (no access)**. Suspending keeps the person on the team but blocks their access.
4. Click **Save role and scope**. You see "Access saved."
5. Under **Permissions**, each module shows how many of its permissions are on (for example 4/6). The choice on the module's own row turns the whole module on or off for this person; expand the module (click its name) to set single permissions. Each has three choices:
   - **Role (on)** / **Role (off)**: follow the role.
   - **Allow**: on for this person, whatever the role says.
   - **Deny**: off for this person.
   Exceptions save as soon as you click.
6. To give someone the same access as a colleague, use **Copy permissions from**, choose the person and click **Copy**. Their role, records setting and exceptions replace this person's.

Rules you'll notice:

- You can't change your own access.
- You can't change someone whose role ranks above yours, or give a role above your own.
- You can only **Allow** permissions you have yourself ("You can only give permissions you have").
- Locked permissions can't be allowed until the platform owner switches them on for your agency.

### Agency staff assigned to this account

If your agency has assigned some of its staff to this account, they're listed under **Agency staff assigned to this account**. Their role is set on the agency's Team page, but you can fine-tune their access here with **Permissions**.

## Phone numbers

Under each person on **Team** you see their phone number, or **No phone number**. Automations' **Notify team** step sends WhatsApp to it. Admins can click **Add number** or **Change**, type the number with its country code and click **Save number** (empty removes it). It's the same phone as on the person's own **My profile**.

If someone also works outside your team, you only see whether they have a number, and they set it themselves on **My profile**. The numbers of the agency's own staff are changed on the agency's Team page.

## Remove someone

1. Click **Remove** next to their name.
2. Confirm. "They lose access to [account] straight away. You can invite them again later."

You can't remove yourself, and you can't remove the account's only admin ("This is the account's only admin. Make someone else an admin before removing them.").

## Roles for this account

Click **Roles** on the Team page to manage role templates for this account, for example "Sales closer" (contacts, opportunities, conversations) or "Media buyer" (Meta Ads). Pick one when you add someone or change their permissions.

The page has three sections: **This account's roles**, **From your agency** and **Built in**. Each role shows how many permissions it has and how many people here have it.

### Create a role

1. Click **New role** (or **Clone** next to an existing role).
2. Enter a **Name**, choose what to **Start from**, and optionally set **Records they see** (or leave **Same as the role it starts from**).
3. Click **Create role**. "Role created. Choose its permissions."
4. Tick the permissions the role should have, then click **Save role**.

A new role never gets permissions you don't have yourself, and can't rank above your own role.

### Edit or delete a role

- Click **Edit** on one of this account's roles. Change the name, **Records they see** (or **Set per person**) and permissions, then **Save role**. If people have the role, you're asked to confirm: "Everyone with [role] gets these permissions straight away. Exceptions set for single people stay."
- Built-in roles and roles from your agency show **View** instead: "Built-in roles can't be changed. Clone one to make your own." or "Your agency manages this role. Clone it to make your own version."
- To delete a role, open it and click **Delete role**. If people have it, choose the role they **Move them to**. Deleting can't be undone.

Roles marked **From agency** are copies your agency sends to every client account.

## Log in as

**Log in as** lets you see the app exactly as a team member sees it, which is useful for checking their access or helping them.

- It needs the **Log in as a team member** permission. This is locked until the platform owner switches it on for your agency; then agency owners and admins have it, and it can be given to other people one at a time.
- You can only log in as someone whose role ranks below yours, and who is on this account's team.

To use it:

1. On **Team**, click **Log in as** next to the person.
2. The account opens as them. A banner at the top of every page reads "You are viewing as [name]. You can do only what they can, and every change is logged under your name too."
3. Click **Exit** in the banner when you're done. You return to the Team page.

The session ends by itself after one hour. Every change you make while logged in as someone shows in the [Activity log](/help/activity-log) as "[you] (logged in as [them])".

## How it connects

- The records setting decides what someone sees everywhere: the contacts list, deals, conversations, appointments, the Dashboard and reports.
- People you add get their own sign-in. Their personal settings (calendar, email signature, password and two-step sign-in) are in **My profile** in their user menu. See [Getting started](/help/getting-started).
- Team members appear as owners and assignees for contacts, deals, tasks and appointments, and in round robin calendars. See [Contacts](/help/contacts) and [Calendars](/help/calendars).
- Agencies manage their own staff and agency-wide roles separately. See [Agency team and roles](/help/agency-team-and-roles).

## Use it from AI apps (MCP)

- `list_team`: the account's team members, their access and whether they have a phone number.
- `set_team_member_phone`: add, change or remove a team member's phone number (admins).
- `list_roles`: roles you can give in this account (built in, agency and this account's own).
- `create_role`: create a role template for this account (admins).
- `invite_team_member`: add someone by email and phone number, with a role (admins).
- `copy_team_member_permissions`: give someone the same role, records setting and permission changes as another team member (admins).
- `list_account_people`: everyone who can open the account (for owners and assignees).

## Troubleshooting

- **"Only admins can manage this team."**: you need to be an admin of the account.
- **"You don't have permission to invite people here."**: you need the **Invite and change team members** permission.
- **"Pick a role for this client account."**: choose a role from the list.
- **"This invitation was sent to a different email address."**: the person must sign in with the exact email you invited. Invite their other email if needed.
- **"This invitation link is no longer valid. Ask for a new one."**: the link expired (after 7 days), was replaced or was cancelled. Use **Resend** or **Copy new link**.
- **"They're already on this team."**: change their role in the list instead.
- **"Their phone number wasn't linked: another account already signs in with it."**: they were added and can sign in by email. They can add their own number in **My profile**.
- **"You can't remove yourself. Ask another admin to do it."**
- **"You can't change this person's access."**: they rank above you, or it's your own access.
- **"You can only log in as someone below your role"** or **"You can't log in as this person"**: pick someone whose role ranks below yours.
- **They also work in another agency**: Log in as doesn't open people who work in another agency too.
- **"They're not on this account's team"**: Log in as works only for people on this account's team.
- **I don't see Log in as**: the permission isn't switched on for you. Ask your agency.
- **What about "Their team's records"?** Teams can't be set up in the app yet, so use **All records** or **Only records assigned to them**.
