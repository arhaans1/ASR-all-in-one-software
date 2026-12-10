import { AUDIT_CATEGORIES, auditGrade, type AuditCategory, type ProspectAudit } from "@asr/core";

const CATEGORY_KEYS = Object.keys(AUDIT_CATEGORIES) as AuditCategory[];
const tone = (score: number) => (score >= 80 ? "text-emerald-600" : score >= 50 ? "text-amber-600" : "text-red-600");
const ring = (score: number) => (score >= 80 ? "border-emerald-500" : score >= 50 ? "border-amber-500" : "border-red-500");

/**
 * The website audit as the prospect sees it (docs/PROSPECTING.md): the overall score, a score per area, and each check
 * with what was found and, for misses, how to fix it. Plain colours so it prints the same in light and dark mode.
 */
export function ProspectReport({ audit, agencyName }: { audit: ProspectAudit; agencyName: string }) {
  const r = audit.result;
  const missed = r.checks.filter((c) => !c.pass).length;
  return (
    <article className="space-y-6 text-[#0b0b10]" data-prospect-report="">
      <header className="flex flex-wrap items-center gap-6 rounded-xl border border-gray-200 bg-white p-6">
        <div className={`flex h-28 w-28 shrink-0 flex-col items-center justify-center rounded-full border-8 ${ring(r.scores.overall)}`} data-overall-score={r.scores.overall}>
          <span className={`text-3xl font-bold ${tone(r.scores.overall)}`}>{r.scores.overall}</span>
          <span className="text-xs text-gray-500">out of 100</span>
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Website audit</p>
          <h1 className="mt-1 text-2xl font-semibold">{audit.businessName}</h1>
          <p className="mt-1 break-all text-sm text-gray-600">{r.finalUrl}</p>
          <p className="mt-2 text-sm">
            <span className={`font-semibold ${tone(r.scores.overall)}`}>{auditGrade(r.scores.overall)}</span>
            {" · "}
            {missed === 0 ? "Every check passed." : `${missed} of ${r.checks.length} checks need attention.`}
          </p>
          <p className="mt-1 text-xs text-gray-500">
            Prepared by {agencyName} on {audit.createdAt.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" })}
          </p>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {CATEGORY_KEYS.map((k) => (
          <div key={k} className="rounded-xl border border-gray-200 bg-white p-4" data-category-score={k}>
            <p className="text-sm text-gray-600">{AUDIT_CATEGORIES[k]}</p>
            <p className={`mt-1 text-2xl font-semibold ${tone(r.scores[k])}`}>{r.scores[k]}%</p>
          </div>
        ))}
      </div>

      {CATEGORY_KEYS.map((k) => {
        const checks = r.checks.filter((c) => c.category === k);
        if (!checks.length) return null;
        return (
          <section key={k} className="break-inside-avoid rounded-xl border border-gray-200 bg-white">
            <h2 className="border-b border-gray-200 px-5 py-3 text-base font-semibold">{AUDIT_CATEGORIES[k]}</h2>
            <ul className="divide-y divide-gray-100">
              {checks.map((c) => (
                <li key={c.key} className="flex gap-3 px-5 py-3" data-check={c.key} data-pass={c.pass ? "yes" : "no"}>
                  <span aria-hidden className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${c.pass ? "bg-emerald-600" : "bg-red-600"}`}>
                    {c.pass ? "✓" : "✕"}
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium">
                      <span className="sr-only">{c.pass ? "Passed: " : "Needs work: "}</span>
                      {c.label}
                    </p>
                    <p className="text-sm text-gray-600">{c.detail}</p>
                    {!c.pass ? <p className="mt-1 text-sm text-gray-800"><span className="font-medium">How to fix: </span>{c.fix}</p> : null}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <p className="text-xs text-gray-500">
        Checked from the website's home page, robots.txt and sitemap.xml. Page download: {(r.loadMs / 1000).toFixed(1)} s, {Math.round(r.bytes / 1024)} KB of HTML.
      </p>
    </article>
  );
}
