import { agencyAppBrand, parseAppManifestQuery, type AppDomainBrand } from "@asr/core";
import { CheckCircle2, Mail, MessageCircle } from "lucide-react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { cn, Field } from "@/components/ui";
import { sendPasswordReset, sendSignInLinkAction, signIn, signInWithGoogle, signUp } from "./actions";
import { ForwardLinkHash } from "../auth/set-password/forward-hash";
import { GoogleButton } from "@/components/google-button";
import { InvitePhoneField } from "@/components/invite-phone-field";
import { appDomainBrand } from "@/lib/app-domain";
import { requestHost } from "@/lib/hosts";
import { nativeApp } from "@/lib/native-app";
import { appWhatsAppCodes } from "@/lib/whatsapp-otp";
import { appMetadataFor, appViewport } from "@/lib/pwa";
import { APP_BRAND_COOKIE, readAppBrandCookie } from "@/lib/app-brand-cookie";
import { authErrorKind } from "@/lib/auth-error";
import { invitationFor, usedInvitationFor } from "@/lib/login-codes";
import { agencySignupAllowed } from "@/lib/session";
import { CodeSignIn } from "./code-sign-in";

export const viewport = appViewport;

/** On an agency's own app domain (white-label), the sign-in page carries its name, logo and colour. */
async function agencyBrand(): Promise<AppDomainBrand | null> {
  return appDomainBrand(requestHost(await headers()));
}

export async function generateMetadata() {
  const brand = await agencyBrand();
  if (!brand) {
    // An installed agency app keeps its icon and name here too: the brand its screens remembered in this browser.
    const remembered = readAppBrandCookie((await cookies()).get(APP_BRAND_COOKIE)?.value);
    return { ...appMetadataFor(parseAppManifestQuery(new URLSearchParams(remembered))), title: "Sign in" };
  }
  const app = appMetadataFor(agencyAppBrand({ name: brand.name, branding: { logoUrl: brand.logoUrl, primaryColor: brand.primaryColor } }));
  return { ...app, title: { absolute: `Sign in · ${brand.name}` } };
}

/** Everyone signs in here (agencies, their clients, every business on the platform), so the copy speaks to any business. */
const POINTS = [
  "Automate everything — workflows, follow-ups, WhatsApp, email & SMS",
  "All your funnels, websites, and booking calendars in one place",
  "Your courses, memberships, and community in one place",
  "Automate and track your Meta ads from click to revenue",
  "CRM, contacts, pipelines, and unified inbox under one roof",
];

/**
 * ASR Media Pro's own badge (the "ASR" monogram in a circle, no wordmark, so the name sits beside it), bundled in
 * public/brand so the sign-in page needs no other host: white badge for dark backgrounds, black one for light.
 */
