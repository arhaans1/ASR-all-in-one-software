import { permanentRedirect } from "next/navigation";

/** The email signature moved to My profile → Email. */
export default function SignaturePage() {
  permanentRedirect("/account/email");
}
