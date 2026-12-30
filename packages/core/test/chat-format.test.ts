import { describe, expect, it } from "vitest";
import { chatPieces, cleanChatFormat, onlyEmojis, parseChatFormat, shortChatText, toggleChatMark, typedChatFormat, type ChatMark } from "../src/chat-format";

const parse = (t: string) => {
  const { body, format } = parseChatFormat(t);
  return [body, ...(format ?? []).map((r) => `${r.k}:${body.slice(r.s, r.e)}`)];
};

describe("chat formatting: reading markers", () => {
  it.each([
    ["*bold*", ["bold", "b:bold"]],
    ["_italic_ and ~gone~", ["italic and gone", "i:italic", "s:gone"]],
    ["__under__", ["under", "u:under"]],
    ["___both___", ["both", "u:both", "i:both"]],
    ["*_~all~_*", ["all", "b:all", "s:all", "i:all"]],
    ["say *hello there*, ok?", ["say hello there, ok?", "b:hello there"]],
    ["(*yes*)", ["(yes)", "b:yes"]],
    ["*नमस्ते* दोस्त", ["नमस्ते दोस्त", "b:नमस्ते"]],
    ["*🎉 done 🎉*", ["🎉 done 🎉", "b:🎉 done 🎉"]],
    ["*one*\n*two*", ["one\ntwo", "b:one", "b:two"]],
    ["*a _b_ c*", ["a b c", "b:a b c", "i:b"]],
    ["*see https://x.com/a_b_c*", ["see https://x.com/a_b_c", "b:see https://x.com/a_b_c"]],
    ["  *hi*  ", ["hi", "b:hi"]],
  ])("%s", (typed, want) => expect(parse(typed)).toEqual(want));

  it.each(["2*3*4", "5 * 3 * 2", "snake_case_name", "* a list", "*open", "* spaced *", "*two\nlines*", "**", "__", "_", "~5 to ~10", "https://x.com/_a_/*b*", "a*b*", "<b>hi</b>", "plain"])(
    "leaves %s as it is",
    (typed) => expect(parseChatFormat(typed)).toEqual({ body: typed, format: null }),
  );

  it("never crosses: what's opened inside and not closed is text", () => {
    expect(parse("*a _b* c_")).toEqual(["a _b c_", "b:a _b"]);
  });

  it("comes back the same after editing without a change, whatever was typed", () => {
    let seed = 7;
    const r = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const bits = ["*", "_", "__", "~", " ", "\n", "a", "bc", "हाँ", "🎉", ".", "(", "https://x.io/_y_"];
    for (let i = 0; i < 20_000; i++) {
      const typed = Array.from({ length: 1 + r(14) }, () => bits[r(bits.length)]).join("");
      const once = parseChatFormat(typed);
      for (const x of once.format ?? []) expect(x.e).toBeGreaterThan(x.s);
      // Pieces always add up to the text.
      expect(chatPieces(once.body, once.format).map((p) => p.text).join("")).toBe(once.body);
      // Two well-formed marks never overlap halfway.
      for (const a of once.format ?? []) for (const b of once.format ?? []) expect(a.s < b.s && b.s < a.e && a.e < b.e, typed).toBe(false);
    }
    for (const typed of ["*bold* and _it_", "___both___ x", "*a _b_ c* ~d~", "_a __b___", "__a _b___", "*_x_ y*"]) {
      const once = parseChatFormat(typed);
      expect(parseChatFormat(typedChatFormat(once)), typed).toEqual(once);
    }
  });
});

describe("chat formatting: showing it", () => {
  it("cuts the text where the formatting changes", () => {
    const { body, format } = parseChatFormat("a *b _c_* d");
    expect(chatPieces(body, format).map((p) => [p.text, p.marks.join("")])).toEqual([["a ", ""], ["b ", "b"], ["c", "bi"], [" d", ""]]);
    expect(chatPieces("*old* plain", null)).toEqual([{ from: 0, text: "*old* plain", marks: [] }]);
  });

  it("ignores anything stored that isn't a range of the text", () => {
    const bad = [{ s: 0, e: 99, k: "b" }, { s: -1, e: 2, k: "b" }, { s: 2, e: 1, k: "i" }, { s: 0, e: 1, k: "<script>" }, { s: 0, e: 1, k: "constructor" }, { s: "0", e: 1, k: "b" }, null, "x"];
    expect(cleanChatFormat(bad, 4)).toEqual([{ s: 0, e: 4, k: "b" }]);
    expect(cleanChatFormat("<b>", 4)).toEqual([]);
  });

  it("shortens to one line for a quote, formatting included", () => {
    const m = parseChatFormat("one\n\n  *two   three* four");
    const q = shortChatText(m, 160);
    expect(q.body).toBe("one two three four");
    expect(q.format!.map((r) => q.body.slice(r.s, r.e))).toEqual(["two three"]);
    const cut = shortChatText(m, 7);
    expect(cut.body).toBe("one two…");
    expect(cut.format!.map((r) => cut.body.slice(r.s, r.e))).toEqual(["two"]);
    expect(shortChatText(m, 3)).toEqual({ body: "one…", format: null });
  });
});

describe("chat formatting: buttons and shortcuts", () => {
  /** `[` and `]` are the selection, `|` the cursor. */
  const press = (box: string, k: ChatMark) => {
    const [s, e] = box.includes("|") ? [box.indexOf("|"), box.indexOf("|")] : [box.indexOf("["), box.indexOf("]") - 1];
    const v = box.replace(/[[\]|]/g, "");
    const r = toggleChatMark(v, s, e, k);
    const out = v.slice(0, r.from) + r.text + v.slice(r.to);
    return r.start === r.end ? `${out.slice(0, r.start)}|${out.slice(r.start)}` : `${out.slice(0, r.start)}[${out.slice(r.start, r.end)}]${out.slice(r.end)}`;
  };
  it.each<[string, ChatMark, string]>([
    ["say [hello] now", "b", "say *[hello]* now"],
    ["say *[hello]* now", "b", "say [hello] now"],
    ["say [*hello*] now", "b", "say [hello] now"],
    ["say [hello ]now", "i", "say _[hello]_ now"],
    ["say h[ell]o now", "s", "say ~[hello]~ now"],
    ["say hel|lo now", "u", "say __[hello]__ now"],
    ["_[hello]_", "u", "___[hello]___"],
    ["___[hello]___", "u", "_[hello]_"],
    ["___[hello]___", "i", "__[hello]__"],
    ["__[hello]__", "i", "___[hello]___"],
    ["[one\ntwo]", "b", "[*one*\n*two*]"],
    ["a |", "b", "a *|*"],
    ["a *|*", "b", "a |"],
    ["a *b|*", "b", "a *b*|"],
    ["[   ]", "b", "[   ]"],
  ])("%s %s", (box, k, want) => expect(press(box, k)).toBe(want));
});

describe("messages of nothing but emojis", () => {
  it.each([
    ["👍", 1], [" ❤️ ", 1], ["🎉🎉", 2], ["🎉 🎉\n🎉", 3], ["👨‍👩‍👧‍👦 👍🏽", 2], ["🇮🇳🇮🇳", 2], ["1️⃣", 1], ["🏴󠁧󠁢󠁥󠁮󠁧󠁿", 1],
    ["🎉🎉🎉🎉", 0], ["ok 👍", 0], ["12", 0], ["*", 0], ["©", 0], ["", 0], ["🎉".repeat(2_000), 0],
  ] as const)("%j is %i", (text, n) => expect(onlyEmojis(text)).toBe(n));
});
