/**
 * Each place a compiled circuit calls a derivation, with the arguments it passes in order, `self` for the contract's
 * own address: a derivation keyed on that address is frozen by its arguments' order, which no pure circuit shows.
 */
import { classifyQuery, indexDescriptor } from '../../scripts/artifact-scan.js';
import { listAt, methodsOf } from './writes-in-the-compiled-code.js';

const KERNEL_READ =
  /^_descriptor_\d+\.fromValue\(__compactRuntime\.queryLedgerState\(context,([\s\S]*)\)\.value\)\.bytes$/u;

/** Whether an argument reads the contract's own address: the kernel's first slot, not a ledger field. */
function readsSelf(text: string, desc: string): boolean {
  const read = KERNEL_READ.exec(text);
  if (read === null) return false;
  const query = classifyQuery(read[1]!, desc);
  return query.root === 'kernel' && query.slot === 0;
}

/** The arguments of one call, split at their own commas. */
function argumentsOf(call: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 1;
  for (let i = 1; i < call.length - 1; i += 1) {
    const c = call[i]!;
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth -= 1;
    else if (c === ',' && depth === 0) {
      out.push(call.slice(from, i));
      from = i + 1;
    }
  }
  out.push(call.slice(from, call.length - 1));
  return out.map((a) => a.trim()).filter((a) => a !== '');
}

/** One argument as the record writes it. */
function argumentNamed(text: string, desc: string): string {
  if (readsSelf(text, desc)) return 'self';
  if (text.includes('queryLedgerState(')) return 'a ledger read';
  return text.replace(/\s+/gu, '').replace(/_\d+\b/gu, '');
}

/** Every call of the compiled `_<derivation>_0` inside a circuit's method, in the order the code holds them. */
export function callSitesOf(js: string, derivation: string): { in: string; args: string[] }[] {
  const callee = `this._${derivation}_0(`;
  const out: { in: string; args: string[] }[] = [];
  const desc = indexDescriptor(js);
  for (const [method, body] of methodsOf(js)) {
    for (let at = body.indexOf(callee); at >= 0; at = body.indexOf(callee, at + 1)) {
      out.push({
        in: method.replace(/^_|_\d+$/gu, ''),
        args: argumentsOf(listAt(body, at + callee.length - 1)).map((a) => argumentNamed(a, desc))
      });
    }
  }
  return out;
}
