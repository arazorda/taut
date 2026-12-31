// Reads the proposed surface syntax and the type declarations it needs.
//
//   rule "name" for x: T, n: Int in 1..=9 [when cond] { bool }
//   rule "name" for run of Machine [using ui_msg|server_msg] [when cond-on-flags] { at_most 1 Cmd.X | never State.Y | final State.Z }
//   example "name" [from "source"] { bool }
//
// Everything else in the file is ordinary Taut.
export type Param = { name: string; type: string; lo?: string; hi?: string };
export type Rule = {
  kind: "rule"; name: string; line: number; lines: number; params: Param[]; when?: string; body: string;
  run?: { machine: string; channel?: string; prop: "at_most" | "never" | "final"; n: number; ctor: string };
};
export type Example = { kind: "example"; name: string; from?: string; line: number; lines: number; body: string };
export type Unit = { module: string; code: string; rules: Rule[]; examples: Example[] };

/** Index just past the brace/paren that matches the opener at `at`. Skips strings and comments. */
export function matching(s: string, at: number): number {
  const close: Record<string, string> = { "{": "}", "(": ")", "[": "]" };
  const stack: string[] = [];
  for (let i = at; i < s.length; i++) {
    const c = s[i];
    if (c === '"') { for (i++; s[i] !== '"'; i++) if (s[i] === "\\") i++; continue; }
    if (c === "-" && s[i + 1] === "-") { while (i < s.length && s[i] !== "\n") i++; continue; }
    if (close[c]) stack.push(close[c]);
    else if (c === stack[stack.length - 1]) { stack.pop(); if (!stack.length) return i + 1; }
  }
  throw new Error(`unbalanced ${s[at]} at offset ${at}`);
}

export function splitTop(s: string, sep = ","): string[] {
  const out: string[] = []; let start = 0;
  for (let i = 0; i < s.length; i++) {
    if ("([{".includes(s[i])) i = matching(s, i) - 1;
    else if (s[i] === sep) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out.map((x) => x.trim()).filter(Boolean);
}

export function parseUnit(src: string): Unit {
  const module = /^module\s+([\w.]+)/m.exec(src)?.[1];
  if (!module) throw new Error("missing module line");
  const rules: Rule[] = [], examples: Example[] = [];
  let code = "", at = 0;
  const head = /^(rule|example)\s+"((?:[^"\\]|\\.)*)"([^{]*)\{/gm;
  for (let m; (m = head.exec(src)); ) {
    const open = m.index + m[0].length - 1, end = matching(src, open);
    code += src.slice(at, m.index); at = end; head.lastIndex = end;
    const line = src.slice(0, m.index).split("\n").length, lines = src.slice(m.index, end).split("\n").length;
    const body = src.slice(open + 1, end - 1).trim(), mid = m[3].trim();
    if (m[1] === "example") {
      examples.push({ kind: "example", name: m[2], from: /^from\s+"(.*)"$/.exec(mid)?.[1], line, lines, body });
      continue;
    }
    const [forPart, when] = mid.replace(/^for\s+/, "").split(/\bwhen\b/).map((x) => x.trim());
    const run = /^run of (\w+)(?:\s+using\s+(\w+))?$/.exec(forPart);
    const r: Rule = { kind: "rule", name: m[2], line, lines, params: [], when, body };
    if (run) {
      const p = /^(at_most|never|final)\s+(\d+)?\s*([\w.]+)$/.exec(body);
      if (!p) throw new Error(`line ${line}: a run rule must be 'at_most N Ctor', 'never Ctor' or 'final Ctor'`);
      r.run = { machine: run[1], channel: run[2], prop: p[1] as any, n: Number(p[2] ?? 0), ctor: p[3] };
    } else {
      r.params = splitTop(forPart).map((p) => {
        const arr = /^(\w+)\s*:\s*(Array\(.*\))$/.exec(p); if (arr) return { name: arr[1], type: arr[2] };
        const q = /^(\w+)\s*:\s*(.+?)(?:\s+in\s+(\S+?)\.\.=(\S+))?$/.exec(p);
        if (!q) throw new Error(`line ${line}: cannot read parameter '${p}'`);
        return { name: q[1], type: q[2], lo: q[3], hi: q[4] };
      });
    }
    rules.push(r);
  }
  code += src.slice(at);
  return { module, code, rules, examples };
}

