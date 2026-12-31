/** Removes every postcondition, completeness mark, lemma and lemma use. Preconditions and loop bounds stay. */
export function strip(s: string) {
  s = s.replace(/^@complete\n/gm, "").replace(/^\s*use_lemma\(.*\)\n/gm, "");
  // A postcondition ends at the first line, outside any bracket, that starts another clause or the body.
  for (let at; (at = s.search(/^  ensures\b/m)) >= 0; ) {
    let depth = 0, end = s.length;
    for (let i = at + 2; i < s.length; i++) {
      if ("({[".includes(s[i])) depth++; else if (")}]".includes(s[i])) depth--;
      else if (s[i] === "\n" && depth === 0 && /^(?:  (?:ensures|requires|decreases)\b|=)/.test(s.slice(i + 1, i + 14))) { end = i + 1; break; }
    }
    s = s.slice(0, at) + s.slice(end);
  }
  for (let at; (at = s.search(/^proof fn /m)) >= 0; ) { const next = s.slice(at + 1).search(/^(?:pub |fn |proof |-- |@)/m); s = s.slice(0, at) + (next < 0 ? "" : s.slice(at + 1 + next)); }
  return s;
}
