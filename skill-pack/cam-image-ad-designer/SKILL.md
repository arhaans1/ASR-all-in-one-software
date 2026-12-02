---
name: "CAM Image Ad Designer"
description: "Use this when you need finished CAM static image-ad artwork (each concept in 1:1, 4:5 and 9:16 Meta sizes) generated from approved image-ad copy and real client assets, shown for approval before anything is uploaded to the client's Drive."
---


# CAM Image Ad Designer

> **Original scope:** Create finished CAM image ad designs from a client Google Drive folder or supplied copy and assets. Read the full business context, approved image ad copy, logo, coach photos and course mockups; inspect existing creatives and create only pending designs or requested revisions. Use the built-in GenerateImage tool with varied compositions, accurate on-image copy, preserved coach identity and visual quality checks. Show creatives in chat first. After the user approves specific creatives, upload only those approved versions into the client's `01 Ads/Image Ads` folder, keeping a production record on the box for future duplicate checks. Use for CAM static ad artwork, visual variations, resizes and approval-to-Drive handoff; keep original copywriting and product-box creation in their respective CAM skills unless requested.

## Platform notes (Grok Bot adaptation)
This skill was written for another agent platform. Its method, standards and outputs are unchanged; read these terms as follows on this system:
- **Files and scripts:** supporting files live under `/home/box/agent-data/workflows/cam-image-ad-designer/`. Work in a project folder under `/workspace/` on the Linux box (Python 3, Node 20, LibreOffice, Google Chrome and poppler are installed).
- **Google Drive:** use the Google Drive connector (`search`, `list_folder`, `read_file`, `export_file`, `download_file`) to read the client folder, and the `DownloadFile` tool (connection `google-drive`) to pull binary files (images, .docx, PDFs) onto the box. Upload finished files only after Arhaan approves them, with the `UploadFile` tool, into the client subfolder set in **Drive output location** below.
- **"Document skill" / Word output:** build .docx with python-docx, then render it with `soffice --headless --convert-to pdf` and `pdftoppm -png`, and inspect the page images with the Read tool before delivering.
- **"Presentations skill":** follow `/home/box/agent-data/managed-skills/skills/office-pptx/SKILL.md` (python-pptx). **"Spreadsheets skill":** openpyxl (or the Google Sheets connector). **"PDF skill":** HTML/CSS printed with headless Chrome; add fillable fields with pypdf/reportlab installed into a venv.
- **Connected browser / web research:** use WebSearch and WebFetch, and the box browser through a desktop/browser subagent for JavaScript-heavy pages (Meta Ad Library, client websites).
- **Showing results:** deliver files to the user from the box (send them in chat for review; upload to Drive only after Arhaan approves, as set in **Drive output location**). Never send messages or write to GoHighLevel unless the user explicitly asks.
- **Image generation:** use the built-in `GenerateImage` tool (`description`, `aspect_ratio` 1:1, 4:3, 3:4, 16:9 or 9:16, `reference_image_paths` for the real logo, coach photo and mockups). It has no model selector and no native 4:5. Arhaan has authorized (30 Nov 2026) exactly one deterministic step for this: produce the 4:5 version by generating at 3:4 and trimming it to 4:5 as set out in **Meta placement formats** below. Any other crop or composite still needs his authorization.
- **Inspecting images:** open them with the Read tool.

## Drive output location

This section governs every Drive upload from this skill. It overrides any older upload, folder or destination instruction elsewhere in this skill or its reference files.

Each client folder lives at **Google Drive > Zino Projects > Active > [client folder]**. It is a copy of the **Master Folder** template (template id `15djI0ZqogLmBb_BDpCtGRe8TDnO7GTPf`, for reference only; never upload into the template itself). Every client folder has this structure:

```
[client folder]
├── 01 Ads
│   ├── Image Ads
│   └── Video Ads
├── 02 Clients Assets            (inputs: read only)
│   ├── Coach Images
│   ├── Logos
│   └── Testimonials
├── 03 Funnel
│   ├── Assessment Call Funnel
│   └── Sales Funnel
├── 04 Community Assets
│   ├── LMS Banners
│   └── Product Boxes
├── 05 Strategy and Copy
├── 06 Low Ticket Course
│   ├── Bonuses
│   └── Modules
│       └── 01 Module One … 10 Module Ten
├── 07 High Ticket Sales Training
├── 08 Nurture
└── loose docs (inputs): GHL Popup Form Embed Code, Integration Settings, On-Boarding Worksheet, Recording Guidelines
```

