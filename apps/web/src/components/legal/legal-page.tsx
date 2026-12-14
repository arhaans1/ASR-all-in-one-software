import { IntentLink as Link } from "@/components/intent-link";
import type { ReactNode } from "react";

/** Shared layout for the public legal pages (privacy policy, terms). */
export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <main data-light-page="" className="min-h-screen bg-[#f6f6f8] px-4 py-12 text-[#0b0b10]">
      <article className="mx-auto max-w-3xl rounded-3xl bg-white p-8 shadow-sm ring-1 ring-black/5 sm:p-12 [&_h2]:mt-8 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_li]:mt-1.5 [&_p]:mt-3 [&_p]:leading-relaxed [&_p]:text-black/75 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:text-black/75 [&_a]:text-[#2563eb] [&_a]:underline">
        <p className="text-sm font-medium text-[#2563eb]">ASR All-in-One · ASR Media Pro</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">{title}</h1>
        <p className="!mt-1 text-sm !text-black/50">Last updated {updated}</p>
        {children}
        <p className="!mt-10 border-t border-black/5 pt-6 text-sm">
          <Link href="/privacy">Privacy policy</Link> · <Link href="/terms">Terms of service</Link> · <Link href="/login">Sign in</Link>
        </p>
      </article>
    </main>
  );
}
