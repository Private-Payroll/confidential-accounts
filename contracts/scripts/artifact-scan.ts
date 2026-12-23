/**
 * Reads each compiled contract's fields, circuits, asserts, witnesses and calls off its emitted methods' own text.
 * Nothing is read from a module-scope identifier, because that text depends on the loader; names come from contract-info.json.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { CONTRACT_TABLE } from 'vaults-contracts/contract-sources';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { fieldAt, type FieldPath, fieldPathsOf } from 'vaults-core/midnight/ledger-field-paths.js';

import { callSpansFlat, spanEnd, topLevelStrings } from './string-aware-scan.js';

export { callSpans, callSpansFlat, spanEnd, topLevelStrings } from './string-aware-scan.js';

/* ------------------------------------------------------------- the model --- */

export type LedgerField = {
  readonly name: string;
  /** A bare number at a flat top level; an array once the state has nested. */
  readonly index: number | readonly number[];
  readonly storage: string;
  readonly exported: boolean;
};

export type Use = {
  /** `[]` when the circuit does it itself; otherwise the helper chain that does. */
  readonly via: readonly string[];
};

export type Use2 = Use & { readonly circuit: string };
export type FieldUse = Use & { readonly field: string };
export type AssertUse = Use & { readonly message: string };
export type WitnessUse = Use & { readonly witness: string };
export type CallUse = Use & { readonly contract: string; readonly circuit: string };

export type CircuitModel = {
  readonly name: string;
  /** Circuits of the SAME contract this one calls, directly or through a helper. */
  readonly uses: readonly Use2[];
  readonly pure: boolean;
  readonly signature: string;
  readonly reads: readonly FieldUse[];
  readonly writes: readonly FieldUse[];
  readonly asserts: readonly AssertUse[];
  readonly witnesses: readonly WitnessUse[];
  readonly calls: readonly CallUse[];
  readonly kernel: readonly KernelUse[];
};

/**
 * A verifier key, or the reason there is not one. `null` is not permitted: a
 * blank cell reads as "this circuit has no key", which is a different claim.
 */
export type KeyFact =
  | { readonly measured: true; readonly bytes: number; readonly sha256: string }
  | { readonly measured: false; readonly why: string };

export type ContractModel = {
  readonly label: string;
  /**
   * The constructor's writes, kept apart from the circuits': it writes every field once to initialise it, and it is
   * the only writer of a field no circuit writes, such as the vault's `account`.
   */
  readonly ctor: CircuitModel | null;
  readonly source: string;
  readonly artifact: string;
  readonly compilerVersion: string;
  readonly languageVersion: string;
  readonly runtimeVersion: string;
  readonly fields: readonly LedgerField[];
  readonly circuits: readonly CircuitModel[];
  readonly witnessNames: readonly string[];
  readonly keys: ReadonlyMap<string, KeyFact>;
  /** Circuits this contract declares it CALLS on another contract, from `contract-info.json`. */
  readonly declaredCallees: readonly { readonly contract: string; readonly circuit: string }[];
};

/* --------------------------------------------------------- the artifacts --- */

export type ArtifactSpec = {
  readonly label: string;
  /** The `.compact` a person edits. Carried so a refusal can name it. */
  readonly source: string;
  /** Directory holding `contract/` and `compiler/`. */
  readonly managed: string;
};

/** Every contract in `CONTRACT_TABLE`, by its type's name, main file and compiled folder, so no second list exists. */
export const ARTIFACTS: readonly ArtifactSpec[] = Object.values(CONTRACT_TABLE).map((c) => ({
  label: c.name,
  source: c.source,
  managed: c.compiled
}));

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

/** `Uint<0..255>` — the one-byte cell the runtime addresses a top-level field with. */
export function indexDescriptor(moduleText: string): string {
  const found = [
    ...moduleText.matchAll(/const (_descriptor_\d+) = new __compactRuntime\.CompactTypeUnsignedInteger\(255n, 1\);/g)
  ];
  if (found.length !== 1) {
    throw new Error(
      `artifact-scan: expected exactly ONE Uint<0..255> descriptor to address ledger fields with, found ${found.length}. ` +
        'The field index is decoded through it, so a wrong one is a table of edges that are all subtly misattributed. ' +
        'Nothing was emitted.'
    );
  }
  return found[0][1];
}

