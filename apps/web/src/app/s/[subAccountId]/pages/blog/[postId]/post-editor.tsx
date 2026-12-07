"use client";

import { ExternalLink, Trash2 } from "lucide-react";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { MediaPicker } from "@/components/media-picker";
import { Button, Input, Label, Textarea } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { deleteBlogPostAction, previewBlogMarkdownAction, saveBlogPostAction } from "../actions";

type Post = {
  id: string;
  title: string;
  slug: string;
  excerpt: string;
  body: string;
  coverImageUrl: string;
  authorName: string;
  categories: string;
  seoTitle: string;
  seoDescription: string;
  publishAt: string;
};

const HELP = "**bold**, *italic*, ## Heading, - list, 1. list, > quote, [link](https://…), ![image](https://…). A YouTube or Vimeo embed code works too.";

export function PostEditor({
  subAccountId,
  post,
  state,
  liveUrl,
  timeZone,
  canEdit,
  canPublish,
  canDelete,
}: {
  subAccountId: string;
  post: Post;
  state: "draft" | "scheduled" | "live";
  liveUrl: string;
  timeZone: string;
  canEdit: boolean;
  canPublish: boolean;
  canDelete: boolean;
}) {
  const [body, setBody] = useState(post.body);
  const [cover, setCover] = useState(post.coverImageUrl);
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [preview, setPreview] = useState("");
  const [loading, startPreview] = useTransition();
  const [deleting, startDelete] = useTransition();
  // Which button sent the form (ActionForm reads the form's fields, not the clicked button).
  const intent = useRef<HTMLInputElement>(null);
  const setIntent = (v: string) => () => {
    if (intent.current) intent.current.value = v;
  };
  // A published post can only be changed by people who may publish (the database checks the same).
  const locked = !canEdit || (state !== "draft" && !canPublish);

  function showPreview() {
    setTab("preview");
    startPreview(async () => {
      const res = await previewBlogMarkdownAction(subAccountId, body);
      if (!res.ok) return void toast.error(res.error);
      setPreview(res.data);
    });
  }

  return (
    <ActionForm action={saveBlogPostAction.bind(null, subAccountId, post.id)} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <input ref={intent} type="hidden" name="intent" defaultValue="save" />
      <fieldset disabled={locked} className="min-w-0 space-y-4">
        <div>
          <Label htmlFor="bp-title">Title</Label>
          <Input id="bp-title" name="title" defaultValue={post.title} required maxLength={200} />
        </div>
        <div>
          <Label htmlFor="bp-excerpt" hint="Shown on the blog's list and in search results">
            Summary
          </Label>
          <Textarea id="bp-excerpt" name="excerpt" defaultValue={post.excerpt} rows={2} maxLength={500} />
        </div>
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span id="bp-body-label" className="text-sm font-medium text-ink">
              Post
            </span>
            <div role="tablist" aria-label="Post editor" className="flex gap-1 rounded-lg bg-surface-muted p-0.5 text-xs">
              <button type="button" role="tab" aria-selected={tab === "write"} onClick={() => setTab("write")} className={`rounded-md px-2.5 py-1 ${tab === "write" ? "bg-surface font-medium text-ink shadow-sm" : "text-muted"}`}>
                Write
              </button>
              <button type="button" role="tab" aria-selected={tab === "preview"} onClick={showPreview} className={`rounded-md px-2.5 py-1 ${tab === "preview" ? "bg-surface font-medium text-ink shadow-sm" : "text-muted"}`}>
                Preview
              </button>
            </div>
          </div>
          <Textarea
            aria-labelledby="bp-body-label"
            name="body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={22}
            maxLength={200000}
            className={`font-mono text-sm ${tab === "write" ? "" : "hidden"}`}
            placeholder={"## A heading\n\nWrite your post in Markdown…"}
          />
          {tab === "preview" ? (
            <div className="min-h-64 rounded-lg border border-line bg-surface p-5">
              {loading ? <p className="text-sm text-muted">Loading preview…</p> : preview ? <div className="blog-body" dangerouslySetInnerHTML={{ __html: preview }} /> : <p className="text-sm text-muted">Nothing written yet.</p>}
            </div>
          ) : (
            <p className="mt-1 text-xs text-muted">{HELP}</p>
          )}
        </div>
      </fieldset>

      <div className="space-y-4">
        <div className="rounded-xl border border-line p-4">
          {canEdit && !locked ? (
            <div onClickCapture={setIntent("save")}>
              <SubmitButton variant={state === "draft" ? "secondary" : "primary"}>{state === "draft" ? "Save draft" : "Save changes"}</SubmitButton>
            </div>
          ) : null}
          {canPublish && canEdit ? (
            <div className="mt-4 space-y-2 border-t border-line pt-4">
              <Label htmlFor="bp-at" hint={timeZone}>
                {state === "live" ? "Publish date" : "Publish later (optional)"}
              </Label>
              <Input id="bp-at" name="publishAt" type="datetime-local" defaultValue={post.publishAt} />
              <p className="text-xs text-muted">Empty: {state === "live" ? "keeps its date" : "goes live now"}. A later time schedules it.</p>
              <div className="flex flex-wrap gap-2">
                <button type="submit" onClick={setIntent("publish")} className={buttonClass("primary", "sm")}>
                  {state === "draft" ? "Publish" : "Publish with this date"}
                </button>
                {state !== "draft" ? (
                  <button type="submit" onClick={setIntent("unpublish")} className={buttonClass("secondary", "sm")}>
                    {state === "live" ? "Unpublish" : "Unschedule"}
                  </button>
                ) : null}
              </div>
            </div>
          ) : (
            <p className="mt-3 text-xs text-muted">Someone who can publish pages makes it live.</p>
          )}
          {state !== "draft" ? (
            <a href={liveUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-sm text-brand hover:underline">
              {state === "live" ? "View the post" : "Its address once live"} <ExternalLink className="size-3.5" />
            </a>
          ) : null}
        </div>

        <fieldset disabled={locked} className="space-y-4 rounded-xl border border-line p-4">
          <div>
            <Label htmlFor="bp-slug" hint="/blog/…">
              Web address
            </Label>
            <Input id="bp-slug" name="slug" defaultValue={post.slug} required maxLength={100} pattern="[a-z0-9]([a-z0-9\-]{0,98}[a-z0-9])?" title="Lowercase letters, numbers and dashes" />
          </div>
          <div>
            <Label htmlFor="bp-cover">Cover image</Label>
            <div className="flex gap-2">
              <Input id="bp-cover" name="coverImageUrl" value={cover} onChange={(e) => setCover(e.target.value)} placeholder="https://…" />
              {!locked ? <MediaPicker onPick={setCover} /> : null}
            </div>
            {cover.startsWith("https://") ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={cover} alt="" className="mt-2 aspect-[1.91/1] w-full rounded-lg border border-line object-cover" />
            ) : null}
          </div>
          <div>
            <Label htmlFor="bp-author">Author</Label>
            <Input id="bp-author" name="authorName" defaultValue={post.authorName} maxLength={120} />
          </div>
          <div>
            <Label htmlFor="bp-cats" hint="Comma separated, up to 10">
              Categories
            </Label>
            <Input id="bp-cats" name="categories" defaultValue={post.categories} placeholder="Marketing, Tips" />
          </div>
          <div>
            <Label htmlFor="bp-seo-title" hint="Defaults to the title">
              Search title
            </Label>
            <Input id="bp-seo-title" name="seoTitle" defaultValue={post.seoTitle} maxLength={200} />
          </div>
          <div>
            <Label htmlFor="bp-seo-desc" hint="Defaults to the summary">
              Search description
            </Label>
            <Textarea id="bp-seo-desc" name="seoDescription" defaultValue={post.seoDescription} rows={3} maxLength={500} />
          </div>
        </fieldset>

        {canDelete ? (
          <Button
            type="button"
            variant="ghost"
            className="text-danger"
            disabled={deleting}
            onClick={() => {
              if (!window.confirm(`Delete "${post.title}"? It can't be undone.`)) return;
              startDelete(async () => {
                const res = await deleteBlogPostAction(subAccountId, post.id);
                if (res?.error) toast.error(res.error);
              });
            }}
          >
            <Trash2 /> Delete post
          </Button>
        ) : null}
      </div>
    </ActionForm>
  );
}
