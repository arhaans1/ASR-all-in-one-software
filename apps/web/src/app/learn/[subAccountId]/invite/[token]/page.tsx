import { portalInvite } from "@asr/core";
import type { Metadata } from "next";
import type { CSSProperties } from "react";
import { Users } from "lucide-react";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { portalViewer, portalService } from "@/lib/learn";
import { portalBase, portalHome } from "@/lib/portal-base";
import { brandFor } from "../../_ui/load";
import { brandColor, LegalLinks, PortalLogo } from "../../_ui/shell";
import { inviteJoinAction, memberInviteJoinAction } from "../../actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "You're invited", robots: { index: false } };

const input = "mt-1.5 w-full rounded-xl border border-black/15 px-3.5 py-2.5 text-base outline-none focus:border-black/40";

/**
 * An invite link to the main community or a group (docs/COURSES.md "Invite links"). Signed out: name and email, and a
 * sign-in link by email. Signed in: one click. The link works even when the space's joining is closed or by request.
 */
export default async function InvitePage({ params }: { params: Promise<{ subAccountId: string; token: string }> }) {
  const { subAccountId, token } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) notFound();
  const brand = await brandFor(subAccountId);
  if (!brand) notFound();
  const invite = await portalService((tx) => portalInvite(tx, subAccountId, token)).catch((error) => {
    console.error("invite page failed", error);
    return null;
  });
  const viewer = await portalViewer(subAccountId);
  const base = await portalBase(subAccountId);
  const color = brandColor({ branding: { primaryColor: brand.primaryColor ?? undefined } });
  const works = invite?.state === "ok";
  return (
    <main className="relative isolate flex min-h-screen flex-col items-center bg-[var(--portal-canvas,#f6f6f8)] px-4 py-10 text-[var(--portal-ink,#0b0b10)]" style={{ "--brand": color } as CSSProperties}>
      <section data-testid="portal-invite" className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
        {works && invite.coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={invite.coverUrl} alt="" className="aspect-[16/6] w-full object-cover" />
        ) : null}
        <div className="p-6 sm:p-8">
          <div className="flex items-center gap-3">
            {works && invite.iconUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={invite.iconUrl} alt="" className="size-12 shrink-0 rounded-xl object-cover" />
            ) : brand.logoUrl ? (
              <PortalLogo logo={brand.logoUrl} dark={brand.logoDarkUrl} alt={brand.businessName} className="h-12 max-w-[140px] object-contain" />
            ) : (
              <span className="flex size-12 shrink-0 items-center justify-center rounded-xl" style={{ backgroundColor: `${color}14` }}>
                <Users className="size-6" style={{ color: "var(--primary-ink)" }} aria-hidden="true" />
              </span>
            )}
            <div className="min-w-0">
              <p className="text-sm text-[var(--muted)]">{brand.businessName}</p>
              <h1 className="text-xl font-bold tracking-tight">{works ? `Join ${invite.name}` : "Invite link"}</h1>
            </div>
          </div>
          {!works ? (
            <>
              <p data-testid="invite-off" className="mt-5 rounded-xl bg-amber-50 px-3.5 py-3 text-sm text-amber-800">This invite link no longer works. Ask the person who shared it for a new one.</p>
              <a href={portalHome(base)} className="mt-5 flex h-11 w-full items-center justify-center rounded-xl border border-black/15 text-[15px] font-medium">Go to {brand.businessName}</a>
            </>
          ) : (
            <>
              {invite.description ? <p className="mt-4 whitespace-pre-line text-[15px] leading-relaxed text-[var(--text-soft)]">{invite.description}</p> : null}
              {viewer?.preview ? (
                <p className="mt-5 rounded-xl bg-black/[0.04] px-3.5 py-3 text-sm text-[var(--text-soft)]">You&apos;re previewing as a member, so joining is off here.</p>
              ) : viewer ? (
                <ActionForm action={memberInviteJoinAction.bind(null, subAccountId, token)} className="mt-5">
                  <SubmitButton className="w-full">Join {invite.kind === "general" ? "the community" : "the group"}</SubmitButton>
                </ActionForm>
              ) : (
                <ActionForm action={inviteJoinAction.bind(null, subAccountId, token)} className="mt-5 space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <label className="block text-sm font-medium">First name<input name="firstName" required maxLength={100} autoComplete="given-name" className={input} /></label>
                    <label className="block text-sm font-medium">Last name<input name="lastName" maxLength={100} autoComplete="family-name" className={input} /></label>
                  </div>
                  <label className="block text-sm font-medium">Email<input name="email" type="email" required maxLength={254} autoComplete="email" className={input} /></label>
                  {/* Left empty by people; bots fill it in. */}
                  <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
                  <SubmitButton className="w-full">Join</SubmitButton>
                  <p className="text-center text-[13px] text-[var(--muted)]">We&apos;ll email you a link to sign in. Already a member? Use the same email.</p>
                </ActionForm>
              )}
            </>
          )}
        </div>
      </section>
      <LegalLinks legal={brand} className="mt-6" />
    </main>
  );
}