/** A global matcher for every step `desc` encodes, read as `Nn`. */
const stepsRe = (desc: string): RegExp =>
  new RegExp(desc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.toValue\\((\\d+)n\\)', 'g');

/**
 * Each field's path as its `ledger()` accessor reads it: the steps of the first `idx` in its member, a second
 * statement of what `compiler/contract-info.json` says.
 */
export function pathsFromLedgerFn(moduleText: string, desc: string): Map<string, readonly number[]> {
  const at = moduleText.indexOf('export function ledger(');
  if (at === -1) throw new Error('artifact-scan: no `export function ledger(` in the artifact.');
  const bodyOpen = moduleText.indexOf('{', at);
  const body = moduleText.slice(bodyOpen, spanEnd(moduleText, bodyOpen));
  const obj = body.slice(body.indexOf('return {') + 'return '.length);
  const objBody = obj.slice(1, spanEnd(obj, 0) - 1);

  const out = new Map<string, readonly number[]>();
  const take = (member: string) => {
    const name = /^\s*(?:get\s+)?([A-Za-z_$][A-Za-z0-9_$]*)/.exec(member)?.[1];
    const idx = member.indexOf('idx:');
    const open = idx === -1 ? -1 : member.indexOf('[', member.indexOf('path:', idx));
    if (name === undefined || open === -1) return;
    out.set(
      name,
      [...member.slice(open, spanEnd(member, open)).matchAll(stepsRe(desc))].map((m) => Number(m[1]))
    );
  };
  // Top-level members of the returned object, each `name: {`, `get name() {` or `name,`, split at commas outside brackets.
  let start = 0;
  for (let i = 0; i < objBody.length;) {
    const c = objBody[i];
    if (c === '(' || c === '[' || c === '{') i = spanEnd(objBody, i);
    else if (c === ',') {
      take(objBody.slice(start, i));
      i += 1;
      start = i;
    } else i += 1;
  }
  take(objBody.slice(start));
  return out;
}

const leadsTo = (path: readonly number[], steps: readonly number[]): boolean =>
  steps.length <= path.length && steps.every((s, i) => s === path[i]);

/* Two fields at one path, or one inside another's, would leave a step list naming whichever comes first. */
const pathsShared = (stated: readonly FieldPath[]): string[] =>
  stated.flatMap((a, i) =>
    stated
      .slice(i + 1)
      .filter((b) => leadsTo(a.path, b.path) || leadsTo(b.path, a.path))
      .map((b) => `${a.name} [${a.path.join(', ')}] and ${b.name} [${b.path.join(', ')}] share a path`)
  );

/** Each field the two tables place differently or only one states, and each pair sharing a path, as one line. */
export function fieldTablesDisagree(stated: readonly FieldPath[], moduleText: string, desc: string): string[] {
  const read = pathsFromLedgerFn(moduleText, desc);
  const named = new Set(stated.map((f) => f.name));
  const moved = stated.flatMap((f) => {
    const seen = read.get(f.name);
    return seen !== undefined && seen.length === f.path.length && seen.every((s, i) => s === f.path[i])
      ? []
      : [
          `${f.name}: contract-info says [${f.path.join(', ')}], ledger() reads ${seen ? `[${seen.join(', ')}]` : 'nothing'}`
        ];
  });
  const unstated = [...read].flatMap(([name, seen]) =>
    named.has(name) ? [] : [`${name}: ledger() reads [${seen.join(', ')}], contract-info states no such field`]
  );
  return [...moved, ...unstated, ...pathsShared(stated)];
}

/**
 * Verifier keys as they are on disk, or the reason there are none. No generated document quotes them, because a
 * separate build makes them and most copies of this repository have never run it.
 */
function readKeys(root: string, spec: ArtifactSpec, circuitNames: readonly string[]): Map<string, KeyFact> {
  const dir = join(root, spec.managed, 'keys');
  const out = new Map<string, KeyFact>();
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.verifier'));
  } catch {
    // An ordinary compile leaves no `keys/`, so the fact names the measurement not taken instead of a zero.
    for (const c of circuitNames) {
      out.set(c, { measured: false, why: `${spec.managed}/keys is not on disk` });
    }
    return out;
  }
  for (const c of circuitNames) {
    const file = `${c}.verifier`;
    if (!names.includes(file)) {
      out.set(c, { measured: false, why: `${spec.managed}/keys/${file} is not on disk` });
      continue;
    }
    const bytes = statSync(join(dir, file)).size;
    out.set(c, { measured: true, bytes, sha256: sha256(readFileSync(join(dir, file))) });
  }
  return out;
}

