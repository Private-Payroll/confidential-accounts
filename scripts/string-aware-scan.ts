/** A string-aware scan of compiled contract text: balanced call spans and the string literals among their arguments. */

/**
 * The index just past the `)` closing the `(` at `open`, or -1 if unbalanced; quotes of all three kinds and comments
 * are skipped, because the generated code carries brackets inside both.
 */
export function spanEnd(text: string, open: number): number {
  const OPEN: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const close = OPEN[text.charAt(open)];
  if (close === undefined) throw new Error(`spanEnd: index ${open} is not an opening bracket`);
  const stack: string[] = [close];
  let i = open + 1;
  while (i < text.length) {
    const c = text.charAt(i);
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      i += 1;
      while (i < text.length && text[i] !== quote) i += text[i] === '\\' ? 2 : 1;
      i += 1;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const e = text.indexOf('*/', i + 2);
      i = e === -1 ? text.length : e + 2;
      continue;
    }
    const closing = OPEN[c];
    if (closing !== undefined) {
      stack.push(closing);
      i += 1;
      continue;
    }
    if (c === ')' || c === ']' || c === '}') {
      if (stack[stack.length - 1] !== c) return -1;
      stack.pop();
      i += 1;
      if (stack.length === 0) return i;
      continue;
    }
    i += 1;
  }
  return -1;
}

/**
 * Every `name(` … `)` argument span in `text`, in source order. Needles carry no namespace prefix, because the method
 * text depends on the module loader; a needle starting with `.` is its own anchor, so `.assert` never matches `typeAssert(`.
 */
export function callSpans(text: string, name: string): { start: number; end: number; args: string }[] {
  const out: { start: number; end: number; args: string }[] = [];
  const needle = name + '(';
  let from = 0;
  for (;;) {
    const at = text.indexOf(needle, from);
    if (at === -1) return out;
    // A call, not a longer identifier ending in `name`; a needle starting with `.` already carries that anchor.
    const before = text.charAt(at - 1);
    if (!name.startsWith('.') && /[A-Za-z0-9_$]/.test(before)) {
      from = at + 1;
      continue;
    }
    const open = at + needle.length - 1;
    const end = spanEnd(text, open);
    if (end === -1) throw new Error(`callSpans: unbalanced ${name}( at ${at}`);
    out.push({ start: at, end, args: text.slice(open + 1, end - 1) });
    // Advance by one, not to the span's end, so a call nested inside one of the same name is found too.
    from = at + 1;
  }
}

/**
 * As `callSpans`, with any `name(...)` span nested inside another blanked out of the outer one's text, offsets kept,
 * so a nested ledger query never donates its field index to its parent.
 */
export function callSpansFlat(text: string, name: string): string[] {
  const spans = callSpans(text, name);
  return spans.map((s) => {
    let body = s.args;
    const inner = spans.filter((o) => o.start > s.start && o.end <= s.end);
    for (const o of inner) {
      const rel = o.start - (s.start + name.length + 1);
      if (rel < 0 || rel >= body.length) continue;
      const len = o.end - o.start;
      body = body.slice(0, rel) + ' '.repeat(len) + body.slice(rel + len);
    }
    return body;
  });
}

/** String literals that are DIRECT arguments of a call whose argument text is `args`. */
export function topLevelStrings(args: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let i = 0;
  while (i < args.length) {
    const c = args[i];
    if (c === '(' || c === '[' || c === '{') {
      depth += 1;
      i += 1;
      continue;
    }
    if (c === ')' || c === ']' || c === '}') {
      depth -= 1;
      i += 1;
      continue;
    }
    if (c === "'" || c === '"') {
      const quote = c;
      let j = i + 1;
      let value = '';
      while (j < args.length && args[j] !== quote) {
        if (args[j] === '\\') {
          value += args[j + 1];
          j += 2;
          continue;
        }
        value += args[j];
        j += 1;
      }
      if (depth === 0) out.push(value);
      i = j + 1;
      continue;
    }
    i += 1;
  }
  return out;
}
