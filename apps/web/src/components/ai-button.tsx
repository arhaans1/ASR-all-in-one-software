import { Sparkles } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { buttonClass } from "@/components/ui";

/** "Build with AI" / "Edit with AI": a link once the AI builder is live, else a disabled "coming soon" button. */
export function AiButton({ href, label, size = "sm", newTab = false }: { href: string | null; label: string; size?: "sm" | "md"; newTab?: boolean }) {
  if (!href)
    return (
      <span title="Coming soon: build and edit pages by chatting with AI" className={buttonClass("secondary", size, "cursor-not-allowed opacity-60")} aria-disabled="true">
        <Sparkles /> {label}
      </span>
    );
  return (
    <Link href={href} className={buttonClass("secondary", size)} {...(newTab ? { target: "_blank", rel: "noreferrer" } : {})}>
      <Sparkles /> {label}
    </Link>
  );
}