Where each CAM skill saves its approved outputs:

| Skill | Output | Drive folder (inside the client folder) |
| --- | --- | --- |
| CAM Research | Research doc | `05 Strategy and Copy` |
| CAM Product Blueprint | Product Strategy Blueprint (one living doc, updated in place) | `05 Strategy and Copy` |
| CAM Strategy Doc Creator | Strategy Doc (one living doc, updated in place) | `05 Strategy and Copy` |
| CAM Course Creator | Course outline / proposal | `06 Low Ticket Course` (top level) |
| CAM Lesson Planner | Course Master Outline (one living doc, updated in place) | `06 Low Ticket Course` (top level) |
| CAM Sales Page Copywriting | Sales page copy | `05 Strategy and Copy` |
| CAM VSL Writer | VSL English (plus VSL Hinglish only if one is made) | `05 Strategy and Copy` |
| CAM Image Ad Copywriting | Image ad copy | `01 Ads/Image Ads` |
| CAM Image Ad Designer | Image ad designs (images) | `01 Ads/Image Ads` |
| CAM Video Ad Scriptwriting | Video ad scripts (plus a Hinglish version only if one is made) | `01 Ads/Video Ads` |
| CAM Digital Product Mockup Creator | Module boxes, bonus boxes, mega bundle | `04 Community Assets/Product Boxes` |
| CAM Digital Product Mockup Creator | LMS banners | `04 Community Assets/LMS Banners` |
| CAM Nurture Sequence Creator | All nurture emails and WhatsApp sequences | `08 Nurture` |
| CAM Builder | Bonuses (PDFs, sheets, HTML apps, bonus script docs) | `06 Low Ticket Course/Bonuses` |
| CAM Builder | High-ticket offer | `07 High Ticket Sales Training` |
| CAM Builder | Weekly community calls plan; community name and description | `04 Community Assets` (loose, next to its subfolders) |
| CAM Builder | Module PPT decks, when requested (one deck per module) | `06 Low Ticket Course/Modules/NN Module X` (matching module folder; these folders otherwise hold the client's recordings) |
| GHL Sales Page | Sales and thank-you HTML, `assets/` subfolders, image-replace guides, `legal/` pages, developer handoff | `03 Funnel/Sales Funnel` (keep the project's subfolder structure) |
| CAM Personal Assessment Funnel | The three HTML pages and the developer handoff | `03 Funnel/Assessment Call Funnel` |

Rules:

1. **Find the folder by name.** Arhaan names the client and their folder name when he starts. Locate that folder under Zino Projects > Active by name, then find the target subfolder by name inside that client folder. Never dump files at the client-folder top level, and never create a duplicate of an existing template folder. Only if the target folder is genuinely missing, create it with the exact template name and say so.
2. **Upload only after Arhaan approves.** Show the work for review first; nothing goes to Drive before his approval.
3. **Format.** Text documents (DOCX/MD) are uploaded as Google Docs (`UploadFile` with `convertToGoogleFormat: true`). Non-document files (PDF, images, HTML, video, and other native files such as PPTX decks and XLSX sheets) stay in their native format. Keep this skill's own local output format unchanged; conversion happens only at upload.
4. **Short, plain file names** on Drive, without client-name prefixes or underscores (for example "Research", "Sales Page Copy", "VSL English", "VSL Hinglish", "Video Ad Scripts English").
5. **Keep internal files off Drive.** Production records, job records, campaign state, source inventories, QA renders and other internal files stay on the box unless Arhaan asks for them.

Upload with the `UploadFile` tool (connection `user-Google-drive`, the target subfolder's `folderId`). After uploading, verify each file's parent folder and name by readback, and return the observed links. Do not change sharing settings unless asked.

**This skill:** upload the approved final images, in their native image format, directly into `01 Ads/Image Ads` (no `Image Ad Designs` or `Production Records` subfolder). Keep the production record on the box, not on Drive, unless Arhaan asks.


Turn approved CAM image-ad copy into finished persuasive artwork. Use the actual client assets and a different, purposeful composition for each concept. Read [Design principles](/home/box/agent-data/workflows/cam-image-ad-designer/references/design-principles.md), [Production record](/home/box/agent-data/workflows/cam-image-ad-designer/references/production-record.md) and [Generation and review](/home/box/agent-data/workflows/cam-image-ad-designer/references/generation-and-review.md) before starting. Read [Approval and Drive delivery](/home/box/agent-data/workflows/cam-image-ad-designer/references/approval-and-drive.md) and **Drive output location** below before any Drive write or when resuming an approval.

## Meta placement formats (hard rule, set by Arhaan on 30 Nov 2026)

A square-only creative gets cropped when Meta runs it in Reels and Stories. So **every image-ad concept is delivered as a set of three versions of the same creative**, never one square on its own:

| Version | Ratio | Final size | Meta placements | File name suffix |
| --- | --- | --- | --- | --- |
| Square | 1:1 | 1080 x 1080 | Feed (FB and IG), right column, search, Marketplace | `1x1` |
| Portrait | 4:5 | 1080 x 1350 | FB and IG feed (preferred mobile feed size) | `4x5` |
| Vertical | 9:16 | 1080 x 1920 | IG and FB Reels, Stories, Status | `9x16` |

All three share the same concept, exact approved on-image copy, coach, product assets, palette and visual idea, so they read as one ad in three sizes. Each is **recomposed for its ratio**, never a stretched, letterboxed or simply cropped copy of the square: rearrange and rescale the headline, coach, bundle and price/CTA to fill the frame naturally.

How to make each version:
1. **1:1 first (master).** Generate and QA the square as normal.
2. **9:16.** Call GenerateImage with `aspect_ratio` 9:16, passing the accepted 1:1 as a style/layout reference alongside the real coach, logo and bundle references, and asking for a vertical recomposition of the same design. Keep all text and key visuals inside the central safe zone: leave roughly the **top 14%** and **bottom 35%** free of headline, price, CTA, logo and the coach's face (those bands sit under Meta's profile name, caption, CTA button and Reels buttons; the background, coach's body and decorative art may continue into them). Also keep about 6% clear at the left and right edges.
3. **4:5.** Call GenerateImage with `aspect_ratio` 3:4 (the nearest ratio the tool has), same references, asking for a portrait recomposition with nothing essential in the top and bottom 5% of the frame. Then trim it to exactly 4:5 with an even top and bottom crop: scale to 1080 x 1440 and center-crop to 1080 x 1350 (for example Pillow `ImageOps.fit(img, (1080,1350), centering=(0.5,0.5))`, or ffmpeg). This trim is the one authorized deterministic edit. After trimming, confirm no text, face or logo touches the edges; if anything is clipped, regenerate the 3:4 with more vertical breathing room rather than accepting it.
4. Export every final at its exact size above (upscale/resize with Lanczos only to reach the stated size, never distort the ratio) and verify the actual pixel dimensions.

QA every version separately (text accuracy, coach likeness, logo, offer, safe zones, phone-feed legibility), and check the three side by side so they clearly belong together. Present them grouped per concept (for example `Ad 01, 1x1 / 4x5 / 9x16`) so Arhaan can approve a concept's set, or single versions. Track each version as its own format entry in the production record. If Arhaan explicitly asks for only one or two sizes, make just those.

## 1. Establish scope and authority

Accept a client Drive folder plus a short instruction. Combine current chat instructions with accessible attachments and project files. Honour exclusions. Preserve current approved course and unique mechanism names, facts, prices, support, refund terms and proof. Prefer explicit current decisions over older files; a recent timestamp alone does not prove approval. Ask only if an essential unresolved conflict changes what should be designed.

Keep the existing CAM division of work: Image Ad Copywriting supplies on-image text, primary text and Meta headline options; Digital Product Mockup Creator supplies boxes and bundles; this skill designs the image. Do not silently create a new course, mechanism, caption or set of claims. If copy is missing, complete asset/context discovery and report that specific dependency. Use the relevant other skill when the user requests that work too.

Default to all pending concepts in the current approved copy, one finished design per concept, delivered in the three Meta versions (1:1, 4:5 and 9:16) set out in **Meta placement formats**. Honour a requested count/order, and make fewer sizes only when Arhaan explicitly asks. Do not generate unrequested alternative designs beyond that three-size set. A deliberate variation/redesign request overrides the normal duplicate skip for its stated scope.

**Approval gate:** Share completed creatives in chat and wait for the user's approval before writing anything to Drive. Approval of this skill, a plan or a future batch is not approval of unseen artwork. Once the user approves identified finished creatives, this workflow authorizes uploading those exact versions to `01 Ads/Image Ads` and recording them; do not ask for another upload confirmation. Partial approval covers only the approved items. Respect a current instruction such as “approved, but don't upload yet.”

## 2. Read the client folder in depth

Use the connected Google Drive skill and current tools. Verify the exact client folder and list all its files and subfolders, exhausting pagination and resolving accessible shortcuts with visited-ID tracking. Do not infer completeness from a capped listing or an empty search when a folder listing shows files. Reconcile conflicting discovery results through supported reads. Keep a private inventory of reviewed and inaccessible sources.

Read full accessible onboarding, business/core information, completed research, strategy, approved course/LMO, sales-page/VSL and image-copy documents. Inspect supplied PDF/DOCX/Docs/Sheets/Slides content and relevant images, with supported transcripts for relevant media. Do not substitute snippets or filenames for reading. Read local attachments directly. Follow relevant client-owned website/brand/proof links when needed for missing context or assets, through supported tools; do not perform a new market study by default. State material access gaps honestly, and continue independent work.

Locate and visually inspect:
- Actual logo files, brand guidance, approved colours and light/dark variants.
- Clear original coach photos, useful alternative views and any identity/wardrobe preferences.
- Approved individual product boxes and current mega-bundle image.
- Current image-ad copy and its companion captions/headlines.
- Existing finished ads, variants, rejected drafts and previous production records.

Read/reuse MIME metadata before authenticated raw fetches. Materialize original files using the tool's supported file-reference path; never pass a Drive viewer URL as a local image path or print signed download URLs. Inspect actual images before referencing them in generation. Prefer a clear logo master and original coach photo over screenshots. Treat another client's reference assets as design examples only; never reuse their face, branding, proof or offer in the current client project.

Build a private factual brief: buyer and main desire, purchase goal, approved course/UM, current offer/price, exact copy, relevant proof, brand assets and which files are authoritative. Use existing confirmed terms without reconfirmation. A reference creative's price, discount, guarantee, credential or inclusion is not a default for this client. Preserve the CAM paid-course purchase goal unless the current offer explicitly specifies another funnel.

If an optional portrait, logo or bundle is absent, choose a suitable design using the available genuine assets. Never invent a coach likeness, replacement logo or product collection and present it as the client's real asset. If the user specifically requires a missing asset, explain that precise gap and complete independent preparation while resolving it.

## 3. Extract the copy and identify unfinished work

Identify each concept separately, including the on-image headline, any audience cue, subheading, benefits, price/course line, proof, CTA and approved guarantee actually present. Preserve the matching primary text and Meta headline options as companions. **Print only the on-image fields.** Never print field labels, alternative Meta headlines, the long caption, source notes or prompt instructions inside the artwork.

Preserve exact approved words, amounts, punctuation, meaning and conditions. Choose line wrapping, emphasis and placement freely. Do not rewrite the headline, shorten the course name or drop required copy silently to fit a template. Choose a suitable layout; ask a narrow question only if a material copy change is unavoidable. Do not invent empty fields or fill them with placeholders.

Use the production-record workflow to compare current concepts against actual existing assets. Check visible copy and offer, client/course, format, version and requested variation. Filenames, document modification times, similar headlines and image hashes alone do not prove a match. Use OCR as assistance and visually verify. A document edit affecting only captions does not require a new image. A changed on-image price/CTA does. A renamed/reordered concept with identical artwork requirements is not automatically new.

Classify each requested item as pending, already complete, awaiting approval, approved awaiting upload, needs revision, missing format or unresolved match. Reuse accepted assets on resumption. Do not regenerate an awaiting-approval preview just because it is not in Drive. Restore exact saved bytes when an approved file needs uploading; do not regenerate it and call that the approved version.

When every requested current concept and format is verified complete, stop without image generation and say: “There are no new image ad copies to design. All [N] current concepts already have completed creatives.” Use the actual count. If previews need approval or uploads remain, report that actual state instead. An access failure or unclear match never justifies an all-complete claim. Make progress on clearly pending items while resolving ambiguity.

## 4. Choose a distinct composition for each pending concept

Plan privately before generating. Match the visual emphasis to that copy's buying reason and the audience. Prioritize a readable message, believable client presence, clear offer and relevant visual. Use logo/brand guidelines first; infer a suitable palette from approved branding and business context when no guide exists. Do not force one colour or visual stereotype onto a category.

Vary meaningful features across a batch: focal subject, typographic hierarchy, alignment, background, portrait treatment, density, price/CTA treatment and relationship between product and person. A palette swap alone is not a new composition. Keep the client's identity coherent. Use the references as a flexible design vocabulary, not a fixed rotation of required templates.

Choose whether the coach, product bundle, category image or typography should lead. Not every available asset belongs in every ad. Use the official logo where it supports branding; do not force a large logo onto every layout or invent one. Some ads can be mostly text, some a personal note, some a substantial offer with coach and bundle. Let approved copy determine complexity. Keep decorative artwork subordinate to the message.

Use the existing approved bundle as a supporting asset when appropriate. Preserve its real cover designs and inclusions; do not recreate it from memory or invent extra resources. Keep all included assets recognizable when showing the complete bundle. A deliberate selection of real boxes can support a focused ad without implying they are the full inventory. Do not rebuild the mockup collection simply to make an ad.

## 5. Generate and inspect each creative

Read the current GenerateImage tool schema. Use the built-in GenerateImage tool for artwork and image edits (pass real assets through `reference_image_paths`). The user's intended engine is a top-quality image model: select it if the tool exposes selection; otherwise use the built-in tool and describe the engine only as far as the tool confirms. Do not claim a specific unexposed model, silently substitute an API/model or ask for an API key for the built-in path. Use any CLI/API fallback only on explicit authorization.

Create one separate ad version per image-generation call (each of a concept's 1:1, 9:16 and 3:4-for-4:5 versions is its own call). Supply actual inspected logo, portrait, bundle and optional style references using the supported reference mechanism. Label each input's role. When every input has a local path, use local references; otherwise use supported recent conversation references within tool limits. Never mix incompatible reference methods or claim to have supplied an inaccessible asset. Resolve reference-count constraints before promising full asset preservation.

For coach edits, lock recognizable identity: facial proportions and features, apparent age, skin tone and distinctive traits. Choose an appropriate crop and remove/change the background as useful. Clothes, scene and pose may change as the user authorized, while respecting explicit wardrobe preferences and preserving identity. Do not change religious/cultural dress, invent professional uniforms/credentials or materially change the coach's body without an explicit request. Use source photos as identity references throughout, not a progressively drifting sequence of generated faces. If preservation fails, use a simpler treatment of the original pose and repair before acceptance.

For every prompt, specify target ratio, composition, exact visible text, chosen visual roles and invariants. Use the client logo and mockups as preservation inputs, not approximate verbal descriptions. Put only approved claims and factual elements on the canvas. Do not fabricate testimonial screenshots, awards, results or before/after evidence as decoration.

Inspect the actual result at readable resolution and at phone-feed scale. Check all text against the source, coach likeness against the original, logo lettering/proportions, product covers/inclusions, contrast, emphasis, margins, crop, correct ratio and natural anatomy. Check the whole batch for real visual variety and coherent branding. OCR may help check wording but never replaces visual inspection. Do not claim pixel-perfect preservation from reference prompting.

Repair specific defects while restating invariants, then reinspect. Keep successful versions and source references. If two targeted repairs still fail a material requirement, report the precise problem and retain the good work; do not silently accept a wrong face, invented logo or unreadable offer. If deterministic compositing becomes necessary, obtain explicit authorization for that editing method rather than silently using Python/HTML to replace the requested image-generation workflow.

Sequential work does not require approval after each ad. Complete and inspect the requested pending set, then present it for approval, unless the user requested a first-design checkpoint. Resume from accepted work after interruption instead of starting the set again.

## 6. Present the previews and retain exact versions

Display every finished creative in chat with a clear concept ID/title and format so approval can be specific, grouping each concept's 1:1, 4:5 and 9:16 versions together. Show each image in chat from the exact file path GenerateImage returns; keep that saved file. Do not print encoded image data or re-upload generated images merely to display/save them. Retain observed output references and exact local paths; never guess where the image was saved. Keep a task-local production record and persist necessary resume information through the available durable workflow, separate from the reusable skill. Never store client assets, copy or production records inside this skill's Git directory.

Deliver images as the main output. Preserve existing captions and headline options associated with their source concepts; include their finished text if the user requests the full Meta set. Do not produce a redundant rewritten copy document. Keep internal notes, approval labels, checks, design prompts and tracking data off the artwork and out of client-facing copy files. Report real blockers briefly in chat only.

Briefly report created/skipped counts and request approval of the displayed creatives. Explain the reason in one sentence: the user's workflow requires creative approval before uploading to Drive. Do not confuse your own QA acceptance with the user's approval. Record revision requests, correct those items and show the changed versions for approval. Previously approved unchanged versions remain approved.

## 7. Deliver approved creatives to Drive

After approval, follow the linked delivery reference without an extra routine confirmation. Recheck the current client folder and its existing `01 Ads/Image Ads` folder (see **Drive output location**) to avoid duplicate folders or uploads. Do not create an `Image Ad Designs` folder. Upload only the approved final image bytes, directly into `01 Ads/Image Ads`, with short, plain, stable concept/format names (for example `Ad 03 Angle 1x1`, `Ad 03 Angle 4x5`, `Ad 03 Angle 9x16`, adding `v02` only for a new approved revision). Keep earlier versions; do not delete or overwrite them unless explicitly asked.

Keep a minimal production record on the box in the client's project folder under `/workspace/` (persistent across runs), not on Drive unless Arhaan asks, so `01 Ads/Image Ads` holds only final images. Record verified output IDs/URLs, approved artifact hashes and corresponding source-copy/format information. Preserve other records and unrelated files. Verify every upload by returned metadata/readback including the parent, MIME type and nonzero size. Mark uploaded only after successful verification. Handle partial failures by retrying only missing items after checking for existing uploads.

Return the verified `01 Ads/Image Ads` folder link and actual uploaded count. Do not claim all uploaded when only some succeeded or a record failed to save. Do not change sharing permissions, publish ads or send client messages. If the exact approved bytes cannot be recovered, explain that and seek approval of any replacement image rather than treating regeneration as the original.

## Minimal invocation

“Use CAM Image Ad Designer for this client: [Drive folder link]. Create the pending creatives and show them here for approval.” (Each concept comes back in 1:1, 4:5 and 9:16.)

## Copy voice: direct-response, persuasive and strong (hard rule, set by Arhaan on 15 Nov 2026)
Every piece of messaging and copy this skill produces (headlines, subheadlines, names, module and lesson titles, descriptions, bonuses, value bombs, positioning lines, ads, scripts, emails, page sections and CTAs) must read like a top direct-response copywriter wrote it: persuasive, compelling, bold and a little flashy, never flat, neutral or report-like. Lead with vivid outcomes and desire, use strong verbs (transform, unlock, build unstoppable...), sharp contrasts, specific payoffs and urgency where it fits, so the buyer feels they must have it. Keep the words simple, the claims credible (what the skills help with, not guarantees) and no em dashes. Wherever there is a main headline, add a subheadline that spells out the concrete outcomes the buyer gets (for example more respect, more high-ticket opportunities, more income in their business or job). Before delivering, reread the copy and punch up any line that sounds flat.