/** What `compiler/contract-info.json` states, as far as this reader uses it. */
type ContractInfo = {
  readonly 'compiler-version': string;
  readonly 'language-version': string;
  readonly 'runtime-version': string;
  readonly circuits: readonly {
    readonly name: string;
    readonly pure: boolean;
    readonly arguments?: readonly { readonly name: string; readonly type?: unknown }[];
    readonly 'result-type'?: unknown;
  }[];
  readonly witnesses: readonly { readonly name: string }[];
  readonly contracts?: readonly { readonly name: string; readonly circuits: readonly { readonly name: string }[] }[];
  readonly ledger: readonly { readonly name: string; readonly storage: string; readonly exported: boolean }[];
};

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const everyIs = <T>(v: unknown, is: (x: unknown) => x is T): v is readonly T[] => Array.isArray(v) && v.every(is);
const isNamed = (x: unknown): x is { readonly name: string } => isRecord(x) && typeof x.name === 'string';
const isCircuit = (x: unknown): x is ContractInfo['circuits'][number] =>
  isRecord(x) &&
  typeof x.name === 'string' &&
  typeof x.pure === 'boolean' &&
  (x.arguments === undefined || everyIs(x.arguments, isNamed));
const isField = (x: unknown): x is ContractInfo['ledger'][number] =>
  isRecord(x) && typeof x.name === 'string' && typeof x.storage === 'string' && typeof x.exported === 'boolean';
const isCallee = (x: unknown): x is NonNullable<ContractInfo['contracts']>[number] =>
  isRecord(x) && typeof x.name === 'string' && everyIs(x.circuits, isNamed);

/** `Bytes<32>`, `Uint<0..N>`, `struct X<…>` — as `contract-info.json` states it. */
export function typeText(t: unknown): string {
  if (t === null || t === undefined) return '?';
  const o: Readonly<Record<string, unknown>> = isRecord(t) ? t : {};
  const n = o['type-name'];
  if (n === 'Bytes') return `Bytes<${String(o.length)}>`;
  if (n === 'Uint') return `Uint<0..${String(o.maxval)}>`;
  if (n === 'Boolean') return 'Boolean';
  if (n === 'Field') return 'Field';
  if (n === 'Vector') return `Vector<${String(o.length)}, ${typeText(o.type)}>`;
  if (n === 'Struct') return `struct ${String(o.name)}`;
  if (n === 'Tuple')
    return Array.isArray(o.types) && o.types.length > 0 ? `[${o.types.map(typeText).join(', ')}]` : '[]';
  if (n === 'Opaque') return `Opaque<${String(o.name)}>`;
  if (n === 'Enum') return `enum ${String(o.name)}`;
  return String(n ?? JSON.stringify(t));
}

/* ------------------------------------------------------------ the reader --- */

type MethodKind = 'circuit' | 'witness' | 'internal';

type Method = {
  readonly name: string;
  readonly kind: MethodKind;
  /** For a witness wrapper, the witness it calls. */
  readonly witness?: string;
  /** For a circuit body, the circuit's name with the `_`/`_N` stripped. */
  readonly circuit?: string;
  readonly text: string;
  readonly callsMethods: readonly string[];
  readonly readsFields: readonly string[];
  readonly writesFields: readonly string[];
  readonly assertMessages: readonly string[];
  readonly crossCalls: readonly { contract: string; circuit: string }[];
  readonly kernelUses: readonly { slot: number | null; kind: 'reads' | 'writes' }[];
};

/**
 * Classifies `_X_N`, first match winning: a method calling `this.witnesses.X(` is X's wrapper, one whose name strips to
 * a circuit contract-info.json names is that circuit's body, anything else is internal and is walked through only.
 */
