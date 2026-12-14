import { permanentRedirect } from "next/navigation";

/** My profile has no dashboard: an old or guessed /account/dashboard address opens My profile (Profile). */
export default function AccountDashboardPage() {
  permanentRedirect("/account");
}
