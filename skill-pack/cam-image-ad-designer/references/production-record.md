# Production record and repeat-run decisions

Maintain a client-specific record outside the reusable skill. Before creative approval, use task-local state and the environment's durable resume storage; generated images follow automatic saving rules. Do not write anything to Drive before approval. After approval and upload, save the minimal record on the box in the client's project folder under `/workspace/` (persistent across runs). Do not put it on Drive unless Arhaan asks. Never place tracking text on an image or append it to client copy.

## Identity and fingerprints

Track the client parent folder, approved course, source document ID/version, stable concept label, exact on-image fields, format and requested variant. Keep separate fields for the companion caption/headline location. Use `/home/box/agent-data/workflows/cam-image-ad-designer/scripts/fingerprint.py` for stable copy and request fingerprints and an optional exact image SHA-256. Run `python /home/box/agent-data/workflows/cam-image-ad-designer/scripts/fingerprint.py --help` for arguments. The script performs no network calls or workflow decisions.

Input JSON:

```json
{
  "client_folder_id": "actual-parent-id",
  "course_key": "stable-course-key",
  "aspect_ratio": "1:1",
  "variant_key": "primary",
  "on_image_fields": [
    {"field": "Headline", "text": "Approved words here"},
    {"field": "CTA", "text": "Join the Course — ₹699"}
  ]
}
```

Use a stable course key within this client rather than today's timestamp. Set `variant_key` to `primary` unless a distinct design variation was requested; reuse that variation's identifier on resumption. Format and intentional variant are distinct outputs of the same copy. Keep the source field order stable.

The fingerprint normalizes Unicode composition and whitespace only. It ignores handoff field labels, concept numbering, captions, source timestamps and filenames. It preserves case, punctuation, currency and amounts. A different ratio changes the request fingerprint but not the copy fingerprint. Use a separate image hash to bind approval to exact output bytes. Hash equality is evidence of exact normalized content; it is not proof that the visible image is right, complete or approved.

Record relevant source asset IDs/content hashes when available. An asset rename or modified timestamp alone does not require new design. A changed logo, approved bundle or portrait requirement can make old artwork obsolete even with unchanged text. Evaluate relevance rather than regenerating every ad because any source document changed.

## Minimal record fields

Keep a versioned JSON record containing:
- Schema version, client parent folder ID, course key, run ID and verified destination folder ID if created.
- Source-copy file ID/URL and revision evidence; concept label and exact on-image fields.
- Copy/request fingerprints, aspect ratio and intentional variant key.
- Used asset IDs and relevant content hashes; chosen composition family.
- Output filename, original generated artifact reference/local path, image hash and actual dimensions.
- QA result, preview message/artifact reference, approval status and evidence of which version the user approved.
- Upload status, verified Drive ID/URL, parent folder, byte size and timestamps.

Keep only necessary source excerpts; no credentials, signed URLs or unrelated onboarding data. Store each run in a distinct record file, for example `CAM-Ad-Record-20261017T090000Z.json`. If updating a run's record, fetch and merge the latest state first. Do not replace another run's history. Preserve older output versions and mark supersession explicitly.

## State and decision table

| Observed state | Required action |
| --- | --- |
| Current concept/format has no usable matching image | Generate the pending design. |
| Current finished image is verified in Drive | Skip generation; retain its verified reference. |
| Prior QA-passed preview exists in chat/resume storage, awaiting approval | Reuse/display that preview as needed; wait for approval. |
| Exact approved image exists but has not uploaded | Upload it without regenerating or asking for approval again. |
| Headline, price, guarantee conditions or other printed copy changed | Create a new revision; preview and obtain approval for it. |
| Only caption/Meta headline options or document formatting changed | Keep the image if printed copy and offer remain current. |
| Source concept renamed or reordered | Match its content, not its old list position. |
| Requested new ratio missing (for example an older concept that only has 1:1) | Create only the missing ratio(s) of the 1:1 / 4:5 / 9:16 set, matching the existing approved design; preview them for approval. |
| Explicit redesign/variation requested | Produce that intentional version even if the original is complete. |
| Rejected draft or failed image exists | Do not treat it as complete. Repair/recreate the required item. |
| Existing matching legacy image has no production record | Inspect actual copy, format and final/draft context. Record as existing final when justified; do not invent historical approval. |
| Record says uploaded but file is missing/unreadable | Investigate; do not claim complete. Recover/re-upload exact approved bytes if authorized and available. |
| Similar image but copy is too small to verify or current course is unclear | Mark unresolved; inspect further or ask the minimum focused question. Continue clearly pending work. |

Maintain distinct states such as `qa_passed_awaiting_approval`, `approved_awaiting_upload`, `uploaded_verified`, `rejected`, `needs_revision`, `upload_failed` and `existing_final`. Never collapse QA acceptance, creative approval and upload completion into one “done.” A count of files is not a count of completed concepts.

## Matching without a record

Search all relevant current-client creative folders, not just `01 Ads/Image Ads`; older ads may be elsewhere (for example an older `Image Ad Designs` folder). Inspect likely matches at readable resolution and use OCR assistance when useful. Compare the entire visible copy including price, CTA and conditions. Match the course, format and visual version. Duplicate copies of one output do not satisfy other concepts. An unrelated creative or reference ad is not a completed client ad.

For a large folder, inventory everything first, then use metadata/content to prioritize likely matches; do not claim an unseen asset was reviewed. Report a specific access limit if it prevents a definitive all-complete conclusion. In a resumed workflow, inspect known preview/approval records before generating. Keep enough durable state that a chat interruption does not make already-created work invisible.