function classify(
  name: string,
  text: string,
  circuitNames: ReadonlySet<string>
): { kind: MethodKind; witness?: string; circuit?: string } {
  const w = /this\.witnesses\.([A-Za-z_$][A-Za-z0-9_$]*)\(/.exec(text);
  if (w) return { kind: 'witness', witness: w[1] };
  const bare = /^_(.+)_\d+$/.exec(name)?.[1];
  if (bare && circuitNames.has(bare)) return { kind: 'circuit', circuit: bare };
  return { kind: 'internal' };
}

/**
 * Which state an op array addresses: this contract's ledger or the kernel context, whose slot numbers overlap the
 * fields'. Only the four observed shapes are recognised; any other is refused with the op array printed.
 */
export type QueryKind =
  | { root: 'contract'; kind: 'reads' | 'writes'; steps: readonly number[] }
  | { root: 'kernel'; kind: 'reads' | 'writes'; slot: number | null };

export function classifyQuery(args: string, desc: string): QueryKind {
  const escaped = desc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const indexRe = new RegExp(escaped + '\\.toValue\\((\\d+)n\\)');
  const writes = /\{\s*ins\s*:/.test(args);
  const open = args.indexOf('[');
  const flat = args.slice(open + 1).replace(/\s+/g, ' ');

  // The ops, split at the top level of the array, so each is matched whole.
  const ops: string[] = [];
  let i = 0;
  while (i < flat.length) {
    const brace = flat.indexOf('{', i);
    const quote = flat.indexOf("'", i);
    if (brace === -1 && quote === -1) break;
    if (quote !== -1 && (brace === -1 || quote < brace)) {
      const close = flat.indexOf("'", quote + 1);
      ops.push(flat.slice(quote, close + 1));
      i = close + 1;
      continue;
    }
    const end = spanEnd(flat, brace);
    if (end === -1) break;
    ops.push(flat.slice(brace, end));
    i = end;
  }

  // After `p` value pushes this contract's state sits at depth `p`, so only `dup n = p` is its ledger; every other
  // dig or swap is recorded as outside it, so a writer is never attributed to a field the circuit never touches.
  let pushed = 0;
  const stepsFrom = (k: number): number[] =>
    [...ops.slice(k).join(' ').matchAll(stepsRe(desc))].map((m) => Number(m[1]));
  for (const [k, op] of ops.entries()) {
    if (/^\{ push: /.test(op) && !indexRe.test(op)) {
      pushed += 1;
      continue;
    }

    const dug = /^\{ (dup|swap): \{ n: (\d+) \}/.exec(op);
    if (dug) {
      if (dug[1] === 'dup' && Number(dug[2]) === pushed) {
        const steps = stepsFrom(k);
        if (steps.length > 0) return { root: 'contract', kind: writes ? 'writes' : 'reads', steps };
        break;
      }
      const slot = indexRe.exec(args);
      return { root: 'kernel', kind: writes ? 'writes' : 'reads', slot: slot ? Number(slot[1]) : null };
    }

    // A leading `idx`, or a push of the field index through the index descriptor, writes the state already on top;
    // a push of anything else, such as an amount, does not.
    if ((/^\{ idx: /.test(op) || /^\{ push: /.test(op)) && indexRe.test(op)) {
      return { root: 'contract', kind: writes ? 'writes' : 'reads', steps: stepsFrom(k) };
    }
    break;
  }

  throw new Error(
    'artifact-scan: an op array selects its root in a shape this does not recognise, so it is ' +
      'not known whether it addresses the contract ledger or the kernel. Reading it either way ' +
      'would be a guess. Nothing was emitted. The array begins:\n    ' +
      flat.slice(0, 240)
  );
}

/** Kernel state one method touched, named by the intrinsic that touched it. */
export type KernelUse = Use & {
  readonly through: string;
  readonly slot: number | null;
  readonly kind: 'reads' | 'writes';
};

/**
 * The ledger fields and kernel slots one method touches; `ins` decides a write, because a map write also walks in
 * with `idx`.
 */
export function queriesIn(
  text: string,
  desc: string,
  paths: readonly FieldPath[],
  where: string
): {
  reads: string[];
  writes: string[];
  kernel: { slot: number | null; kind: 'reads' | 'writes' }[];
} {
  const reads: string[] = [];
  const writes: string[] = [];
  const kernel: { slot: number | null; kind: 'reads' | 'writes' }[] = [];
  for (const args of callSpansFlat(text, 'queryLedgerState')) {
    let q: QueryKind;
    try {
      q = classifyQuery(args, desc);
    } catch (e) {
      throw new Error(`${where}: ${messageOf(e)}`, { cause: e });
    }
    if (q.root === 'kernel') {
      kernel.push({ slot: q.slot, kind: q.kind });
      continue;
    }
    (q.kind === 'writes' ? writes : reads).push(fieldReadAt(paths, q.steps, where).name);
  }
  return { reads, writes, kernel };
}

/** The field the steps of one access lead to, refused when they lead to none or stop short of a whole path. */
export function fieldReadAt(paths: readonly FieldPath[], steps: readonly number[], where: string): FieldPath {
  let field: FieldPath | undefined;
  try {
    field = fieldAt(paths, steps);
  } catch (e) {
    throw new Error(`artifact-scan: ${where}: ${messageOf(e)}. Nothing was emitted.`, { cause: e });
  }
  if (field !== undefined) return field;
  throw new Error(
    `artifact-scan: ${where} reads steps [${steps.join(', ')}], which stop short of any field. Nothing was emitted.`
  );
}

/** `compiler/contract-info.json`, refused unless it has every part this reader uses, in the types it uses them. */
function readContractInfo(text: string, label: string): ContractInfo {
  const v: unknown = JSON.parse(text);
  if (
    isRecord(v) &&
    typeof v['compiler-version'] === 'string' &&
    typeof v['language-version'] === 'string' &&
    typeof v['runtime-version'] === 'string' &&
    everyIs(v.circuits, isCircuit) &&
    everyIs(v.witnesses, isNamed) &&
    (v.contracts === undefined || everyIs(v.contracts, isCallee)) &&
    everyIs(v.ledger, isField)
  ) {
    return {
      'compiler-version': v['compiler-version'],
      'language-version': v['language-version'],
      'runtime-version': v['runtime-version'],
      circuits: v.circuits,
      witnesses: v.witnesses,
      ...(everyIs(v.contracts, isCallee) ? { contracts: v.contracts } : {}),
      ledger: v.ledger
    };
  }
  throw new Error(
    `artifact-scan: ${label}'s compiler/contract-info.json is not in the shape this reader knows, so nothing was emitted.`
  );
}

/** Refuses when contract-info.json and the ledger() accessors state the field table differently. */
function fieldTablesAgree(spec: ArtifactSpec, paths: readonly FieldPath[], moduleText: string, desc: string): void {
  const disagreements = fieldTablesDisagree(paths, moduleText, desc);
  if (disagreements.length > 0) {
    throw new Error(
      `artifact-scan: ${spec.label}'s two statements of the ledger field table disagree:\n  ` +
        disagreements.join('\n  ') +
        '\nEvery edge is decoded through this table, so nothing was emitted.'
    );
  }
}

/** Refuses a read that found no assert or no field access: an extraction failure, never a contract without them. */
function extractionFound(spec: ArtifactSpec, circuits0: CircuitModel[]): void {
  // A contract with no assert extracted is an extraction failure, not a contract without guards.
  const totalAsserts = circuits0.reduce((n, c) => n + c.asserts.length, 0);
  if (totalAsserts === 0) {
    throw new Error(
      `artifact-scan: ${spec.label} yielded ZERO asserts across ${circuits0.length} circuits. ` +
        'A contract with no guards at all is not what this is; the assert extraction has stopped matching. Nothing was emitted.'
    );
  }

  // No field access extracted is an extraction failure too: if a loader rewrote the index descriptor's name, every
  // read would classify as a kernel access and the reads and writes would come back empty instead of failing.
  const totalFields = circuits0.reduce((n, c) => n + c.reads.length + c.writes.length, 0);
  if (totalFields === 0) {
    throw new Error(
      `artifact-scan: ${spec.label} yielded ZERO ledger reads and writes across ${circuits0.length} circuits. ` +
        'A contract that touches no state is not what this is; the field-index descriptor has stopped matching. Nothing was emitted.'
    );
  }
}

/** Read both compiled artifacts and both sources into a model of each. */
export async function readContract(root: string, spec: ArtifactSpec): Promise<ContractModel> {
  const infoPath = join(root, spec.managed, 'compiler', 'contract-info.json');
  const artifactPath = join(root, spec.managed, 'contract', 'index.js');
  // `maxval` exceeds a JavaScript number and `JSON.parse` rounds it, so integer literals become strings first and
  // keep the exact digits the compiler wrote.
  const infoText = readFileSync(infoPath, 'utf8').replace(/("maxval"\s*:\s*)(\d+)/g, '$1"$2"');
  const info = readContractInfo(infoText, spec.label);

  const moduleText = readFileSync(artifactPath, 'utf8');
  const desc = indexDescriptor(moduleText);

  // The field table as contract-info.json and as the `ledger()` accessors state it, from two compiler passes, compared.
  const paths = fieldPathsOf(info);
  fieldTablesAgree(spec, paths, moduleText, desc);

  const circuitNames = new Set(info.circuits.map((c) => c.name));
  const mod: unknown = await import(artifactPath);
  if (!isRecord(mod) || typeof mod.Contract !== 'function') {
    throw new Error(
      `artifact-scan: ${spec.label}'s contract/index.js exports no Contract class, so nothing was emitted.`
    );
  }
  const proto: object = mod.Contract.prototype;
  const initialState: unknown = Reflect.get(proto, 'initialState');

  const methods = new Map<string, Method>();
  // `initialState` is the constructor's body and does not match `_<name>_<n>`, so it is named here.
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (!/^_.+_\d+$/.test(name) && name !== 'initialState') continue;
    const fn: unknown = Reflect.get(proto, name);
    if (typeof fn !== 'function') continue;
    const text = fn.toString();
    const k =
      name === 'initialState'
        ? { kind: 'circuit' as MethodKind, circuit: 'constructor' }
        : classify(name, text, circuitNames);
    const { reads, writes, kernel } = queriesIn(text, desc, paths, `${spec.label}.${name}`);
    const crossCalls = callSpansFlat(text, 'crossContractCall').map((args) => {
      // The callee's contract comes from contract-info.json's `contracts[]`, never from an identifier in this text,
      // which differs between module loaders.
      /* The callee's circuit is the string literal in the `calleeCircuitId` property of the options object the
       * compiled call hands the runtime, or the call's first string argument where it is passed positionally. */
      const circuit = topLevelStrings(args)[0] ?? /\bcalleeCircuitId\s*:\s*'([^'\\]+)'/.exec(args)?.[1] ?? '';
      const declaring = (info.contracts ?? []).find((contract) => contract.circuits.some((c) => c.name === circuit));
      if (circuit === '' || !declaring) {
        throw new Error(
          `artifact-scan: ${spec.label}.${name} makes a cross-contract call to "${circuit || '(no circuit name found)'}" and ` +
            'compiler/contract-info.json declares no contract with that circuit. The callee cannot be named from data, and ' +
            'naming it from an identifier in the emitted text is what made this read differently under two module loaders. Nothing was emitted.'
        );
      }
      return { contract: declaring.name, circuit };
    });
    methods.set(name, {
      name,
      kind: k.kind,
      witness: k.witness,
      circuit: k.circuit,
      text,
      callsMethods: [...new Set([...text.matchAll(/this\._([A-Za-z0-9_$]+_\d+)\(/g)].map((m) => '_' + m[1]))],
      readsFields: reads,
      writesFields: writes,
      assertMessages: callSpansFlat(text, '.assert')
        .map((a) => topLevelStrings(a).at(-1) ?? '')
        .filter((s) => s.length > 0),
      crossCalls,
      kernelUses: kernel
    });
  }

  const fields = info.ledger.map((f, i): LedgerField => {
    const { path } = paths[i]!;
    return { name: f.name, index: path.length === 1 ? path[0]! : path, storage: f.storage, exported: f.exported };
  });

  /**
   * Every field, assert, witness and call a circuit reaches through the methods it calls, each with the `via` path,
   * because the signer checks live in a helper several circuits call.
   */
  const walk = (start: string) => {
    const reads: FieldUse[] = [];
    const writes: FieldUse[] = [];
    const asserts: AssertUse[] = [];
    const witnesses: WitnessUse[] = [];
    const calls: CallUse[] = [];
    const kernel: KernelUse[] = [];
    const uses: Use2[] = [];
    const seen = new Set<string>();
    const step = (name: string, via: string[]) => {
      if (seen.has(name)) return;
      seen.add(name);
      const m = methods.get(name);
      if (!m) return;
      if (m.kind === 'witness' && m.witness) witnesses.push({ witness: m.witness, via });
      for (const field of m.readsFields) reads.push({ field, via });
      for (const field of m.writesFields) writes.push({ field, via });
      for (const msg of m.assertMessages) asserts.push({ message: msg, via });
      for (const c of m.crossCalls) calls.push({ ...c, via });
      for (const k of m.kernelUses) kernel.push({ ...k, through: name, via });
      for (const next of m.callsMethods) {
        const target = methods.get(next);
        // A circuit calling a circuit is an edge of its own: pure circuits touch no field, and a graph of ledger access
        // alone would say nothing depends on them.
        if (
          target &&
          target.kind === 'circuit' &&
          target.circuit &&
          target.circuit !== info.circuits.find((c) => `_${c.name}_0` === start)?.name
        ) {
          uses.push({ circuit: target.circuit, via });
        }
        step(next, [...via, next]);
      }
    };
    step(start, []);
    return { reads, writes, asserts, witnesses, calls, kernel, uses };
  };

  const dedupe = <T extends Use>(xs: T[], key: (x: T) => string): T[] => {
    const best = new Map<string, T>();
    for (const x of xs) {
      const k = key(x);
      const have = best.get(k);
      if (!have || x.via.length < have.via.length) best.set(k, x);
    }
    return [...best.values()];
  };

  const build = (name: string, body: string, pure: boolean, signature: string): CircuitModel => {
    const w = walk(body);
    return {
      name,
      pure,
      signature,
      reads: dedupe(w.reads, (x) => x.field).sort((a, b) => a.field.localeCompare(b.field)),
      writes: dedupe(w.writes, (x) => x.field).sort((a, b) => a.field.localeCompare(b.field)),
      asserts: dedupe(w.asserts, (x) => x.message),
      witnesses: dedupe(w.witnesses, (x) => x.witness).sort((a, b) => a.witness.localeCompare(b.witness)),
      calls: dedupe(w.calls, (x) => `${x.contract}.${x.circuit}`),
      kernel: dedupe(w.kernel, (x) => `${x.through}:${String(x.slot)}:${x.kind}`),
      uses: dedupe(w.uses, (x) => x.circuit).sort((a, b) => a.circuit.localeCompare(b.circuit))
    };
  };

  const circuits0: CircuitModel[] = info.circuits.map((c) => {
    const body = `_${c.name}_0`;
    const w = walk(body);
    const args = (c.arguments ?? []).map((a) => `${a.name}: ${typeText(a.type)}`).join(', ');
    return {
      name: c.name,
      pure: c.pure,
      signature: `${c.name}(${args}): ${typeText(c['result-type'])}`,
      reads: dedupe(w.reads, (x) => x.field).sort((a, b) => a.field.localeCompare(b.field)),
      writes: dedupe(w.writes, (x) => x.field).sort((a, b) => a.field.localeCompare(b.field)),
      asserts: dedupe(w.asserts, (x) => x.message),
      witnesses: dedupe(w.witnesses, (x) => x.witness).sort((a, b) => a.witness.localeCompare(b.witness)),
      calls: dedupe(w.calls, (x) => `${x.contract}.${x.circuit}`),
      kernel: dedupe(w.kernel, (x) => `${x.through}:${String(x.slot)}:${x.kind}`),
      uses: dedupe(w.uses, (x) => x.circuit).sort((a, b) => a.circuit.localeCompare(b.circuit))
    };
  });

  const ctorArgs = (() => {
    // contract-info.json has no constructor entry, so its signature is read from the `typeError` call the compiler
    // emits per argument, which carries the argument's name and Compact type; none found leaves it visibly empty.
    const text = typeof initialState === 'function' ? initialState.toString() : '';
    const args: string[] = [];
    for (const m of text.matchAll(
      /typeError\(\s*'Contract state constructor',\s*'argument \d+[^']*',\s*'[^']*',\s*'([^']*)',\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\)/g
    )) {
      args.push(`${m[2].replace(/_\d+$/, '')}: ${m[1]}`);
    }
    return args.join(', ');
  })();

  extractionFound(spec, circuits0);

  return {
    label: spec.label,
    source: spec.source,
    artifact: `${spec.managed}/contract/index.js`,
    compilerVersion: info['compiler-version'],
    languageVersion: info['language-version'],
    runtimeVersion: info['runtime-version'],
    fields,
    circuits: circuits0,
    witnessNames: info.witnesses.map((w) => w.name),
    ctor:
      typeof initialState === 'function'
        ? build('constructor', 'initialState', false, `constructor(${ctorArgs})`)
        : null,
    keys: readKeys(
      root,
      spec,
      info.circuits.filter((c) => !c.pure).map((c) => c.name)
    ),
    declaredCallees: (info.contracts ?? []).flatMap((k) =>
      k.circuits.map((c) => ({ contract: k.name, circuit: c.name }))
    )
  };
}
