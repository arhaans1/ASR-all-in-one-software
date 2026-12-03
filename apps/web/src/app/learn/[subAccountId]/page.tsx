import { studentCommunities, studentHome } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { GraduationCap, Users } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { currentStudent } from "@/lib/learn";
import { requestLinkAction, signOutAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "My courses", robots: { index: false } };

const GOOGLE_MESSAGES: Record<string, string> = {
  noaccess: "isn't enrolled here. Sign in with the Google account (or email) you used to sign up, or contact the business.",
  unverified: "Google didn't confirm that email address. Try another account or use the email link below.",
  cancelled: "Google sign-in was cancelled.",
  failed: "Google sign-in didn't work. Please try again, or use the email link below.",
  off: "Google sign-in isn't available right now. Use the email link below.",
};

export default async function LearnHome({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ expired?: string; google?: string; email?: string }> }) {
  const { subAccountId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) notFound();
  const contactId = await currentStudent(subAccountId);
  const home = contactId ? await withService(getDatabase(), (tx) => studentHome(tx, subAccountId, contactId)) : null;
  const groups = contactId && home?.student ? await withService(getDatabase(), (tx) => studentCommunities(tx, subAccountId, contactId)) : [];
  const color = home?.branding?.primaryColor ?? "#4f46e5";
  const sp = await searchParams;

  if (!home?.student) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f6f6f8] px-4 text-[#0b0b10]">
        <div className="w-full max-w-sm rounded-3xl bg-white p-8 shadow-sm ring-1 ring-black/5">
          <GraduationCap className="size-10 text-[#4f46e5]" />
          <h1 className="mt-4 text-2xl font-bold">Sign in to your courses</h1>
          <p className="mt-1 text-sm text-black/60">Use the Google account or email address you signed up with.</p>
          {sp.expired ? <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">That link has expired. Request a new one below.</p> : null}
          {sp.google && GOOGLE_MESSAGES[sp.google] ? (
            <p role="alert" className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              {sp.google === "noaccess" ? `${sp.email && /^[^\s@]{1,64}@[^\s@]{1,190}$/.test(sp.email) ? sp.email : "That Google account"} ${GOOGLE_MESSAGES.noaccess}` : GOOGLE_MESSAGES[sp.google]}
            </p>
          ) : null}
          <a href={`/learn/${subAccountId}/google`} className="mt-5 flex h-11 w-full items-center justify-center gap-3 rounded-xl border border-[#dadce0] bg-white text-[15px] font-medium text-[#3c4043] hover:bg-[#f8f9fa]">
            <svg viewBox="0 0 48 48" className="size-[18px]" aria-hidden="true">
              <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
              <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
              <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
            </svg>
            Continue with Google
          </a>
          <div className="mt-5 flex items-center gap-3 text-xs text-black/40"><span className="h-px flex-1 bg-black/10" /> or get an email link <span className="h-px flex-1 bg-black/10" /></div>
          <ActionForm action={requestLinkAction.bind(null, subAccountId)} className="mt-5 space-y-3">
            <label className="block text-sm font-medium">Email<input name="email" type="email" required autoComplete="email" className="mt-1.5 w-full rounded-xl border border-black/15 px-3.5 py-2.5 text-[15px] outline-none focus:border-[#4f46e5]" /></label>
            <SubmitButton className="w-full">Email me a sign-in link</SubmitButton>
          </ActionForm>
          <p className="mt-6 text-center text-xs text-black/40">
            <a href="/privacy" className="hover:underline">Privacy</a> · <a href="/terms" className="hover:underline">Terms</a>
          </p>
        </div>
      </main>
    );
  }
  return (
    <main className="min-h-screen bg-[#f6f6f8] text-[#0b0b10]">
      <header className="border-b border-black/5 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-5 py-4">
          <p className="font-semibold">{home.business_name}</p>
          <div className="flex items-center gap-4">
            <Link href={`/learn/${subAccountId}/account`} className="text-sm text-black/60 hover:text-black">My account</Link>
            <form action={signOutAction.bind(null, subAccountId)}><button className="text-sm text-black/60 hover:text-black">Sign out</button></form>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-5xl px-5 py-10">
        <h1 className="text-2xl font-bold">Welcome{home.student.first_name ? `, ${home.student.first_name}` : ""} 👋</h1>
        {groups.length ? (
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            {groups.map((g) => (
              <Link key={g.id} href={`/learn/${subAccountId}/community/${g.id}`} className="flex items-center gap-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5 hover:shadow-md">
                <span className="flex size-10 items-center justify-center rounded-xl text-white" style={{ backgroundColor: color }}><Users className="size-5" /></span>
                <span><span className="block font-semibold">{g.name}</span><span className="text-xs text-black/50">{g.kind === "general" ? "Community" : "Group"} · {g.members} members</span></span>
              </Link>
            ))}
          </div>
        ) : null}
        {home.courses.length ? <p className="mt-8 text-black/60">Your courses</p> : null}
        <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {home.courses.map((c) => {
            const pct = c.lessons ? Math.round((c.completed / c.lessons) * 100) : 0;
            return (
              <Link key={c.id} href={`/learn/${subAccountId}/c/${c.id}`} className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5 transition hover:shadow-md">
                <div className="aspect-video bg-cover bg-center" style={c.cover_image_url ? { backgroundImage: `url(${JSON.stringify(c.cover_image_url)})` } : { background: `linear-gradient(135deg, ${color}33, ${color}0d)` }} />
                <div className="p-4">
                  <p className="font-semibold">{c.title}</p>
                  <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-black/5"><div className="h-full" style={{ width: `${pct}%`, backgroundColor: color }} /></div>
                  <p className="mt-1.5 text-xs text-black/50">{c.completed} of {c.lessons} lessons · {pct}%</p>
                </div>
              </Link>
            );
          })}
          {home.courses.length === 0 && groups.length === 0 ? <p className="text-sm text-black/60">You don't have access to any courses or communities right now.</p> : null}
        </div>
      </div>
    </main>
  );
}
