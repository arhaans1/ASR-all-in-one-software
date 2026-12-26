---
title: Client delivery
summary: Set up the Library folders every new client account gets, which files are filed into each folder automatically, and add missing folders to existing accounts.
area: client_delivery
position: 60
---

**Client delivery** is where you describe how your agency delivers work to the clients you manage. Today it holds one
part: the **Library folder template**, the top tabs and folders every new client account gets in its Library (the
client's own drive for files and docs). Find it under **Client delivery** in the agency menu
(`/agency/<your agency>/client-delivery`).

Think of it as your agency's standard "master folder" for each client: ads, client assets, funnels, strategy, onboarding
and so on, set up once and created for every new client automatically.

## Who can use it

You need the **Client delivery setup** permission (agency owners and admins by default). Without it the menu item
doesn't show.

## Get started

The first time you open the page, you choose how to start:

- **Coaching funnels agency** starter: click **Copy this starter**. You get a ready-made set of folders for coaching
  funnels: ads, client assets, funnels, community assets, strategy, courses, nurture and onboarding. It becomes your
  own copy to change as you like.
- **Start blank**: click **Start blank** to begin with no folders and add your own.

The starter's folders are:

| Tab | Folders inside | Files filed here automatically |
|---|---|---|
| 01 Ads | Image Ads, Video Ads, Ad Copy | Image ads → Image Ads |
| 02 Client Assets | Logos, Coach Images, Testimonials, Case Studies | Logo & brand → Logos; Coach images, Testimonials, Case studies → their folders |
| 03 Funnel | One folder per funnel | Funnels go here |
| 04 Community Assets | LMS Banners, Product Boxes | LMS banners, Product boxes → their folders |
| 05 Strategy and Copy | | |
| 06 Low Ticket Course | Modules, Bonuses | |
| 07 High Ticket Sales Training | | |
| 08 Nurture | | Emails |
| 09 Onboarding | | Shows onboarding answers |

## Edit the folder template

After you've started, the **Library folders** card shows your tabs in order, each with the folders inside it.

**For a tab:**

1. Type its name in the **Tab name** box (up to 80 characters).
2. Click the files button (it reads **No auto-filing** or **Files: …**) and tick the file categories this tab collects.
3. Tick **Funnels go here** to make this the tab where every funnel gets its own folder. Only one tab can have this.
4. Tick **Shows onboarding answers** to show the client's onboarding answers in this tab. Only one tab can have this.
5. Use the up and down arrows to reorder, or the bin to remove it.

**For a folder inside a tab:**

- Click **Add a folder inside**, then name it.
- Set its auto-filing with the files button.
- Reorder it with the arrows or remove it with the bin.

**Add a new tab** with **Add a tab** at the bottom.

When you're done, click **Save folders**. New client accounts get these folders from now on.

The template has two levels: tabs and the folders inside them. Clients and your team can still make deeper folders in
each account.

### Auto-filing categories

Each tab or folder can collect any of these file categories: Logo & brand, Coach images, Testimonials, Case studies,
Product boxes, LMS banners, Image ads, Emails, Social and Other. When a file of that category is added to an account's
Library without a folder (for example the logo or coach photos a client uploads during onboarding), it's filed into
the matching folder. Files with a funnel go into that funnel's folder in the funnels tab. Anything that
matches no folder shows under an **Unfiled** tab, which appears only while it has files.

### Rules

- Folder names can't contain `/` and can be up to 80 characters.
- Two tabs can't share a name, and two folders in the same tab can't share a name (not case-sensitive).
- Up to 30 tabs, and up to 30 folders in each tab.
- Renaming a folder keeps it linked, so accounts that already have the folder keep it.

## Apply changes to existing accounts

Saving only affects new client accounts. To add new folders to accounts you already have:

1. Save your changes first (the button is disabled while you have unsaved changes).
2. Click **Apply to existing accounts**.

The message tells you how many client accounts were updated. It only adds folders an account is missing. It never
removes, renames or moves anything, so files stay where they are. If an account already has a folder with the same
name in the same place, that folder is used instead of making a second one.

## What clients see

In each client account, the template's folders are **fixed folders**:

- Clients can't delete or move them.
- Only your agency team can rename or hide them in an account. A hidden folder keeps its files; it just doesn't show as
  a tab for the client.
- Everyone with Library access can add their own folders alongside them, and manage those freely.

See [Library](/help/library) for how the Library works inside a client account, and
[Client onboarding and projects](/help/client-onboarding-and-projects) for the onboarding answers.

## Managed and self-managed accounts

This setup is for the client accounts you manage. You choose **Managed by agency** or **Self-managed by client** when you
create an account, and can change it later in **Edit**. Self-managed accounts don't get your folders, onboarding steps or
funnel types, and **Apply to existing accounts** skips them. They also have no chat with you: see
[Client accounts](/help/client-accounts).

## Use it from AI apps (MCP)

- `get_client_delivery`: your agency's Client delivery setup: the Library folder template (tabs, folders, file
  categories, the funnels tab and the onboarding answers tab).
- `start_client_delivery`: starts from the built-in starter or blank.
- `set_library_template`: replaces the folder template (agency owners and admins).
- `apply_library_template`: adds missing template folders to existing client accounts and returns how many were checked.

## Troubleshooting

- **"Only agency owners and admins can change client delivery."** or **"You don't have permission to change client
  delivery."** You need the Client delivery setup permission.
- **"Two top-level folders share a name"** or **"Two folders in the same place share a name"** Rename one of them.
- **"Only one folder can hold the funnels"** or **"Only one folder can show the onboarding answers"** Untick the option
  on the other tab.
- **"Folder names can't contain /"** Use another character, such as a dash.
- **"Give every folder a name"** A tab or folder has an empty name.
- **An existing client doesn't have my new folder.** Save, then click **Apply to existing accounts**.
- **I renamed a folder but clients still see the old name.** Applying never renames folders in existing accounts.
  Rename it in each account's Library (agency team only).
