import { Globe, Mail, MessageCircle, Share2, type LucideIcon } from "lucide-react";
import { cn } from "@/components/ui/cn";

/** The channel badge: the latest message's channel (notes don't count). */
const CHANNEL_BADGE: Record<string, { icon: LucideIcon; tone: string; label: string }> = {
  email: { icon: Mail, tone: "bg-sky-500", label: "Email" },
  whatsapp: { icon: MessageCircle, tone: "bg-emerald-500", label: "WhatsApp" },
  whatsapp_qr: { icon: MessageCircle, tone: "bg-emerald-500", label: "WhatsApp (QR)" },
  chat: { icon: Globe, tone: "bg-violet-500", label: "Website chat" },
  facebook: { icon: Share2, tone: "bg-blue-600", label: "Facebook" },
  instagram: { icon: Share2, tone: "bg-pink-500", label: "Instagram" },
};
/** A steady colour per name, so a person's avatar looks the same every visit. */
const AVATAR_TONES = ["bg-sky-100 text-sky-800", "bg-emerald-100 text-emerald-800", "bg-violet-100 text-violet-800", "bg-amber-100 text-amber-800", "bg-rose-100 text-rose-800", "bg-teal-100 text-teal-800"];
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
const avatarTone = (name: string) => AVATAR_TONES[[...name].reduce((n, ch) => n + ch.charCodeAt(0), 0) % AVATAR_TONES.length]!;

/** A contact's initials, with a badge for the channel they last wrote on. */
export function Avatar({ name, channel = null, className }: { name: string; channel?: string | null; className?: string }) {
  const badge = channel ? CHANNEL_BADGE[channel] : undefined;
  return (
    <span className={cn("relative shrink-0", className)}>
      <span className={cn("grid size-9 place-items-center rounded-full text-xs font-semibold", avatarTone(name))} aria-hidden>
        {initials(name)}
      </span>
      {badge ? (
        <span className={cn("absolute -right-0.5 -bottom-0.5 grid size-4 place-items-center rounded-full text-white ring-2 ring-surface", badge.tone)} title={badge.label}>
          <badge.icon className="size-2.5" aria-label={badge.label} />
        </span>
      ) : null}
    </span>
  );
}
