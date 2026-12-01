import type { Metadata } from "next";
import type { ReactNode } from "react";

/** The student portal installs as its own app that opens on this client's course page. */
export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string }> }): Promise<Metadata> {
  const { subAccountId } = await params;
  return {
    manifest: `/learn/${subAccountId}/app.webmanifest`,
    icons: { icon: "/learn-192.png", apple: "/learn-apple-touch-icon.png" },
    appleWebApp: { capable: true, title: "Courses", statusBarStyle: "default" },
  };
}

export default function LearnLayout({ children }: { children: ReactNode }) {
  return children;
}
