import { unsubscribe, verifyUnsubscribeToken } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { CheckCircle2 } from "lucide-react";
import { notFound, redirect } from "next/navigation";

export const dynamic = "force-dynamic";
export const metadata = { title: { absolute: "Unsubscribe" }, robots: { index: false } };

/** Public unsubscribe page (link in every broadcast email). Asks once, then confirms. */
export default async function UnsubscribePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string }> }) {
  const { token } = await params;
  if (!verifyUnsubscribeToken(token)) notFound();
  const done = (await searchParams).done === "1";
  const action = async () => {
    "use server";
    await withService(getDatabase(), (tx) => unsubscribe(tx, token));
    redirect(`/u/${token}?done=1`);
  };
  return (
    <main data-light-page="" className="flex min-h-screen items-center justify-center bg-[#f6f6f8] px-4 text-[#0b0b10]">
      <div className="w-full max-w-md rounded-3xl bg-white p-8 text-center shadow-sm ring-1 ring-black/5">
        {done ? (
          <>
            <CheckCircle2 className="mx-auto size-12 text-emerald-500" />
            <h1 className="mt-4 text-2xl font-bold">You're unsubscribed</h1>
            <p className="mt-2 text-black/60">You won't get marketing emails from us any more.</p>
          </>
        ) : (
          <form action={action}>
            <h1 className="text-2xl font-bold">Unsubscribe from emails?</h1>
            <p className="mt-2 text-black/60">You'll stop receiving marketing emails. Appointment messages may still reach you.</p>
            <button type="submit" className="mt-6 w-full rounded-xl bg-[#0b0b10] px-5 py-3 font-semibold text-white hover:bg-black/80">Unsubscribe</button>
          </form>
        )}
      </div>
    </main>
  );
}
