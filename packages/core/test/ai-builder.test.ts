import { describe, expect, it } from "vitest";
import { parseToolArgs, toAnthropicMessages, toOpenAiMessages, type AiChatClient, type AiChatMessage } from "../src/ai-chat";
import { runBuildLoop, toChatMessages, type BuildEvent } from "../src/ai-builder/agent";
import { planRestore, type BuildCheckpoint } from "../src/ai-builder/sessions";
import { applyHtmlEdits, htmlOutline, searchHtml } from "../src/ai-builder/html-edit";

const thread: AiChatMessage[] = [
  { role: "user", text: "Build a funnel", images: [{ url: "https://x.test/a.png" }] },
  { role: "assistant", text: "On it.", toolCalls: [{ id: "t1", name: "create_form", args: { name: "Reg" } }] },
  { role: "tool", results: [{ id: "t1", name: "create_form", content: "{\"id\":\"f1\"}" }] },
  { role: "assistant", text: "Done.", toolCalls: [] },
];

describe("ai-chat message conversion", () => {
  it("Anthropic: images first, tool calls as tool_use, results in a user message", () => {
    const m = toAnthropicMessages(thread, "claude-opus-5-5");
    expect(m.map((x) => x.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(m[0]!.content[0]).toMatchObject({ type: "image", source: { type: "url", url: "https://x.test/a.png" } });
    expect(m[1]!.content).toEqual([{ type: "text", text: "On it." }, { type: "tool_use", id: "t1", name: "create_form", input: { name: "Reg" } }]);
    expect(m[2]!.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1" });
  });

  it("Anthropic: the model's own blocks go back unchanged only to the same model", () => {
    const raw = [{ type: "thinking", thinking: "", signature: "sig" }, { type: "text", text: "Hi" }];
    const msgs: AiChatMessage[] = [{ role: "user", text: "hi" }, { role: "assistant", text: "Hi", toolCalls: [], raw: { provider: "anthropic", model: "claude-opus-5-5", content: raw } }];
    expect(toAnthropicMessages(msgs, "claude-opus-5-5")[1]!.content).toBe(raw);
    expect(toAnthropicMessages(msgs, "claude-sonnet-5-5")[1]!.content).toEqual([{ type: "text", text: "Hi" }]);
  });

  it("OpenAI-compatible: system first, tool_calls with JSON arguments, one tool message per result", () => {
    const m = toOpenAiMessages("sys", thread);
    expect(m[0]).toEqual({ role: "system", content: "sys" });
    expect(m[2]).toMatchObject({ role: "assistant", tool_calls: [{ id: "t1", type: "function", function: { name: "create_form", arguments: "{\"name\":\"Reg\"}" } }] });
    expect(m[3]).toEqual({ role: "tool", tool_call_id: "t1", content: "{\"id\":\"f1\"}" });
  });

  it("parses tool arguments safely", () => {
    expect(parseToolArgs('{"a":1}')).toEqual({ a: 1 });
    expect(parseToolArgs("")).toEqual({});
    expect(parseToolArgs("{broken")).toEqual({ _invalid: "{broken" });
  });
});

describe("stored thread → chat messages", () => {
  it("closes tool calls that never got a result, so the thread stays valid", () => {
    const out = toChatMessages([
      { role: "user", content: { text: "go", selection: { pageId: "p1", pageTitle: "Opt-in", label: "Button", html: "<a>Join</a>" } } },
      { role: "assistant", content: { text: "", toolCalls: [{ id: "a", name: "x", args: {} }] } },
      { role: "user", content: { text: "still there?" } },
    ]);
    expect(out.map((m) => m.role)).toEqual(["user", "assistant", "tool", "user"]);
    expect((out[0] as { text: string }).text).toContain('page "Opt-in"');
    expect((out[0] as { text: string }).text).toContain("<a>Join</a>");
    expect((out[2] as { results: { isError?: boolean }[] }).results[0]!.isError).toBe(true);
  });
});

function fakeClient(script: { text: string; calls?: { name: string; args?: Record<string, unknown> }[] }[]): AiChatClient {
  let i = 0;
  return {
    provider: "anthropic",
    model: "fake",
    async chat({ onText }) {
      const step = script[Math.min(i++, script.length - 1)]!;
      onText?.(step.text);
      const toolCalls = (step.calls ?? []).map((c, n) => ({ id: `c${i}-${n}`, name: c.name, args: c.args ?? {} }));
      return { message: { role: "assistant", text: step.text, toolCalls }, stop: toolCalls.length ? "tool_use" : "end", inputTokens: 10, outputTokens: 5 };
    },
  };
}

describe("runBuildLoop", () => {
  it("runs tools in order, saves every message and stops when the model is done", async () => {
    const saved: string[] = [];
    const events: BuildEvent[] = [];
    const ran: string[] = [];
    const r = await runBuildLoop({
      client: fakeClient([{ text: "Making", calls: [{ name: "create_form" }, { name: "create_page" }] }, { text: "All done" }]),
      system: "s",
      history: [{ role: "user", text: "go" }],
      tools: [],
      execute: async (c) => (ran.push(c.name), c.name === "create_page" ? { content: "bad", isError: true } : { content: "ok", summary: "Created form" }),
      save: async (m) => void saved.push(...m.map((x) => x.role)),
      emit: (e) => void events.push(e),
    });
    expect(ran).toEqual(["create_form", "create_page"]);
    expect(saved).toEqual(["assistant", "tool", "assistant"]);
    expect(r).toMatchObject({ stop: "done", toolCalls: 2, modelCalls: 2, inputTokens: 20, outputTokens: 10 });
    expect(events.filter((e) => e.type === "tool_end").map((e) => (e as { ok: boolean }).ok)).toEqual([true, false]);
  });

  it("stops at the tool-call limit and when time is up", async () => {
    const loop = fakeClient([{ text: "", calls: [{ name: "a" }, { name: "b" }, { name: "c" }] }]);
    const base = { system: "s", history: [{ role: "user" as const, text: "go" }], tools: [], execute: async () => ({ content: "ok" }), save: async () => {}, emit: () => {} };
    const limited = await runBuildLoop({ ...base, client: loop, maxToolCalls: 2 });
    expect(limited).toMatchObject({ stop: "tool_limit", toolCalls: 2 });
    const timed = await runBuildLoop({ ...base, client: loop, deadline: Date.now() - 1 });
    expect(timed).toMatchObject({ stop: "time", modelCalls: 0 });
  });
});

describe("planRestore", () => {
  const cp = (version: number, pages: unknown[], assets: unknown[] = []) => ({ version, pages, assets }) as unknown as BuildCheckpoint;
  const cps = [
    cp(1, [{ pageId: "p1", title: "Opt-in", slug: "o", content: { html: "v1" } }], [{ kind: "form", id: "f1", name: "Reg" }]),
    cp(2, [
      { pageId: "p1", title: "Opt-in", slug: "o", content: { html: "v2" } },
      { pageId: "p2", title: "Old page", slug: "x", content: { html: "edited" }, before: { html: "original" } },
      { pageId: "p3", title: "Upsell", slug: "u", content: { html: "new" } },
    ], [{ kind: "calendar", id: "c1", name: "Discovery" }]),
  ];
  it("puts pages back to that version, older pages to how they were, and lists later records", () => {
    const plan = planRestore(cps, 1);
    expect(plan.contents.get("p1")).toEqual({ html: "v1" });
    expect(plan.contents.get("p2")).toEqual({ html: "original" });
    expect(plan.newerPages.map((p) => p.pageId)).toEqual(["p3"]);
    expect(plan.laterAssets).toEqual([{ kind: "calendar", id: "c1", name: "Discovery" }]);
  });
  it("v0 is before the build", () => {
    const plan = planRestore(cps, 0);
    expect(plan.contents.has("p1")).toBe(false);
    expect(plan.newerPages.map((p) => p.pageId)).toEqual(["p1", "p3"]);
    expect(plan.laterAssets).toHaveLength(2);
    expect(() => planRestore(cps, 7)).toThrow(/no version v7/);
  });
});

describe("HTML edits", () => {
  const page = `<!doctype html><html><head><title>Masterclass</title></head><body>
<section id="hero"><h1>Grow your clinic</h1><a class="btn" data-asr-popup="f1">Reserve my seat</a></section>
<section id="faq"><h2>Questions</h2><a class="btn" data-asr-popup="f1">Reserve my seat</a></section>
<form data-asr-form="f1"><input name="email"></form></body></html>`;

  it("replaces exact snippets in order, all or none", () => {
    const out = applyHtmlEdits(page, [
      { find: "<h1>Grow your clinic</h1>", replace: "<h1>Fill your chairs</h1>" },
      { find: 'class="btn"', replace: 'class="btn green"', all: true },
    ]);
    expect(out.replaced).toBe(3);
    expect(out.html).toContain("Fill your chairs");
    expect(out.html.match(/btn green/g)).toHaveLength(2);
    expect(() => applyHtmlEdits(page, [{ find: "<h1>Grow your clinic</h1>", replace: "x" }, { find: "nowhere", replace: "y" }])).toThrow(/Edit 2: the text to find isn't on the page/);
    expect(() => applyHtmlEdits(page, [{ find: "Reserve my seat", replace: "Join" }])).toThrow(/appears 2 times/);
    expect(() => applyHtmlEdits(page, [])).toThrow(/at least one/);
    // "$" in the new HTML is kept as it is (no replacement patterns).
    expect(applyHtmlEdits(page, [{ find: "Questions", replace: "Price $& more $1" }]).html).toContain("Price $& more $1");
  });

  it("finds text with the HTML around it and outlines the page", () => {
    const found = searchHtml(page, "reserve MY seat", { around: 20 });
    expect(found).toHaveLength(2);
    expect(found[0]!.snippet).toContain('data-asr-popup="f1">Reserve my seat</a>');
    expect(searchHtml(page, "nothing")).toEqual([]);
    expect(htmlOutline(page)).toEqual([
      "title: Masterclass",
      "section#hero",
      "h1: Grow your clinic",
      "section#faq",
      "h2: Questions",
      "form data-asr-form=f1",
    ]);
  });
});