const ASR_LOGO_ON_DARK = "/brand/asr-media-pro-on-dark.png";
const ASR_LOGO_ON_LIGHT = "/brand/asr-media-pro-on-light.png";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string; mode?: string; method?: string; error_code?: string; error_description?: string }>;
}) {
  const sp = await searchParams;
  const { next = "/", mode } = sp;
  // Supabase's own error params (when it redirects straight here) count too.
  const error = sp.error_description || sp.error_code ? (authErrorKind(new URLSearchParams(sp as Record<string, string>)) ?? sp.error) : sp.error;
  const brand = await agencyBrand();
  const name = brand?.name ?? "ASR Media Pro";
  const mark = brand?.logoUrl ? (
    <img src={brand.logoUrl} alt="" className="max-h-9 max-w-[120px] object-contain" />
  ) : brand ? (
    <span className="flex size-9 items-center justify-center rounded-lg bg-white/15 ring-1 ring-white/25">{name.slice(0, 1).toUpperCase()}</span>
  ) : (
    <img src={ASR_LOGO_ON_DARK} alt="" width={40} height={40} fetchPriority="high" className="size-10 rounded-full" />
  );
  // A pending invitation behind next=/invite/<token> or /admin/join/<token> (docs/ARCHITECTURE.md "Invitations on
  // /login"): its own email is the only one this page then takes (Google, a code, a password or a new password).
  const invite = await invitationFor(next).catch(() => null);
  const inviteLink = next.startsWith("/invite/") || next.startsWith("/admin/join/");
  // The person that link already put on the team: they only sign in, and it takes them there.
  const joined = inviteLink && !invite ? await usedInvitationFor(next).catch(() => null) : null;
  // In the ASR CRM phone app: no Google sign-in (Google refuses it inside apps) and no sign-in links by email (they
  // open in the phone's browser, not here). Codes and passwords both work. No open signup either: accounts are made
  // on the web (docs/MOBILE-APP.md "Signing in").
  const phoneApp = (await nativeApp()) !== null;
  // Open signup only with ALLOW_AGENCY_SIGNUP=true; otherwise accounts start from an invitation.
  const openSignup = agencySignupAllowed() && !invite && !phoneApp;
  const signup = mode === "signup" && (openSignup || !!invite);
  const forgot = mode === "forgot";
  const emailLink = mode === "link";
  // How to sign in (docs/ARCHITECTURE.md "Sign-in codes"): a 6-digit code by email (the default), on WhatsApp once
  // OTP_WHATSAPP_CHANNEL_ID is set (or, on an agency's own address, its own number is ready), or the email + password form ("Use your password instead").
  const whatsappOn = !invite && (await appWhatsAppCodes()).on;
  const method = sp.method === "password" ? "password" : sp.method === "whatsapp" && whatsappOn ? "whatsapp" : "email";
  /** A /login address with these params, keeping where to go after signing in. */
  const loginHref = (params: Record<string, string> = {}) => {
    const q = new URLSearchParams(params);
    if (next !== "/") q.set("next", next);
    const s = q.toString();
    return s ? `/login?${s}` : "/login";
  };
  if (mode === "signup" && !signup) redirect(loginHref());
  /** The invited email, prefilled and read-only (the server checks it against the invitation too). */
  const lockedEmail = invite ? { defaultValue: invite.email, readOnly: true, "aria-readonly": true, hint: "From your invitation" } : {};
  const otherWays = (links: [string, string][]) => (
    <p className="mt-5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-muted">
      {links.map(([label, href], i) => (
        <span key={href} className="inline-flex items-center gap-2">
          {i > 0 ? <span aria-hidden>·</span> : null}
          <Link href={href} className="hover:text-ink hover:underline">
            {label}
          </Link>
        </span>
      ))}
    </p>
  );

  return (
    <main className="grid min-h-screen lg:grid-cols-2">
      <section
        className="relative hidden overflow-hidden p-12 text-white lg:flex lg:flex-col lg:justify-between"
        style={{
          background: brand?.primaryColor
            ? `radial-gradient(120% 80% at 0% 0%, ${brand.primaryColor} 0%, color-mix(in srgb, ${brand.primaryColor} 70%, black) 55%, color-mix(in srgb, ${brand.primaryColor} 25%, black) 100%)`
            : "radial-gradient(120% 80% at 0% 0%, #3b82f6 0%, #1d4ed8 45%, #0b1a45 100%)",
        }}
      >
        <div className="flex items-center gap-2.5 text-lg font-semibold">
          {mark}
          {name}
        </div>
        <div>
          <h1 className="max-w-md text-4xl leading-tight font-semibold tracking-tight">Run and grow your entire business from one place.</h1>
          <ul className="mt-8 max-w-lg space-y-3.5">
            {POINTS.map((p) => (
              <li key={p} className="flex items-start gap-3 leading-snug text-pretty text-white/85">
                <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-white/70" /> {p}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-sm text-white/50">© {new Date().getFullYear()} {brand?.name ?? "ASR Media Pro"}</p>
        <div className="pointer-events-none absolute -right-24 -bottom-24 size-96 rounded-full bg-white/5 blur-2xl" />
      </section>

      <section className="flex items-center justify-center px-4 py-12 sm:px-8">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            {brand?.logoUrl ? (
              <img src={brand.logoUrl} alt={name} className="max-h-10 max-w-[160px] object-contain" />
            ) : !brand ? (
              <span className="flex items-center gap-2.5 text-lg font-semibold text-ink">
                <img src={ASR_LOGO_ON_LIGHT} alt="" width={40} height={40} data-logo="light" className="size-10 rounded-full" />
                <img src={ASR_LOGO_ON_DARK} alt="" width={40} height={40} data-logo="dark" className="size-10 rounded-full" />
                {name}
              </span>
            ) : (
              <span className="flex size-10 items-center justify-center rounded-xl bg-brand text-lg font-semibold text-white" style={brand?.primaryColor ? { background: brand.primaryColor } : undefined}>
                {name.slice(0, 1).toUpperCase()}
              </span>
            )}
          </div>
          <ForwardLinkHash />
          {forgot ? (
            <>
              <h2 className="text-2xl font-semibold tracking-tight text-ink">Set a new password</h2>
              <p className="mt-1 text-sm text-muted">We&apos;ll email you a link to choose a new password.</p>
              <ActionForm action={sendPasswordReset} className="mt-6 space-y-4">
                <Field label="Email" name="email" type="email" autoComplete="email" required />
                <SubmitButton className="w-full">Email me a link</SubmitButton>
              </ActionForm>
              <p className="mt-6 text-center text-sm">
                <Link href={loginHref({ method: "password" })} className="font-medium text-brand hover:underline">
                  Back to sign in
                </Link>
              </p>
            </>
          ) : emailLink ? (
            <>
              <h2 className="text-2xl font-semibold tracking-tight text-ink">Sign in with an email link</h2>
              <p className="mt-1 text-sm text-muted">We&apos;ll email you a link that signs you in, no password needed. It works once and expires soon.</p>
              <ActionForm action={sendSignInLinkAction} className="mt-6 space-y-4">
                <input type="hidden" name="next" value={next} />
                <Field label="Email" name="email" type="email" autoComplete="email" required />
                <SubmitButton className="w-full">Email me a sign-in link</SubmitButton>
              </ActionForm>
              <p className="mt-6 text-center text-sm">
                <Link href={loginHref()} className="font-medium text-brand hover:underline">
                  Back to sign in
                </Link>
              </p>
            </>
          ) : (
          <>
          {invite ? (
            <>
              <h2 className="text-2xl font-semibold tracking-tight text-ink">{signup ? "Create a password" : "Accept your invitation"}</h2>
              <p className="mt-1 text-sm text-muted">
                {signup ? (
                  <>
                    Make your account for <b className="font-medium text-ink">{invite.email}</b>
                    {invite.place ? <> to join {invite.place}</> : null}.
                  </>
                ) : (
                  <>
                    {phoneApp ? "Get" : "Sign in with Google or get"} a one-time code sent to <b className="font-medium text-ink">{invite.email}</b> to join
                    {invite.place ? <> {invite.place}</> : null}.
                  </>
                )}
              </p>
            </>
          ) : (
            <>
              <h2 className="text-2xl font-semibold tracking-tight text-ink">{signup ? "Create your account" : "Welcome back"}</h2>
              <p className="mt-1 text-sm text-muted">{signup ? "It takes less than a minute." : "Sign in to continue to your workspaces."}</p>
            </>
          )}

          {inviteLink && !invite ? (
            <div className="mt-6 flex gap-3 rounded-lg border border-line bg-surface-muted px-3 py-2.5 text-sm text-ink">
              <Mail className="mt-0.5 size-4 shrink-0 text-brand" />
              {joined ? (
                <span>
                  You&apos;re already on the team. Sign in as <b className="font-medium">{joined}</b>.
                </span>
              ) : (
                "This invitation link has expired or was already used. Sign in, or ask whoever invited you for a new link."
              )}
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="mt-6 rounded-lg bg-danger/10 px-3 py-2.5 text-sm text-danger">
              {error === "expired"
                ? "That sign-in took too long and expired. Please press Continue with Google again."
                : error === "google"
                  ? "Google sign-in didn't work. Please try again."
                  : error === "email_change"
                    ? "That email change link is invalid, was already used or has expired. Sign in and start the change again from My profile."
                    : error === "session_ended"
                      ? "You were signed out (in another window or on another device). Sign in again to carry on."
                      : "That sign-in link is invalid or has expired. Please sign in again."}
            </p>
          ) : null}

          {phoneApp ? null : (
            <>
              <form action={signInWithGoogle} className="mt-6">
                <input type="hidden" name="next" value={next} />
                <GoogleButton />
              </form>
              <div className="mt-6 flex items-center gap-3 text-xs text-muted">
                <span className="h-px flex-1 bg-line" /> or <span className="h-px flex-1 bg-line" />
              </div>
            </>
          )}

          {signup ? (
            <>
              <ActionForm action={signUp} className="mt-6 space-y-4" successMessage="Check your email for a confirmation link.">
                <input type="hidden" name="next" value={next} />
                <Field label="Your name" name="fullName" autoComplete="name" required />
                <Field label="Email" name="email" type="email" autoComplete="email" required {...lockedEmail} />
                {/* From an invitation, the number is the one they were invited with. */}
                {invite ? null : <InvitePhoneField help="You can sign in with a WhatsApp code sent to this number." />}
                <Field label="Password" name="password" type="password" autoComplete="new-password" minLength={8} required hint="8+ characters" />
                <SubmitButton className="w-full">Create account</SubmitButton>
              </ActionForm>
              <p className="mt-6 text-center text-sm text-muted">
                Already have an account?{" "}
                <Link href={loginHref()} replace className="font-medium text-brand hover:underline">
                  Sign in
                </Link>
              </p>
            </>
          ) : method === "password" ? (
            <>
              <ActionForm action={signIn} className="mt-6 space-y-4">
                <input type="hidden" name="next" value={next} />
                <Field label="Email" name="email" type="email" autoComplete="email" required {...lockedEmail} />
                <Field label="Password" name="password" type="password" autoComplete="current-password" required />
                <SubmitButton className="w-full">Sign in</SubmitButton>
                <p className="text-center text-sm">
                  <Link href="/login?mode=forgot" className="text-muted hover:text-ink hover:underline">
                    Forgot password?
                  </Link>
                </p>
              </ActionForm>
              {otherWays(
                invite
                  ? [
                      ["Get an email code instead", loginHref()],
                      ["Create a password instead", loginHref({ mode: "signup" })],
                    ]
                  : [
                      ["Sign in with an email code instead", loginHref()],
                      ...(phoneApp ? [] : [["Send a sign-in link", loginHref({ mode: "link" })] as [string, string]]),
                    ],
              )}
            </>
          ) : (
            <>
              {whatsappOn ? (
                <nav aria-label="Get your code by" className="mt-6 grid grid-cols-2 gap-1.5 text-sm font-medium">
                  {(
                    [
                      ["email", "Email", Mail],
                      ["whatsapp", "WhatsApp", MessageCircle],
                    ] as const
                  ).map(([m, label, Icon]) => (
                    <Link
                      key={m}
                      href={loginHref(m === "email" ? {} : { method: m })}
                      replace
                      aria-current={method === m ? "page" : undefined}
                      className={cn(
                        "inline-flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 transition",
                        method === m ? "border-brand/40 bg-brand-soft text-ink" : "border-line text-muted hover:border-line-strong hover:text-ink",
                      )}
                    >
                      <Icon aria-hidden className="size-4 shrink-0" /> {label}
                    </Link>
                  ))}
                </nav>
              ) : null}
              <CodeSignIn key={method} channel={method} next={next} lockedEmail={invite?.email} />
              {otherWays(
                invite
                  ? [
                      ["Use your password instead", loginHref({ method: "password" })],
                      ["Create a password instead", loginHref({ mode: "signup" })],
                    ]
                  : [
                      ...(phoneApp ? [] : [["Send a sign-in link", loginHref({ mode: "link" })] as [string, string]]),
                      ["Use your password instead", loginHref({ method: "password" })],
                    ],
              )}
            </>
          )}
          {!signup && openSignup ? (
            <p className="mt-8 text-center text-sm text-muted">
              New here?{" "}
              <Link href={loginHref({ mode: "signup" })} className="font-medium text-brand hover:underline">
                Create an account
              </Link>
            </p>
          ) : null}
          </>
          )}
          <p className="mt-10 text-center text-xs text-muted">
            <Link href="/privacy" className="hover:text-ink hover:underline">Privacy policy</Link>
            <span className="mx-2">·</span>
            <Link href="/terms" className="hover:text-ink hover:underline">Terms of service</Link>
          </p>
        </div>
      </section>
    </main>
  );
}
