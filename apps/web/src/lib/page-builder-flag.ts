/**
 * Whether a client account uses the page builder (docs/FUNNELS.md "Page builder"): PAGE_BUILDER unset or "all" (on
 * everywhere), "off", or a comma-separated list of client account ids. The same rule as the page editor's default
 * (`builderChosen` in the page editor route); Build with AI's blocks builds make page trees on these accounts
 * (docs/AI-BUILDER.md).
 */
export function pageBuilderOn(subAccountId: string): boolean {
  const flag = (process.env.PAGE_BUILDER ?? "").trim();
  if (!flag || flag === "all") return true;
  if (flag === "off") return false;
  return flag.split(",").map((s) => s.trim()).includes(subAccountId);
}
