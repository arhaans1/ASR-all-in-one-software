"use client";

import type { PageContent } from "@asr/core/page-schema";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { MediaPicker } from "@/components/media-picker";
import { Button, Checkbox, Input, Label, Textarea } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { deletePageAction, updatePageDetailsAction } from "../actions";

type Seo = PageContent["seo"];

/** Page name, web address and search / share details (both editors). The SEO fields save with the page. */
export function PageDetailsDialog({
  open,
  onOpenChange,
  subAccountId,
  pageId,
  title,
  slug,
  liveUrl,
  seo,
  onSeo,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  subAccountId: string;
  pageId: string;
  title: string;
  slug: string;
  liveUrl: string;
  seo: Seo;
  /** A change to the search details; `key` is the field (typing in one field is one undo step). */
  onSeo: (seo: Seo, key: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Page details" description="Name, web address and how the page appears in Google." wide>
      <ActionForm action={updatePageDetailsAction.bind(null, subAccountId, pageId)} successMessage="Page details saved." className="space-y-3">
        <div>
          <Label htmlFor="page-title">Page name</Label>
          <Input id="page-title" name="title" defaultValue={title} required />
        </div>
        <div>
          <Label htmlFor="page-slug">Web address</Label>
          <div className="flex items-center gap-1 text-sm text-muted">
            <span className="shrink-0">…/{liveUrl.split("/").slice(-2, -1)[0]?.slice(0, 8)}…/</span>
            <Input id="page-slug" name="slug" defaultValue={slug} required pattern="[a-z0-9]([a-z0-9\-]{0,62}[a-z0-9])?" title="Lowercase letters, numbers and dashes" />
          </div>
        </div>
        <div className="flex justify-end">
          <SubmitButton size="sm">Save details</SubmitButton>
        </div>
      </ActionForm>
      <div className="mt-6 space-y-3 border-t border-line pt-5">
        <div>
          <Label htmlFor="seo-title">Search title</Label>
          <Input id="seo-title" value={seo.title} onChange={(e) => onSeo({ ...seo, title: e.target.value }, "title")} />
        </div>
        <div>
          <Label htmlFor="seo-desc">Search description</Label>
          <Textarea id="seo-desc" rows={2} value={seo.description} onChange={(e) => onSeo({ ...seo, description: e.target.value }, "description")} />
        </div>
        <div>
          <Label htmlFor="seo-image" hint="Shown when the link is shared on WhatsApp, Facebook or LinkedIn. 1200 × 630 works best.">Share image</Label>
          <div className="flex items-center gap-1">
            <Input id="seo-image" type="url" placeholder="https://…" value={seo.image ?? ""} onChange={(e) => onSeo({ ...seo, image: e.target.value }, "image")} />
            <MediaPicker onPick={(url) => onSeo({ ...seo, image: url }, "image")} />
          </div>
        </div>
        <Checkbox label="Hide from search engines (left out of the sitemap too)" checked={!!seo.noindex} onChange={(e) => onSeo({ ...seo, noindex: e.target.checked }, "noindex")} />
        <p className="text-xs text-muted">Search details save automatically with the page and go live when you publish.</p>
      </div>
    </Dialog>
  );
}

export function DeletePageDialog({ open, onOpenChange, subAccountId, pageId }: { open: boolean; onOpenChange: (o: boolean) => void; subAccountId: string; pageId: string }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Delete this page?" description="It goes offline immediately. This can't be undone.">
      <ActionForm action={deletePageAction.bind(null, subAccountId, pageId)}>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <SubmitButton variant="danger">Delete page</SubmitButton>
        </div>
      </ActionForm>
    </Dialog>
  );
}
