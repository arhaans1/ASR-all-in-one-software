import { emailLogoPreview } from "@asr/core/email-footer";

/**
 * How the logo shows in emails (docs/ARCHITECTURE.md "Email logos in dark mode"): in light mode, in Gmail's dark mode
 * (the logo on its own panel, white or dark grey from the logo's brightness) and in mail apps that follow dark mode
 * (the uploaded dark-mode logo, else the automatic copy). The pictures come from /api/email/logo, as in emails.
 */
export function EmailLogoPreview({ logoUrl, logoUrlDark, name }: { logoUrl: string | null; logoUrlDark: string | null; name: string }) {
  const p = emailLogoPreview(logoUrl, logoUrlDark, "");
  if (!p.lightMode) return null;
  const tiles = [
    { label: "Light mode", src: p.lightMode, bg: "bg-white", text: "text-neutral-500" },
    { label: "Dark mode (Gmail)", src: p.gmailDarkMode, bg: "bg-[#1f1f1f]", text: "text-neutral-400" },
    { label: "Dark mode (Apple Mail)", src: p.appleMailDarkMode, bg: "bg-[#1f1f1f]", text: "text-neutral-400" },
  ];
  return (
    <div className="mt-6 border-t border-line pt-5">
      <p className="text-sm font-medium text-ink">How your logo looks in emails</p>
      <p className="mt-1 text-xs text-muted">
        The logo sits on its own panel (white, or dark grey for a light logo), so it stays visible in every mail app. Mail apps that follow dark mode show the dark-mode logo, or a light-text copy made automatically.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        {tiles.map((t) => (
          <figure key={t.label} className={`flex flex-col items-center gap-2 rounded-xl border border-line px-3 py-4 ${t.bg}`}>
            {t.src ? <img src={t.src} alt={`${name} logo, ${t.label.toLowerCase()}`} className="max-h-12 max-w-full object-contain" /> : null}
            <figcaption className={`text-xs ${t.text}`}>{t.label}</figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}
