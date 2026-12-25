import type { PortalWords, StudentJoinInfo } from "@asr/core";
import { Users } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { cancelJoinAction, joinGroupAction } from "../actions";

/**
 * A group members can join themselves (docs/COMMUNITY.md "Joining groups"): one click for an open group; for a group
 * by request, the questions and a Request button, or "Request sent" with Cancel while it waits.
 */
export function JoinGroup({ sub, communityId, info, words }: { sub: string; communityId: string; info: StudentJoinInfo; words: PortalWords }) {
  return (
    <div data-join-group className="rounded-2xl bg-white p-6 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] sm:p-8">
      <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-black/5">
        <Users className="size-5 text-[var(--muted)]" aria-hidden="true" />
      </span>
      {info.pending ? (
        <div className="mt-4 text-center">
          <p className="text-[15px] font-semibold">Request sent</p>
          <p className="mx-auto mt-1 max-w-sm text-sm text-[var(--muted)]">You&apos;ll get in once the {words.team} {words.teamPlural ? "approve" : "approves"} it.</p>
          <form action={cancelJoinAction.bind(null, sub, communityId)} className="mt-4">
            <button className="text-sm text-[var(--muted)] underline hover:text-black">Cancel my request</button>
          </form>
        </div>
      ) : info.mode === "open" ? (
        <ActionForm action={joinGroupAction.bind(null, sub, communityId)} className="mt-4 text-center">
          <p className="mx-auto max-w-sm text-[15px] text-[var(--text-soft)]">Anyone in the community can join this group.</p>
          <SubmitButton className="mt-4">Join group</SubmitButton>
        </ActionForm>
      ) : (
        <ActionForm action={joinGroupAction.bind(null, sub, communityId)} className="mx-auto mt-4 max-w-md space-y-3">
          <p className="text-center text-[15px] text-[var(--text-soft)]">Ask to join. The {words.team} {words.teamPlural ? "look" : "looks"} at each request.</p>
          {info.questions.map((q, i) => (
            <label key={i} className="block text-sm">
              <span className="font-medium">{q}</span>
              <textarea name={`answer${i}`} required maxLength={1000} rows={2} className="mt-1 w-full rounded-lg border border-black/10 px-3 py-2 text-base outline-none" />
            </label>
          ))}
          <div className="text-center">
            <SubmitButton>Ask to join</SubmitButton>
          </div>
        </ActionForm>
      )}
    </div>
  );
}
