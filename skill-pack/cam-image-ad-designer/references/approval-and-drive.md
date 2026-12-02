# Creative approval and Drive delivery

## Approval boundary

The user requires previews in chat before Drive delivery. Do not upload or create any Drive file during discovery, planning, generation or your own QA. Reading an existing folder and record is allowed. Do not upload test previews to a real client folder.

Bind approval to identified preview versions. “Approved” after a clearly displayed batch can approve that batch. “Approve 1 and 3; change 2” authorizes delivery of 1 and 3 only and revision of 2. A request to change an image does not approve the changed version before it is seen. Approval to build this skill or “go ahead and make the ads” does not approve unseen creatives. “Approved but don't upload” defers all writes. Ask only when the scope of approval is genuinely ambiguous.

Once artwork approval is clear, the established workflow authorizes upload; do not ask a second routine permission question. For changed images, show corrected versions for approval. Preserve approval of unchanged images. Do not infer approval from elapsed time or from your own QA.

## Find/create the destination

The destination is always the client's existing `01 Ads/Image Ads` folder (see **Drive output location** in SKILL.md).

1. Reconfirm the client folder's observed ID and identity under Zino Projects > Active, by the name Arhaan gave. The reference collection is never a client output destination.
2. List the client folder's `01 Ads` folder immediately before uploading and use its exact `Image Ads` child. Do not reuse a similarly named folder elsewhere, create an `Image Ad Designs` folder, or create a duplicate due to a stale listing.
3. Only if `01 Ads` or `Image Ads` is genuinely missing, create it with that exact template name and tell Arhaan. If two indistinguishable destinations exist, inspect contents and use a clearly established one or ask which; do not silently merge/delete them.
4. Keep final images directly in `Image Ads`. Do not create a `Production Records` folder on Drive; the production record stays on the box unless Arhaan asks for it on Drive.

## Upload exact approved assets

Discover current Drive upload/update schemas and the supported runtime file transport. Pass an observed supported local path/file reference as required by the live tool; do not invent a URI or paste base64/signed download credentials. Retrieve the exact auto-saved generated artifact when a local path is unavailable. If only a new generation can replace a lost approved image, preview the replacement for approval.

Use a short, plain filename such as `Ad 03 Angle 1x1.png`, adding `v02`, `v03` only for a new approved revision. Preserve a supported original high-quality image format; do not rename JPEG bytes to PNG. Follow requested resolution and verified dimensions. Do not claim 4K or a particular pixel size without checking. Keep existing versions; choose the next available version when an approved revision is new.

Before uploading each item, check the box production record and the files in `Image Ads` to ensure the same approved bytes were not already uploaded. Same filenames with different content are not duplicates; identical approved bytes under a renamed file can be. An interrupted upload may have succeeded: verify before retrying to avoid duplicate files.

Upload only user-approved, QA-passed final images. Do not upload unapproved alternatives, source portraits/logos, rejected drafts, temporary crops, prompts, contact sheets or a recreated copy document. Upload a contact sheet only if specifically requested and approved.

Verify each output through returned metadata/readback: actual file ID/URL, correct direct parent, image MIME type, nonzero size, and content hash/download comparison if available or needed to resolve identity. A tool acceptance message alone is insufficient evidence of correct placement. Update the record only with verified information. Save the run's record on the box (client project folder under `/workspace/`) and verify it too. Do not invent a successful upload record for a failed file.

For partial failure, retain completed uploads, report actual counts and retry only missing/failed items within the authorized scope. If images uploaded but the record failed, say that tracking is incomplete; do not re-upload images to fix the record. Preserve source organization, sharing settings and unrelated files. Do not publish to Meta, change permissions or message anyone.

## Completion message

Return the uploaded count and verified `01 Ads/Image Ads` folder link. Example: “Uploaded the 3 approved creatives to [Image Ads]. Ad 2 is still awaiting your review.” Keep messages factual and brief. Before approval, state which previews are ready and ask for creative approval under the user's workflow; never claim they are already in Drive.
