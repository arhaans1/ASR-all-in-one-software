import type { Metadata } from "next";
import type { ReactNode } from "react";
import { portalViewer, previewStudent } from "@/lib/learn";
import { portalFor } from "./_ui/load";
import { exitPreviewAction } from "./actions";

/**
 * The student portal installs as its own app that opens on this client's course page. Its tab shows the business's
 * name, never the platform's (the portal is often on the client's own domain); signed out, just the page's own title.
 */
export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string }> }): Promise<Metadata> {
  const { subAccountId } = await params;
  const viewer = /^[0-9a-f-]{36}$/i.test(subAccountId) ? await portalViewer(subAccountId) : null;
  const name = viewer ? ((await portalFor(subAccountId, viewer.contactId, viewer.preview).catch(() => null))?.home.business_name ?? null) : null;
  return {
    title: name ? { default: name, template: `%s · ${name}` } : { default: "Courses", template: "%s" },
    manifest: `/learn/${subAccountId}/app.webmanifest`,
    icons: { icon: "/learn-192.png", apple: "/learn-apple-touch-icon.png" },
    appleWebApp: { capable: true, title: "Courses", statusBarStyle: "default" },
  };
}

export default async function LearnLayout({ children, params }: { children: ReactNode; params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  // "Preview as member": a team member sees the portal as one student, read only (docs/COURSES.md).
  if (!(await previewStudent(subAccountId))) return children;
  return (
    <>
      {children}
      <div role="status" className="fixed inset-x-0 bottom-0 z-50 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 bg-[#0b0b10] px-4 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] text-sm text-white shadow-lg">
        <span><strong>Preview as member.</strong> You see what this student sees. Nothing you do here is saved or sent.</span>
        <form action={exitPreviewAction.bind(null, subAccountId)}>
          <button type="submit" className="rounded-lg bg-white px-3 py-1 font-medium text-[#0b0b10] hover:bg-white/90">Exit preview</button>
        </form>
      </div>
      <div aria-hidden="true" className="h-14" />
    </>
  );
}
