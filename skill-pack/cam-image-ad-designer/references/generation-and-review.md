# Generation and visual review

## Prepare inputs

Inspect each source image before using it. Select the official logo variant suited to the background, the clearest relevant coach photo, the current approved bundle and any directly useful category image. Prefer original files. Read required input limits from the current image tool. Never substitute a filename/Drive page for actual reference pixels.

Treat background extraction, crop, wardrobe/pose changes and final composition as image-generation/editing operations. Use the built-in image tool unless the user explicitly authorized another editing method. Analysis tools may inspect dimensions, checksums, OCR or reduced previews; they must not silently become the production editor. Set genuine transparency when creating a cutout and preserve it in subsequent edits. Final ads normally have a complete designed background.

## Prompt scaffold

Fill this privately for each creative; omit unnecessary fields. Do not return a prompt pack in place of finished images.

```text
Use case: ads-marketing / identity-preserve / compositing, as appropriate
Asset: one finished static CAM ad, [ratio: 1:1, 9:16, or 3:4 to be trimmed to 4:5], [for 9:16 and 4:5: recomposition of the attached approved 1:1, same copy and design; for 9:16 keep text, CTA, logo and face out of the top 14% and bottom 35%]
Client and purchase goal: [current client, approved course purchase]
Audience and buying reason: [specific supported context]
Input roles:
- Original logo: preserve mark, spelling, proportions and colours.
- Original coach photograph(s): identity reference; preserve recognizable features.
- Approved product bundle: preserve cover artwork and real included items.
- Optional style reference: composition guidance only; exclude its words, people and branding.
Art direction: [composition, focal subject, mood, background, palette, type hierarchy]
Visible text, verbatim: [only approved on-image words, organized by placement]
Coach treatment: [crop/pose/clothing/background; what may change and must remain]
Asset treatment: [assets used and relative emphasis]
Finish: [readable at phone size, safe margins, natural lighting, tidy edges]
Invariants: [exact wording/price/course name, identity, logo and product fidelity]
Avoid: [specific likely failure, invented claims, caption/field labels on canvas]
```

If a long title is essential, wrap it rather than inventing an abbreviation. State exact amounts and punctuation. Do not include supporting documents verbatim when a grounded brief suffices. Preserve people and logo invariants across repair prompts. Use the original identity/brand reference again when drift occurs.

## QA acceptance

Inspect the actual generated image, including its corners and lower offer area. Check:

1. Copy: every required line, exact price, names, symbols, no duplicated/missing words and no internal labels. A mismatched word is a defect even if it looks plausible.
2. Identity: compare with the source portrait, including face shape, eyes, nose, mouth, apparent age, skin tone and distinctive traits. Reject a generic lookalike.
3. Brand: correct logo lettering/shape/colour and a recognizable, proportionate mark. Do not call a generated reproduction pixel-exact.
4. Product: approved cover art, true inclusions, no invented titles/boxes/devices suggesting additional deliverables. Respect a supplied complete-bundle image's composition.
5. Layout: clear reading order, whitespace, readable contrast, suitable line breaks, no awkward edge crops or overlap with the face.
6. Rendering: natural hands/body, clean cutout edges, consistent lighting, no accidental watermark, malformed props or garbled decorative text.
7. Format: actual requested ratio/dimensions, separate file for each ad, no contact sheet substituted for individual deliverables.
8. Batch: meaningful variation and consistent client identity, correct concept-to-image association.

Inspect at both full resolution and mobile scale. OCR is supplementary; failed/uncertain OCR should lead to visual inspection, not automatic acceptance or rejection. Compare face and logo visually, not through invented similarity scores. Record factual defects and actual review outcome privately.

For a localized failure, edit that element while keeping the approved rest. Recheck the full image after repair because edits can introduce drift elsewhere. After two unsuccessful targeted repairs of the same material issue, retain the best valid work and explain the unresolved requirement. Do not generate indefinitely or claim a failure is finished. A quality-passed preview still needs the user's creative approval before Drive writes.
