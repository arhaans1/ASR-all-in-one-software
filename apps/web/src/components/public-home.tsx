import { CalendarDays, Globe, MessageCircle, Users, Video, Workflow } from "lucide-react";
import Link from "next/link";

const FEATURES = [
  { icon: Users, title: "Contacts and pipelines", text: "Every lead and client in one place, with deals moving through your own stages." },
  { icon: MessageCircle, title: "Conversations", text: "Email and WhatsApp in one inbox, assigned to the right person on your team." },
  { icon: CalendarDays, title: "Booking calendars", text: "Booking pages that check your Google Calendar and add Google Meet links." },
  { icon: Video, title: "Webinars", text: "Live and evergreen webinars, including YouTube Live streams you create from here." },
  { icon: Workflow, title: "Automations", text: "Reminders and follow-ups that run on their own, on email and WhatsApp." },
  { icon: Globe, title: "Pages, forms and funnels", text: "Landing pages, forms and funnels on your own domain." },
];

/** The public homepage for signed-out visitors: what the app is, sign in, and the policies. */
export function PublicHome() {
  return (
    <div className="min-h-screen bg-canvas text-ink">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-5 py-5">
        <div className="flex items-center gap-2.5 font-semibold">
          <span className="flex size-9 items-center justify-center rounded-lg bg-brand text-white">A</span>
          ASR CRM
        </div>
        <Link href="/login" className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90">
          Sign in
        </Link>
      </header>

      <main className="mx-auto max-w-5xl px-5">
        <section className="py-14 text-center sm:py-20">
          <h1 className="text-4xl font-bold tracking-tight text-balance sm:text-5xl">ASR CRM: the all-in-one CRM for agencies and their clients</h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg text-pretty text-muted">
            ASR CRM (ASR All-in-One) by ASR Media Pro gives every client business its own secure workspace for contacts, deals, conversations,
            bookings, webinars, automations and pages.
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <Link href="/login" className="rounded-lg bg-brand px-5 py-2.5 font-medium text-white hover:bg-brand/90">
              Sign in
            </Link>
            <Link href="/login?mode=signup" className="rounded-lg border border-line bg-surface px-5 py-2.5 font-medium hover:border-line-strong">
              Create an account
            </Link>
          </div>
        </section>

        <section className="grid gap-4 pb-14 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map(({ icon: Icon, title, text }) => (
            <div key={title} className="rounded-xl border border-line bg-surface p-5">
              <Icon className="mb-3 size-5 text-brand" />
              <h2 className="font-semibold">{title}</h2>
              <p className="mt-1 text-sm text-muted">{text}</p>
            </div>
          ))}
        </section>

        <section className="mb-14 rounded-xl border border-line bg-surface p-6">
          <h2 className="font-semibold">How ASR CRM uses Google</h2>
          <p className="mt-2 text-sm text-muted">
            You can sign in with Google. If you choose to connect Google services, ASR CRM uses Google Calendar to check your busy times and add bookings
            (with Google Meet links), and YouTube to create live streams for your webinars. We only use this data to provide these features to you, and
            our use follows the Google API Services User Data Policy, including the Limited Use requirements. Read the details in our{" "}
            <Link href="/privacy" className="font-medium text-brand hover:underline">
              privacy policy
            </Link>
            .
          </p>
        </section>
      </main>

      <footer className="border-t border-line py-8 text-center text-sm text-muted">
        <p>© {new Date().getFullYear()} ASR Media Pro, Mumbai, India</p>
        <p className="mt-2 flex justify-center gap-4">
          <Link href="/privacy" className="hover:text-ink hover:underline">
            Privacy policy
          </Link>
          <Link href="/terms" className="hover:text-ink hover:underline">
            Terms of service
          </Link>
        </p>
      </footer>
    </div>
  );
}
