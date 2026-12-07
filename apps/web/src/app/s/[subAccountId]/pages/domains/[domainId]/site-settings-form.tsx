"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { MediaPicker } from "@/components/media-picker";
import { Input, Label, Select } from "@/components/ui";
import type { ActionState } from "@/lib/actions";

/** The domain's 404 page and favicon (docs/FUNNELS.md "Site settings"). */
export function SiteSettingsForm({
  action,
  pages,
  notFoundPageId,
  faviconUrl,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  pages: { id: string; title: string; published: boolean }[];
  notFoundPageId: string | null;
  faviconUrl: string | null;
}) {
  const [favicon, setFavicon] = useState(faviconUrl ?? "");
  return (
    <ActionForm action={action} successMessage="Site settings saved." className="space-y-4">
      <div>
        <Label htmlFor="not-found-page" hint="Shown at addresses with nothing on them. Visitors still get a 404 status.">404 page</Label>
        <Select id="not-found-page" name="notFoundPageId" defaultValue={notFoundPageId ?? ""}>
          <option value="">Standard &quot;Page not found&quot;</option>
          {pages.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
              {p.published ? "" : " (not published yet)"}
            </option>
          ))}
        </Select>
      </div>
      <div>
        <Label htmlFor="favicon" hint="A square PNG or ICO, at least 48 × 48. Pages on this domain show it in the browser tab.">Favicon</Label>
        <div className="flex items-center gap-1">
          <Input id="favicon" name="faviconUrl" type="url" placeholder="https://…" value={favicon} onChange={(e) => setFavicon(e.target.value)} maxLength={1000} />
          <MediaPicker onPick={setFavicon} />
        </div>
      </div>
      <SubmitButton>Save site settings</SubmitButton>
    </ActionForm>
  );
}
