# Blog

Each client account has a blog (GoHighLevel's "Blogs"): articles written in Markdown in the app or by an AI app
through MCP, shown on the account's own domain at `/blog`.

## Writing

Pages & websites → **Blog** (`/s/<account>/pages/blog`). "New post" asks for a title and opens the editor:

- **Title**, **summary** (the blog's list, search results and social cards) and the **post** in Markdown, with a
  Preview tab that shows it as visitors will. Headings, bold / italic, lists, quotes, links, images
  (`![alt](https://…)`), tables and code work; raw HTML is cleaned (no scripts, event handlers, forms or other
  sites' frames). YouTube and Vimeo embed codes are kept.
- **Web address** (`/blog/<slug>`; made from the title, unique in the account), **cover image** (a link or the
  media library), **author**, up to 10 **categories**, and a **search title / description** (default: the title
  and summary).
- **Save draft**, **Publish** (now, or at a later time in the account's time zone, which schedules it),
  **Unpublish** / **Unschedule**. Taking a live post offline and back keeps its date; an earlier time backdates it.
  Saving a live post updates it straight away.

Who can do what (the same keys as pages, checked by the database): everyone with Pages & websites reads posts,
Edit pages writes drafts, Publish pages publishes, unpublishes and changes live or scheduled posts, Delete pages
deletes. Changes are in the audit log.

## Where it shows

- On the account's own domain: `/blog` (newest first, 12 a page, `?category=` and `?page=`), `/blog/<slug>` and
  `/blog/rss.xml` (the 12 latest posts). A published page with the address `blog` keeps `/blog` itself (the posts
  stay at `/blog/<slug>`). The business name links to the domain's home page.
- On the app's address: `/b/<account>`, `/b/<account>/<slug>`, `/b/<account>/rss.xml`. These ask search engines
  not to index them, so the domain's copy is the one that ranks (it carries the canonical link).
- A post page has the cover, author, date, reading time, categories, up to three more posts, Open Graph / Twitter
  card tags and `BlogPosting` structured data. The blog answers "not found" until a post is live.
- Visits set the same first-party tracking cookies as pages (docs/FORMS.md "Tracking"), so a lead who first came
  through a post is attributed to it. Custom head / body code and the Meta Pixel aren't added to blog pages yet.

## How it works

`blog_posts` (migration 0342) holds the posts; `status` is draft or published, and a published post with
`published_at` in the future is scheduled. Row-level security: select `app.has_module(…, 'funnels')`, insert /
update `app.can(…, 'funnels.edit')`, delete `app.can(…, 'funnels.delete')`, and the `guard_blog_publish` trigger
requires `funnels.publish` for anything that touches a published post (0343). Visitors read only through
`app.blog_index(account, category, page)` and `app.blog_post_public(account, slug)` (`withAnon`), which return live
posts of live accounts. Markdown is rendered with `marked` and cleaned with `sanitize-html` when shown
(`renderBlogMarkdown` in `@asr/core`); the stored text is never trusted as HTML. The proxy rewrites `/blog…` on a
client domain to `/b/<account>…`.

MCP: `list_blog_posts`, `get_blog_post`, `create_blog_post`, `update_blog_post`, `delete_blog_post`
(docs/MCP-TOOLS.md "Blog").
