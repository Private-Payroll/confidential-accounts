/**
 * Which ledger fields each proving circuit writes, read from the compiled contract's own JavaScript: each query holding
 * an insert, a removal or an increment, placed in a field by its whole path through the contract's own field table.
 */
import type { FieldPath } from '../../packages/web-shared/src/ledger-field-paths.js';
import { callSpansFlat, classifyQuery, fieldReadAt, indexDescriptor } from '../../scripts/artifact-scan.js';

const METHOD = /^ {2}(?:async )?(_[A-Za-z0-9]+_\d+)\(/gmu;
const CALL = /this\.(_[A-Za-z0-9]+_\d+)\(/gu;
const WRITES = /\{ (?:ins|rem|addi|subi): /u;

/** Each method of the compiled contract class, by its compiled name, with its text. */
export function methodsOf(js: string): Map<string, string> {
  const starts = [...js.matchAll(METHOD)].map((m) => ({ name: m[1]!, at: m.index }));
  const end = js.indexOf('\nexport function ledger');
  if (starts.length === 0 || end < 0)
    throw new Error('the compiled contract has no class methods or no ledger reader where they are expected');
  return new Map(starts.map((s, i) => [s.name, js.slice(s.at, i + 1 < starts.length ? starts[i + 1]!.at : end)]));
}

/** The text of a bracketed list or call starting at `open`, from its opening bracket to the one that closes it. */
export function listAt(text: string, open: number): string {
  const closer = text[open] === '(' ? ')' : ']';
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === text[open]) depth += 1;
    else if (text[i] === closer && (depth -= 1) === 0) return text.slice(open, i + 1);
  }
  throw new Error('a list or call in the compiled contract is never closed');
}

/** The fields one method's own queries write; refuses a write it cannot place in a field. */
function fieldsWrittenIn(body: string, method: string, desc: string, paths: readonly FieldPath[]): string[] {
  const out: string[] = [];
  for (const args of callSpansFlat(body, 'queryLedgerState')) {
    if (!WRITES.test(args)) continue;
    const query = classifyQuery(args, desc);
    if (query.root === 'contract') out.push(fieldReadAt(paths, query.steps, method).name);
  }
  return out;
}

/**
 * The fields each named circuit writes, by name and in the ledger's order: its own method and every method it
 * reaches. Refuses a circuit the compiled code has no method for.
 */
export function writesOfCircuits(
  js: string,
  circuits: readonly string[],
  paths: readonly FieldPath[]
): Record<string, string[]> {
  const methods = methodsOf(js);
  const desc = indexDescriptor(js);
  return Object.fromEntries(
    circuits.map((circuit) => {
      const entry = `_${circuit}_0`;
      if (!methods.has(entry)) throw new Error(`the compiled contract has no method for the circuit ${circuit}`);
      const seen = new Set<string>();
      const written = new Set<string>();
      const todo = [entry];
      while (todo.length > 0) {
        const name = todo.pop()!;
        const body = methods.get(name);
        if (seen.has(name) || body === undefined) continue;
        seen.add(name);
        for (const f of fieldsWrittenIn(body, name, desc, paths)) written.add(f);
        for (const c of body.matchAll(CALL)) todo.push(c[1]!);
      }
      return [circuit, paths.map((p) => p.name).filter((name) => written.has(name))];
    })
  );
}
