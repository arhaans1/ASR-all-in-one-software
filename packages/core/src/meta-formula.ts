/**
 * Safe arithmetic for custom Meta Ads metrics (docs/META_ADS.md "Custom metrics"): `+`, `-`, `*`, `/`, parentheses,
 * numbers and metric ids, nothing else. A small tokenizer and recursive-descent parser build a tree that is worked out
 * by walking it: no `eval`, no functions, no property access. Division by zero, or a metric with no value, gives no
 * value (null) instead of Infinity. Safe to import in the browser.
 */

export type FormulaNode =
  | { t: "num"; v: number }
  | { t: "var"; id: string }
  | { t: "neg"; a: FormulaNode }
  | { t: "op"; op: "+" | "-" | "*" | "/"; a: FormulaNode; b: FormulaNode };

export type ParsedFormula = { ok: true; node: FormulaNode; vars: string[] } | { ok: false; error: string };

export const MAX_FORMULA_LENGTH = 500;
const MAX_TOKENS = 200;
const MAX_DEPTH = 40;

type Token = { k: "num"; v: number; at: number } | { k: "id"; v: string; at: number } | { k: "op"; v: "+" | "-" | "*" | "/"; at: number } | { k: "(" | ")"; at: number };

const OPS: Record<string, "+" | "-" | "*" | "/"> = { "+": "+", "-": "-", "−": "-", "*": "*", "×": "*", "/": "/", "÷": "/" };

class FormulaError extends Error {}

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "(" || ch === ")") {
      out.push({ k: ch, at: i });
      i++;
    } else if (OPS[ch]) {
      out.push({ k: "op", v: OPS[ch]!, at: i });
      i++;
    } else if (/[0-9.]/.test(ch)) {
      // 5000, 5,000, 5_000, 0.25, .25
      const m = /^(?:\d[\d,_]*(?:\.\d+)?|\.\d+)/.exec(src.slice(i));
      if (!m) throw new FormulaError(`“${ch}” at position ${i + 1} isn't a number`);
      const text = m[0].replace(/[,_]/g, "");
      const v = Number(text);
      if (!Number.isFinite(v) || text.length > 20) throw new FormulaError(`“${m[0]}” isn't a number the formula can use`);
      out.push({ k: "num", v, at: i });
      i += m[0].length;
    } else if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      if (m[0].length > 60) throw new FormulaError(`“${m[0].slice(0, 20)}…” is too long for a metric name`);
      out.push({ k: "id", v: m[0].toLowerCase(), at: i });
      i += m[0].length;
    } else {
      throw new FormulaError(`“${ch}” at position ${i + 1} can't be used: only + - * / ( ), numbers and metric names`);
    }
    if (out.length > MAX_TOKENS) throw new FormulaError("The formula is too long");
  }
  return out;
}

/** Parses a formula. `vars` lists the metric ids it uses, each once, in order. */
export function parseFormula(src: string): ParsedFormula {
  const text = (src ?? "").trim();
  if (!text) return { ok: false, error: "Write a formula, e.g. meta_add_to_cart - meta_purchases" };
  if (text.length > MAX_FORMULA_LENGTH) return { ok: false, error: `Keep the formula under ${MAX_FORMULA_LENGTH} characters` };
  try {
    const tokens = tokenize(text);
    let pos = 0;
    const vars: string[] = [];
    const peek = () => tokens[pos];
    const describe = (t: Token | undefined) => (!t ? "the end" : t.k === "num" ? `“${t.v}”` : t.k === "id" ? `“${t.v}”` : t.k === "op" ? `“${t.v}”` : `“${t.k}”`);

    const expr = (depth: number): FormulaNode => {
      if (depth > MAX_DEPTH) throw new FormulaError("Too many brackets inside each other");
      let left = term(depth);
      for (let t = peek(); t?.k === "op" && (t.v === "+" || t.v === "-"); t = peek()) {
        pos++;
        left = { t: "op", op: t.v, a: left, b: term(depth) };
      }
      return left;
    };
    const term = (depth: number): FormulaNode => {
      let left = factor(depth);
      for (let t = peek(); t?.k === "op" && (t.v === "*" || t.v === "/"); t = peek()) {
        pos++;
        left = { t: "op", op: t.v, a: left, b: factor(depth) };
      }
      return left;
    };
    const factor = (depth: number): FormulaNode => {
      if (depth > MAX_DEPTH) throw new FormulaError("The formula is nested too deeply");
      const t = peek();
      if (!t) throw new FormulaError("The formula ends too early: a number or metric is missing at the end");
      if (t.k === "op" && (t.v === "-" || t.v === "+")) {
        pos++;
        const a = factor(depth + 1);
        return t.v === "-" ? { t: "neg", a } : a;
      }
      if (t.k === "num") {
        pos++;
        return { t: "num", v: t.v };
      }
      if (t.k === "id") {
        pos++;
        if (!vars.includes(t.v)) vars.push(t.v);
        return { t: "var", id: t.v };
      }
      if (t.k === "(") {
        pos++;
        const inner = expr(depth + 1);
        const close = peek();
        if (close?.k !== ")") throw new FormulaError(`A “)” is missing${close ? ` before ${describe(close)} at position ${close.at + 1}` : " at the end"}`);
        pos++;
        return inner;
      }
      throw new FormulaError(`${describe(t)} at position ${t.at + 1} isn't expected there`);
    };

    const node = expr(0);
    if (pos < tokens.length) {
      const t = tokens[pos]!;
      throw new FormulaError(t.k === ")" ? `There's an extra “)” at position ${t.at + 1}` : `${describe(t)} at position ${t.at + 1} isn't expected there: is an operator missing?`);
    }
    return { ok: true, node, vars };
  } catch (error) {
    if (error instanceof FormulaError) return { ok: false, error: error.message };
    throw error;
  }
}

/** Works the formula out; null when a metric has no value or something is divided by zero. */
export function evalFormula(node: FormulaNode, get: (id: string) => number | null): number | null {
  const walk = (n: FormulaNode): number | null => {
    switch (n.t) {
      case "num":
        return n.v;
      case "var": {
        const v = get(n.id);
        return v == null || !Number.isFinite(v) ? null : v;
      }
      case "neg": {
        const a = walk(n.a);
        return a == null ? null : -a;
      }
      case "op": {
        const a = walk(n.a);
        const b = walk(n.b);
        if (a == null || b == null) return null;
        if (n.op === "+") return a + b;
        if (n.op === "-") return a - b;
        if (n.op === "*") return a * b;
        return b === 0 ? null : a / b;
      }
    }
  };
  const v = walk(node);
  return v == null || !Number.isFinite(v) ? null : v;
}
