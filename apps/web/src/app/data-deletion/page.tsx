import { verifyDeletionCode } from "@asr/core";
import { LegalPage } from "@/components/legal/legal-page";

export const dynamic = "force-dynamic";
export const metadata = { title: "Data deletion", description: "How to delete your Facebook and Instagram data from ASR All-in-One, and the status of a deletion request." };

const fmt = (d: Date) => d.toLocaleString("en-IN", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Kolkata" }) + " IST";

/** Public: the data deletion instructions, and (with ?code=) the status of a request Meta sent us. */
export default async function DataDeletionPage({ searchParams }: { searchParams: Promise<{ code?: string | string[] }> }) {
  const raw = (await searchParams).code;
  const code = typeof raw === "string" ? raw.slice(0, 100) : null;
  const status = code ? verifyDeletionCode(code) : null;
  return (
    <LegalPage title="Data deletion" updated="8 December 2026">
      {code ? (
        status ? (
          <div className="mt-6 rounded-2xl bg-emerald-50 p-5 text-emerald-900 ring-1 ring-emerald-200">
            <p className="!mt-0 font-semibold !text-emerald-900">Deletion completed</p>
            <p className="!mt-1 !text-emerald-900/80">
              Confirmation code <span className="font-mono">{code}</span>. We received this request on {fmt(status.at)} and completed it straight away:{" "}
              {status.accounts === 0
                ? "no Facebook Pages or Instagram accounts connected by you were stored."
                : `${status.accounts} connected Facebook Page${status.accounts === 1 ? "" : "s"} / Instagram account${status.accounts === 1 ? " was" : "s were"} disconnected and the access tokens deleted.`}
            </p>
          </div>
        ) : (
          <div className="mt-6 rounded-2xl bg-amber-50 p-5 text-amber-900 ring-1 ring-amber-200">
            <p className="!mt-0 font-semibold !text-amber-900">We couldn’t find that confirmation code</p>
            <p className="!mt-1 !text-amber-900/80">
              Check the link Facebook gave you, or email <a href="mailto:asrmediapro@gmail.com">asrmediapro@gmail.com</a> with the code and we’ll look it up.
            </p>
          </div>
        )
      ) : null}

      <p>
        ASR All-in-One (operated by ASR Media Pro) lets businesses connect their Facebook Pages and Instagram professional accounts to schedule posts, reply to comments and messages, and see insights. This page
        explains how to remove that connection and the data we keep for it.
      </p>

      <h2>Remove the app from Facebook (automatic)</h2>
      <ul>
        <li>On Facebook, open Settings &amp; privacy → Settings → Security and login → Business integrations (or Apps and websites).</li>
        <li>Find our app, select Remove, and confirm. To also ask for your data to be deleted, use “Send request” under Data deletion requests.</li>
      </ul>
      <p>
        Facebook tells us automatically. We then disconnect every Facebook Page and Instagram account you connected, in every workspace, and delete their access tokens, along with scheduled posts that
        were waiting to go out to them and the links between those accounts and people’s comments and messages. Facebook shows you a confirmation code and a link back to this page with the status.
      </p>

      <h2>Disconnect inside the app</h2>
      <p>Anyone who manages a workspace can disconnect an account at any time in Social planner → Accounts → Disconnect. This deletes the stored access token straight away.</p>

      <h2>Other data</h2>
      <p>
        Comments and messages that were already received stay in the business’s Conversations inbox: the business (our customer) controls that data. To ask for it, or for anything else we hold about you, to be
        deleted, email <a href="mailto:asrmediapro@gmail.com">asrmediapro@gmail.com</a>. Deletion requests are completed within 7 days. See the <a href="/privacy">privacy policy</a> for details.
      </p>
    </LegalPage>
  );
}
