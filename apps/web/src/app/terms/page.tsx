import { LegalPage } from "@/components/legal/legal-page";

export const metadata = { title: "Terms of service", description: "The terms for using ASR All-in-One by ASR Media Pro." };

export default function TermsPage() {
  return (
    <LegalPage title="Terms of service" updated="8 December 2026">
      <p>
        These terms govern your use of ASR All-in-One (“the app”, at crm.asrmediapro.com), operated by ASR Media Pro, Mumbai, India (“we”, “us”). By creating an account or using the app you agree to them. Contact:{" "}
        <a href="mailto:asrmediapro@gmail.com">asrmediapro@gmail.com</a>.
      </p>

      <h2>Accounts</h2>
      <ul>
        <li>You must give accurate information and keep your sign-in details safe. You’re responsible for activity under your account.</li>
        <li>Agency owners are responsible for the people they invite and the client businesses they manage in the app.</li>
      </ul>

      <h2>Acceptable use</h2>
      <ul>
        <li>Use the app only for lawful purposes and with consent from the people you contact.</li>
        <li>No spam: marketing emails must go to people who agreed to receive them, and must include the unsubscribe link and postal address the app adds. We may pause sending that causes high bounce or complaint rates.</li>
        <li>Don’t upload malware, break security, overload the service, or access other businesses’ data.</li>
        <li>Follow the rules of services you connect (for example Google, WhatsApp/Meta, Zoom and payment providers).</li>
      </ul>

      <h2>Your data</h2>
      <p>
        You own the data you put into the app. You give us permission to store and process it only to provide the service, as described in our <a href="/privacy">privacy policy</a>. You can export or delete your
        data, or ask us to, at any time.
      </p>

      <h2>Connected services</h2>
      <p>
        When you connect a third-party service (such as Google Calendar or YouTube), the app acts on your behalf within the permissions you grant, and you can disconnect at any time. Those services are governed by
        their own terms.
      </p>

      <h2>YouTube</h2>
      <p>
        The app’s YouTube webinar feature (Connect YouTube, which creates and runs live broadcasts on your channel) uses the YouTube API Services. By using it you agree to be bound by the{" "}
        <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">
          YouTube Terms of Service
        </a>
        . Google’s handling of your data is described in the{" "}
        <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">
          Google Privacy Policy
        </a>
        , and ours in our <a href="/privacy">privacy policy</a>. You can disconnect YouTube at any time on a webinar’s YouTube card or in your{" "}
        <a href="https://security.google.com/settings/security/permissions" target="_blank" rel="noreferrer">
          Google security settings
        </a>
        .
      </p>

      <h2>Plans and payment</h2>
      <p>Paid plans, if any, are billed as shown when you subscribe. Usage-based costs of services you connect (for example WhatsApp or payment fees) are billed to you by those providers.</p>

      <h2>Availability and changes</h2>
      <p>We work to keep the app available and secure but can’t promise it will be uninterrupted or error-free. We may change or discontinue features, with reasonable notice for significant changes.</p>

      <h2>Termination</h2>
      <p>You may stop using the app at any time. We may suspend or close accounts that break these terms or put the service or others at risk.</p>

      <h2>Limitation of liability</h2>
      <p>
        To the extent the law allows, the app is provided “as is”, and we are not liable for indirect or consequential losses, or for losses from services you connect. Our total liability is limited to the amount
        you paid us in the 12 months before the claim.
      </p>

      <h2>Governing law</h2>
      <p>These terms are governed by the laws of India, and the courts of Mumbai have jurisdiction.</p>

      <h2>Contact</h2>
      <p>
        ASR Media Pro, Mumbai, India · <a href="mailto:asrmediapro@gmail.com">asrmediapro@gmail.com</a>
      </p>
    </LegalPage>
  );
}
