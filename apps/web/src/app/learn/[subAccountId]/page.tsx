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

export default async function LearnHome({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ expired?: string }> }) {
  const { subAccountId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) notFound();
  const contactId = await currentStudent(subAccountId);
  const home = contactId ? await withService(getDatabase(), (tx) => studentHome(tx, subAccountId, contactId)) : null;
  const groups = contactId && home?.student ? await withService(getDatabase(), (tx) => studentCommunities(tx, subAccountId, contactId)) : [];
  const color = home?.branding?.primaryColor ?? "#4f46e5";

  if (!home?.student) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f6f6f8] px-4 text-[#0b0b10]">
        <div className="w-full max-w-sm rounded-3xl bg-white p-8 shadow-sm ring-1 ring-black/5">
          <GraduationCap className="size-10 text-[#4f46e5]" />
          <h1 className="mt-4 text-2xl font-bold">Sign in to your courses</h1>
          <p className="mt-1 text-sm text-black/60">Enter the email you used to sign up. We'll email you a sign-in link.</p>
          {(await searchParams).expired ? <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">That link has expired. Request a new one below.</p> : null}
          <ActionForm action={requestLinkAction.bind(null, subAccountId)} className="mt-5 space-y-3">
            <label className="block text-sm font-medium">Email<input name="email" type="email" required autoComplete="email" className="mt-1.5 w-full rounded-xl border border-black/15 px-3.5 py-2.5 text-[15px] outline-none focus:border-[#4f46e5]" /></label>
            <SubmitButton className="w-full">Email me a sign-in link</SubmitButton>
          </ActionForm>
        </div>
      </main>
    );
  }
  return (
    <main className="min-h-screen bg-[#f6f6f8] text-[#0b0b10]">
      <header className="border-b border-black/5 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-5 py-4">
          <p className="font-semibold">{home.business_name}</p>
          <form action={signOutAction.bind(null, subAccountId)}><button className="text-sm text-black/60 hover:text-black">Sign out</button></form>
        </div>
      </header>
      <div className="mx-auto max-w-5xl px-5 py-10">
        <h1 className="text-2xl font-bold">Welcome{home.student.first_name ? `, ${home.student.first_name}` : ""} 👋</h1>
        {groups.length ? (
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            {groups.map((g) => (
              <Link key={g.id} href={`/learn/${subAccountId}/community/${g.id}`} className="flex items-center gap-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5 hover:shadow-md">
                <span className="flex size-10 items-center justify-center rounded-xl text-white" style={{ backgroundColor: color }}><Users className="size-5" /></span>
                <span><span className="block font-semibold">{g.name}</span><span className="text-xs text-black/50">Community · {g.members} members</span></span>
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