/** `x: Int in 1..=9` and `xs: Array(Int in 1..=9)` in a signature become checked preconditions. */
export function lowerRanges(code: string): string {
  return code.replace(/^((?:pub )?(?:export )?fn \w+\()([^\n]*)(\)\s*->[^\n]*)$/gm, (all, head, ps, tail) => {
    const req: string[] = [];
    const next = splitTop(ps).map((p) => p
      .replace(/^(_ )?(\w+): (\w+) in (\S+?)\.\.=(\S+)$/, (_, u, n, t, lo, hi) => (req.push(`${lo} <= ${n} && ${n} <= ${hi}`), `${u ?? ""}${n}: ${t}`))
      .replace(/^(_ )?(\w+): Array\((\w+) in (\S+?)\.\.=([^)]+)\)$/, (_, u, n, t, lo, hi) => (req.push(`Array.all(${n}, fn(q) => ${lo} <= q && q <= ${hi})`), `${u ?? ""}${n}: Array(${t})`)));
    if (!req.length) return all;
    const body = / = \S.*$/.exec(tail), sig = body ? tail.slice(0, body.index) : tail;
    return `${head}${next.join(", ")}${sig}${req.map((r) => `\n  requires ${r}`).join("")}${body ? "\n" + body[0].trim() : ""}`;
  });
}

/** The part of a declaration before its body, however it is laid out. */
export function header(code: string, at: number): string {
  for (let i = at; i < code.length; i++) {
    if (code[i] === "-" && code[i + 1] === "-") { while (i < code.length && code[i] !== "\n") i++; continue; }
    if ("([{".includes(code[i])) { i = matching(code, i) - 1; continue; }
    if (code[i] === "=" && !"=<>!.".includes(code[i - 1]) && !"=>".includes(code[i + 1])) return code.slice(at, i);
  }
  return code.slice(at);
}
/** One clause of a header, such as every `requires`, or the error after `fails`. */
export const clauses = (head: string, word: string) => [...head.matchAll(new RegExp(`\\s${word}\\s+([\\s\\S]*?)(?=\\s(?:fails|uses|requires|ensures|decreases)\\s|$)`, "g"))].map((m) => m[1].trim());

// ---- type declarations, for generating inputs -------------------------------------------------
export type Ty =
  | { k: "struct"; fields: [string, string][] }
  | { k: "enum"; ctors: { name: string; payload?: string; fields?: [string, string][] }[] }
  | { k: "range"; base: string; lo: string; hi: string }
  | { k: "alias"; of: string };
export type Types = Map<string, { mod: string; ty: Ty }>;

const fieldList = (s: string) => splitTop(s).map((f) => { const i = f.indexOf(":"); return [f.slice(0, i).trim(), f.slice(i + 1).trim()] as [string, string]; });

export function readTypes(module: string, src: string, into: Types) {
  const code = src.replace(/--.*$/gm, "");
  const put = (n: string, ty: Ty) => into.set(`${module}.${n}`, { mod: module, ty });
  for (const m of code.matchAll(/^(?:pub )?domain (\w+) = (.+?) in (\S+?)\.\.=(\S+)/gm)) put(m[1], { k: "range", base: m[2], lo: m[3], hi: m[4] });
  for (const m of code.matchAll(/^(?:pub )?struct (\w+) \{/gm)) { const o = m.index! + m[0].length - 1; put(m[1], { k: "struct", fields: fieldList(code.slice(o + 1, matching(code, o) - 1)) }); }
  for (const m of code.matchAll(/^(?:pub )?opaque type (\w+) = (.+)$/gm)) put(m[1], { k: "alias", of: m[2].trim() });
  for (const m of code.matchAll(/^(?:pub )?(?:type|error) (\w+) =((?:[ \t]*\|.*)?(?:\n(?!\S).*)*)/gm)) {
    if (!m[2].trim().startsWith("|")) continue;
    const ctors = splitTop(m[2], "|").map((c) => {
      const q = /^(\w+)\s*([({])?/.exec(c)!;
      if (!q[2]) return { name: q[1] };
      const o = c.indexOf(q[2]), inner = c.slice(o + 1, matching(c, o) - 1);
      return q[2] === "(" ? { name: q[1], payload: inner.trim() } : { name: q[1], fields: fieldList(inner) };
    });
    put(m[1], { k: "enum", ctors });
  }
}
