/**
 * Official brand marks for "Connect X" buttons and integration cards, drawn as inline SVG (no requests, crisp at any
 * size). Colours and shapes follow each brand's guidelines: never recoloured, stretched or redrawn. Shapes come from
 * the brands' own icons (Google Calendar's 2020 app icon, Microsoft's four squares, Zoom's 2022 app icon) and from
 * Simple Icons (CC0) for Facebook, WhatsApp, YouTube, Razorpay and Stripe. Each is decorative (aria-hidden): the button text
 * names the service.
 */
type LogoProps = { className?: string };
const base = (className?: string) => ({ className: className ?? "size-5", "aria-hidden": true as const, focusable: "false" as const });

export function GoogleCalendarLogo({ className }: LogoProps) {
  return (
    <svg viewBox="0 0 200 200" {...base(className)} data-logo="google-calendar">
      <g transform="translate(3.75 3.75)">
        <path fill="#fff" d="M148.882 43.618l-47.368-5.263-57.895 5.263-5.264 52.632 5.263 52.632 52.632 6.579 52.632-6.579 5.263-53.947z" />
        <path fill="#1A73E8" d="M65.211 125.276c-3.934-2.658-6.658-6.539-8.145-11.671l9.132-3.763c.829 3.158 2.276 5.605 4.342 7.342 2.053 1.737 4.553 2.592 7.474 2.592 2.987 0 5.553-.908 7.697-2.724s3.224-4.132 3.224-6.934c0-2.868-1.132-5.211-3.395-7.026s-5.105-2.724-8.5-2.724h-5.276v-9.039H76.5c2.921 0 5.382-.789 7.382-2.368 2-1.579 3-3.737 3-6.487 0-2.447-.895-4.395-2.684-5.855s-4.053-2.197-6.803-2.197c-2.684 0-4.816.711-6.395 2.145s-2.724 3.197-3.447 5.276l-9.039-3.763c1.197-3.395 3.395-6.395 6.618-8.987 3.224-2.592 7.342-3.895 12.342-3.895 3.697 0 7.026.711 9.974 2.145 2.947 1.434 5.263 3.421 6.934 5.947 1.671 2.539 2.5 5.382 2.5 8.539 0 3.224-.776 5.947-2.329 8.184-1.553 2.237-3.461 3.947-5.724 5.145v.539c2.987 1.25 5.421 3.158 7.342 5.724 1.908 2.566 2.868 5.632 2.868 9.211s-.908 6.776-2.724 9.579c-1.816 2.803-4.329 5.013-7.513 6.618-3.197 1.605-6.789 2.421-10.776 2.421-4.618.013-8.881-1.316-12.815-3.974zM121.25 79.961l-9.974 7.25-5.013-7.605 17.987-12.974h6.895v61.197h-9.895z" />
        <path fill="#EA4335" d="M148.882 196.25l47.368-47.368-23.684-10.526-23.684 10.526-10.526 23.684z" />
        <path fill="#34A853" d="M33.092 172.566l10.526 23.684h105.263v-47.368H43.618z" />
        <path fill="#4285F4" d="M12.039-3.75C3.316-3.75-3.75 3.316-3.75 12.039v136.842l23.684 10.526 23.684-10.526V43.618h105.263l10.526-23.684L148.882-3.75z" />
        <path fill="#188038" d="M-3.75 148.882v31.579c0 8.724 7.066 15.789 15.789 15.789h31.579v-47.368z" />
        <path fill="#FBBC04" d="M148.882 43.618v105.263h47.368V43.618l-23.684-10.526z" />
        <path fill="#1967D2" d="M196.25 43.618V12.039c0-8.724-7.066-15.789-15.789-15.789h-31.579v47.368z" />
      </g>
    </svg>
  );
}

/** Microsoft's four squares (used for "Sign in with Microsoft" / Outlook calendar). */
export function MicrosoftLogo({ className }: LogoProps) {
  return (
    <svg viewBox="0 0 23 23" {...base(className)} data-logo="microsoft">
      <path fill="#F25022" d="M1 1h10v10H1z" />
      <path fill="#7FBA00" d="M12 1h10v10H12z" />
      <path fill="#00A4EF" d="M1 12h10v10H1z" />
      <path fill="#FFB900" d="M12 12h10v10H12z" />
    </svg>
  );
}

/** Zoom's app icon: the white camera on Zoom Blue (#0B5CFF), rounded square. */
export function ZoomLogo({ className }: LogoProps) {
  return (
    <svg viewBox="0 0 24 24" {...base(className)} data-logo="zoom">
      <rect width="24" height="24" rx="5.5" fill="#0B5CFF" />
      <rect x="4.6" y="7.6" width="10" height="8.8" rx="2.2" fill="#fff" />
      <path fill="#fff" d="M15.6 10.9l2.9-2.1c.6-.4 1-.2 1 .5v5.4c0 .7-.4.9-1 .5l-2.9-2.1z" />
    </svg>
  );
}

export function YouTubeLogo({ className }: LogoProps) {
  return (
    <svg viewBox="0 0 24 24" {...base(className)} data-logo="youtube">
      <path fill="#fff" d="M9 8h7v8H9z" />
      <path fill="#FF0000" d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
    </svg>
  );
}

/** Facebook's "f" in its blue circle; `inverse` is the white circle for the blue "Continue with Facebook" button. */
export function FacebookLogo({ className, inverse }: LogoProps & { inverse?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" {...base(className)} data-logo="facebook">
      {inverse ? null : <circle cx="12" cy="12" r="11" fill="#fff" />}
      <path fill={inverse ? "#fff" : "#0866FF"} d="M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z" />
    </svg>
  );
}

export function WhatsAppLogo({ className }: LogoProps) {
  return (
    <svg viewBox="0 0 24 24" {...base(className)} data-logo="whatsapp">
      <path fill="#fff" d="M12 2.2a9.8 9.8 0 1 1 0 19.6 9.8 9.8 0 0 1 0-19.6z" />
      <path fill="#25D366" d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" />
    </svg>
  );
}

export function RazorpayLogo({ className }: LogoProps) {
  return (
    <svg viewBox="0 0 24 24" {...base(className)} data-logo="razorpay">
      <path fill="#3395FF" d="M22.436 0l-11.91 7.773-1.174 4.276 6.625-4.297L11.65 24h4.391l6.395-24z" />
      <path fill="#072654" d="M14.26 10.098L3.389 17.166 1.564 24h9.008l3.688-13.902Z" />
    </svg>
  );
}

/** Stripe's "S" in white on Stripe's blurple (#635BFF), as on its app icon. */
export function StripeLogo({ className }: LogoProps) {
  return (
    <svg viewBox="0 0 24 24" {...base(className)} data-logo="stripe">
      <rect width="24" height="24" rx="5.5" fill="#635BFF" />
      <g transform="translate(4.1 4.2) scale(0.65)">
        <path fill="#fff" d="M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z" />
      </g>
    </svg>
  );
}

export const CALENDAR_LOGOS = { google: GoogleCalendarLogo, microsoft: MicrosoftLogo } as const;
