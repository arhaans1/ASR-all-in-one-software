import { LegalPage } from "@/components/legal/legal-page";

export const metadata = { title: "Privacy policy", description: "How ASR Media Pro handles data in ASR All-in-One, including Google user data." };

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy policy" updated="8 December 2026">
      <p>
        ASR All-in-One (“the app”, at crm.asrmediapro.com) is a customer relationship management platform operated by ASR Media Pro, Mumbai, India (“we”, “us”). This policy explains what we collect, how we use it,
        and the choices you have. Contact: <a href="mailto:asrmediapro@gmail.com">asrmediapro@gmail.com</a>.
      </p>

      <h2>Who uses the app</h2>
      <p>
        Agencies and their client businesses use the app to manage contacts, conversations, calendars, payments, courses and websites. Their customers (for example people who book an appointment, fill in a form or
        join a course) interact with pages the businesses publish. Each business is the controller of its customers’ data; we process it on the business’s behalf.
      </p>

      <h2>Information we collect</h2>
      <ul>
        <li>Account information: name, email address and password (or your Google sign-in), and your role in an agency or client business.</li>
        <li>Business data you add: contacts, messages, appointments, forms and submissions, files, course content and settings.</li>
        <li>Connected services you choose to link (Google, Zoom, WhatsApp, payment providers, email): the access tokens needed to act for you, stored encrypted.</li>
        <li>Technical data: log and error information (for example browser type and pages visited) used to keep the service secure and working.</li>
      </ul>

      <h2>Google user data</h2>
      <p>When you connect a Google account, the app asks only for the access it needs, and uses it only for the feature you turned on:</p>
      <ul>
        <li>
          <strong>Sign in with Google</strong> (openid, email, profile): to identify you and sign you in. We read your name, email address and profile picture; we do not access anything else in your account. On
          course portals, the email is matched to the student’s enrolment to let them in.
        </li>
        <li>
          <strong>Google Calendar</strong> (calendar.events, calendar.freebusy): to read your free/busy times so booking pages don’t offer slots when you’re busy, and to create, update and delete the events for
          appointments booked through the app (including Google Meet links when you choose them). We don’t read the details of your other events.
        </li>
        <li>
            <strong>YouTube</strong> (youtube.force-ssl, through the YouTube API Services): when a host clicks Connect YouTube for a webinar, to create an unlisted live broadcast and stream on their channel, link
            them, show the stream address and key for their streaming software, and start and end the broadcast from the host console. We don’t read, change or delete the channel’s other videos, comments or
            subscribers. By connecting YouTube you agree to the{" "}
            <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">
              YouTube Terms of Service
            </a>
            , and Google’s use of the data is covered by the{" "}
            <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">
              Google Privacy Policy
            </a>
            . You can disconnect YouTube on any webinar’s YouTube card or at{" "}
            <a href="https://security.google.com/settings/security/permissions" target="_blank" rel="noreferrer">
              Google security settings
            </a>
            . When you disconnect, we delete the stored tokens and every webinar’s stored YouTube broadcast details straight away, and ask Google to revoke the app’s access. Data obtained through the
            YouTube API Services is deleted within 7 days of a user’s deletion request, when a user disconnects YouTube, or when the account is deleted.
          </li>
      </ul>
      <p>
        ASR All-in-One’s use and transfer of information received from Google APIs adheres to the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noreferrer">
          Google API Services User Data Policy
        </a>
        , including the Limited Use requirements. Specifically:
      </p>
      <ul>
        <li>We use Google user data only to provide and improve the features described above, which you can see and control in the app.</li>
        <li>We do not sell Google user data, use it for advertising, or use it to build user profiles for others.</li>
        <li>We do not transfer it to third parties, except as needed to provide the feature, to comply with law, or as part of a merger with notice to you.</li>
        <li>No humans read your Google data, unless you ask us to for support, it’s needed for security or to comply with law.</li>
        <li>We do not use Google user data to train AI or machine-learning models.</li>
      </ul>
      <p>
        Tokens from Google are stored encrypted. You can disconnect Google at any time in the app (My profile → Calendar) or at{" "}
        <a href="https://myaccount.google.com/permissions" target="_blank" rel="noreferrer">
          myaccount.google.com/permissions
        </a>
        ; we then stop using the access and delete the tokens.
      </p>

      <h2>Facebook and Instagram data</h2>
      <p>
        When a business connects Facebook Pages or Instagram professional accounts (Social planner), the app stores the Page access tokens (encrypted) and your app-scoped Facebook user id, and uses them only
        to publish the posts the business schedules, receive and answer comments and messages on those accounts, and show post and follower insights. We don’t sell this data or use it for advertising.
        To remove it, remove the app in your Facebook settings or disconnect the account in the app; see <a href="/data-deletion">Data deletion</a> for the steps and the status of a request.
      </p>

      <h2>How we use information</h2>
      <ul>
        <li>To provide the app: storing data, sending the emails and messages you ask it to send, syncing calendars, running automations.</li>
        <li>To secure the service, prevent abuse, and fix problems.</li>
        <li>To contact you about your account and important changes.</li>
      </ul>
      <p>We do not sell personal information.</p>

      <h2>Service providers</h2>
      <p>
        We use trusted providers to run the app, under agreements that protect your data: Supabase (database and storage), Vercel (hosting), Amazon Web Services (email delivery), Resend (account emails), Sentry
        (error reports, without personal data where possible), and the services you connect yourself (such as Google, Zoom, WhatsApp/Meta and payment providers).
      </p>

      <h2>Data retention and deletion</h2>
      <p>
        We keep data while the account is active. A business can delete its contacts and content at any time. To delete your account or ask what we hold about you, email{" "}
        <a href="mailto:asrmediapro@gmail.com">asrmediapro@gmail.com</a>. Account and data deletion requests are completed within 7 days. When an agency or client account is deleted in the app, it
        can be restored for 7 days and is then permanently deleted with everything in it; any connected YouTube data is deleted at once. Backups are deleted on a rolling basis.
      </p>

      <h2>Security</h2>
      <p>Data is encrypted in transit; secrets and connected-account tokens are encrypted at rest; each business’s data is separated with database row-level security.</p>

      <h2>Children</h2>
      <p>The app is not intended for children under 13 and we do not knowingly collect their information.</p>

      <h2>Changes</h2>
      <p>We will post updates here and change the date above. Significant changes will be notified in the app or by email.</p>

      <h2>Contact</h2>
      <p>
        ASR Media Pro, Mumbai, India · <a href="mailto:asrmediapro@gmail.com">asrmediapro@gmail.com</a>
      </p>
    </LegalPage>
  );
}
