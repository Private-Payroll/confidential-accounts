/**
 * A contract's verifier keys: what a write of one must be, whether a contract carries a build's keys, and the update
 * that finishes creating a company's account. Loads no WebAssembly: the caller hands in the ledger's classes.
 */
import { sha256 } from '@noble/hashes/sha2.js';

import {
  expectedKeysOf,
  type KeySlot,
  RELEASED_VERSIONS,
  type ReleasedContract,
  type ReleasedVersion
} from '../wallet/released-versions.js';

/** One reason a verifier-key write may not be built. Machine-readable, so a door prints it and a test names it. */
export interface VerifierKeyRefusal {
  code: 'unnamed-verifier-key-operation' | 'empty-verifier-key' | 'unknown-verifier-key-version';
  why: string;
}

/** One entry point whose verifier key an update writes. */
export interface VerifierKeyWrite {
  /** The entry-point name exactly as the contract carries it. */
  operation: string;
  /** The ledger's operation version, of which it has exactly two. */
  version: 'v3' | 'v4';
  /** The verifier key as the built artefact holds it, header included: the ledger hands back the file's bytes, so the
   * file is what is compared. */
  verifierKey: Uint8Array;
}

/** What is refused about a verifier key before any update is built: an unnamed entry point, empty bytes, a version the
 * ledger does not have. Whether the bytes are this build's is `verifierKeysMatch`'s question. */
export function verifierKeyRefusals(writes: readonly VerifierKeyWrite[]): VerifierKeyRefusal[] {
  const out: VerifierKeyRefusal[] = [];
  for (const [i, w] of writes.entries()) {
    if (typeof w?.operation !== 'string' || w.operation.trim() === '') {
      out.push({
        code: 'unnamed-verifier-key-operation',
        why:
          `verifier-key write [${i}] names no entry point. A key written at an entry point ` +
          'nobody named is a key nothing can read back or compare.'
      });
    }
    if (!(w?.verifierKey instanceof Uint8Array) || w.verifierKey.length === 0) {
      out.push({
        code: 'empty-verifier-key',
        why:
          `verifier-key write [${i}] ("${String(w?.operation)}") carries no key bytes. This ` +
          'must be the `.verifier` artefact EXACTLY as it sits on disk, header and all — ' +
          'measured: that is what the chain hands back, not the header-stripped form the ' +
          'runtime constructor is handed.'
      });
    }
    if (w?.version !== 'v3' && w?.version !== 'v4') {
      out.push({
        code: 'unknown-verifier-key-version',
        why:
          `verifier-key write [${i}] ("${String(w?.operation)}") names version ` +
          `"${String(w?.version)}", and the runtime has exactly two: "v3" and "v4". They are ` +
          'not labels — each one requires its own header tag on the bytes and the constructor ' +
          'throws on a mismatch.'
      });
    }
  }
  return out;
}

/** One key in one of an operation's two slots, as the key file's own bytes: `v2` holds a key of the older proving
 * system, `v3` one of the newer; the ledger checks each proof against its own version's slot, so either is live. */
export interface SlotKey {
  readonly slot: KeySlot;
  readonly key: Uint8Array;
}

/** One entry point and its verifier keys, as a contract carries it. */
export interface OnChainOperation {
  name: string;
  /** The one key the ledger's own `verifierKey` reads: `v3`'s, or `v2`'s when `v3` is empty. Never enough to judge an
   * operation by; `slots` holds both. */
  verifierKey: Uint8Array;
  /** Every filled slot, read from the operation's serialized bytes. */
  slots: readonly SlotKey[];
}

export type OperationsRead =
  | { state: 'read'; address: string; operations: OnChainOperation[] }
  | { state: 'unreadable'; address: string; why: string; entryPoint?: string };

const OPERATION_HEADER = new TextEncoder().encode('midnight:contract-operation[v6]:');
const SLOT_HEADER: Readonly<Record<KeySlot, Uint8Array>> = {
  v2: new TextEncoder().encode('midnight:verifier-key[v6]:'),
  v3: new TextEncoder().encode('midnight:verifier-key[v7]:')
};
const SLOT_ORDER: readonly KeySlot[] = ['v2', 'v3'];

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

const joined = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};

/** A compact length prefix as the ledger writes one: its value and how many bytes it took, or null. Only the one-,
 * two- and four-byte forms are read; a key never needs the long form. */
function lengthAt(b: Uint8Array, at: number): { value: number; size: number } | null {
  const first = b[at];
  if (first === undefined) return null;
  const size = [1, 2, 4][first & 0b11];
  if (size === undefined || at + size > b.length) return null;
  let value = 0;
  for (let i = size - 1; i >= 0; i -= 1) value = value * 256 + b[at + i]!;
  return { value: Math.floor(value / 4), size };
}

/** Every filled key slot of one operation, from its serialized bytes: header, then `v2` and `v3` each as a present flag
 * and the key's length and body, then the circuit description's flag. Null for bytes not laid out as an operation. */
export function slotsOfOperationBytes(bytes: Uint8Array): SlotKey[] | null {
  if (!sameBytes(bytes.slice(0, OPERATION_HEADER.length), OPERATION_HEADER)) return null;
  let at = OPERATION_HEADER.length;
  const slots: SlotKey[] = [];
  for (const slot of SLOT_ORDER) {
    const present = bytes[at];
    at += 1;
    if (present === 0) continue;
    if (present !== 1) return null;
    const length = lengthAt(bytes, at);
    if (length === null || at + length.size + length.value > bytes.length) return null;
    const end = at + length.size + length.value;
    slots.push({ slot, key: joined(SLOT_HEADER[slot], bytes.slice(at, end)) });
    at = end;
  }
  if (bytes[at] === 0) return at + 1 === bytes.length ? slots : null;
  return bytes[at] === 1 ? slots : null;
}

/** One operation's filled slots, or why they cannot be read; the slot the ledger's own reading shows must be among
 * them byte for byte, so a reading that has gone wrong is refused. */
function slotsOf(op: unknown, shown: Uint8Array, name: string): SlotKey[] | string {
  if (typeof op !== 'object' || op === null || !('serialize' in op) || typeof op.serialize !== 'function') {
    return `entry point "${name}" carries no serialized form, so its other key slot cannot be read.`;
  }
  let bytes: unknown;
  try {
    bytes = op.serialize();
  } catch (e) {
    return `serializing entry point "${name}" threw: ${e instanceof Error ? e.message : String(e)}`;
  }
  const slots = bytes instanceof Uint8Array ? slotsOfOperationBytes(bytes) : null;
  const latest = slots?.find((s) => s.slot === 'v3') ?? slots?.find((s) => s.slot === 'v2');
  if (slots === null || latest === undefined || !sameBytes(latest.key, shown)) {
    return `entry point "${name}"'s serialized bytes do not read as the key the ledger shows for it.`;
  }
  return slots;
}

/** The entry points and every key each holds off a contract's state, or why they cannot be read. Structural rather
 * than typed against the ledger's class, so this boundary states what it relies on. */
export function operationsFromContractState(state: unknown, address: string): OperationsRead {
  if (!state || typeof state !== 'object') {
    return { state: 'unreadable', address, why: 'contract state was not an object' };
  }
  const s = state as {
    operations?: () => unknown;
    operation?: (name: unknown) => unknown;
  };
  if (typeof s.operations !== 'function' || typeof s.operation !== 'function') {
    return {
      state: 'unreadable',
      address,
      why:
        'contract state does not expose `operations()` and `operation(name)`, so its verifier ' +
        'keys cannot be read. NOTHING may be concluded about them from this.'
    };
  }
  let names: unknown;
  try {
    names = s.operations();
  } catch (e) {
    return {
      state: 'unreadable',
      address,
      why: `listing this contract's entry points threw: ${e instanceof Error ? e.message : String(e)}`
    };
  }
  if (!Array.isArray(names)) {
    return { state: 'unreadable', address, why: '`operations()` did not return a list' };
  }
  const operations: OnChainOperation[] = [];
  for (const raw of names) {
    const name = raw instanceof Uint8Array ? new TextDecoder().decode(raw) : String(raw);
    let op: unknown;
    try {
      op = s.operation(raw);
    } catch (e) {
      return {
        state: 'unreadable',
        address,
        entryPoint: name,
        why: `reading entry point "${name}" threw: ${e instanceof Error ? e.message : String(e)}`
      };
    }
    const vk = typeof op === 'object' && op !== null && 'verifierKey' in op ? op.verifierKey : undefined;
    if (!(vk instanceof Uint8Array)) {
      return {
        state: 'unreadable',
        address,
        entryPoint: name,
        why:
          `entry point "${name}" carries no readable \`verifierKey\`. A partial answer here is ` +
          'worse than none: it would let a swapped key hide behind an unreadable one.'
      };
    }
    const slots = slotsOf(op, vk, name);
    if (typeof slots === 'string') return { state: 'unreadable', address, entryPoint: name, why: slots };
    operations.push({ name, verifierKey: vk, slots });
  }
  return { state: 'read', address, operations };
}

/** One key file as an operation holding it alone, in the slot its header names (`v2` older, `v3` newer); null for a
 * file whose header names neither, which the ledger would not take. */
export function operationOfKeyFile(name: string, key: Uint8Array): OnChainOperation | null {
  const version = operationVersionOfKeyFile(key);
  if (version === null) return null;
  const slot: KeySlot = version === 'v3' ? 'v2' : 'v3';
  return { name, verifierKey: key, slots: [{ slot, key }] };
}

export type VerifierKeyVerdict = 'agree' | 'disagree' | 'unknown';

export interface VerifierKeyComparison {
  verdict: VerifierKeyVerdict;
  address: string;
  why: string;
  /** Entry points whose every filled slot holds exactly the keys expected of it. */
  matched: string[];
  /** Entry points with any slot holding another key, or a slot filled or empty against what is expected. */
  mismatched: string[];
  /** Carried and not expected: an entry point this build does not know about. */
  onChainOnly: string[];
  /** Expected and not carried. */
  missingOnChain: string[];
  /** First eight bytes of each side, slot by slot, for a person. Display only: the comparison is over full bytes. */
  fingerprints: { name: string; onChain: string; expected: string }[];
}

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const asIs = (b: Uint8Array): Uint8Array => b;

/** Entry points that carry exactly the expected keys, those that do not, and a fingerprint of each that does not. */
function sortedByMatch(
  operations: readonly OnChainOperation[],
  expected: ReadonlyMap<string, readonly Uint8Array[]>,
  digest: (b: Uint8Array) => Uint8Array
): Pick<VerifierKeyComparison, 'matched' | 'mismatched' | 'onChainOnly' | 'fingerprints'> {
  const fp = (keys: readonly Uint8Array[]) =>
    keys
      .map((b) => hex(b.slice(0, 8)))
      .sort()
      .join('+') || '-';
  const out: ReturnType<typeof sortedByMatch> = { matched: [], mismatched: [], onChainOnly: [], fingerprints: [] };
  for (const op of operations) {
    const want = expected.get(op.name);
    if (!want) {
      out.onChainOnly.push(op.name);
      continue;
    }
    const got = op.slots.map((s) => digest(s.key));
    const [gotHex, wantHex] = [got.map(hex).sort(), want.map(hex).sort()];
    const same = gotHex.length === wantHex.length && gotHex.every((h, i) => h === wantHex[i]);
    (same ? out.matched : out.mismatched).push(op.name);
    if (!same) out.fingerprints.push({ name: op.name, onChain: fp(got), expected: fp(want) });
  }
  return out;
}

/** Whether every entry point holds exactly the keys `expected` names for each slot (each as `digest` makes it). A missing
 * or extra entry point makes it `disagree`; an unreadable state or an empty comparison is `unknown`, which refuses. */
export function verifierKeysMatch(
  read: OperationsRead,
  expected: ReadonlyMap<string, readonly Uint8Array[]>,
  digest: (b: Uint8Array) => Uint8Array = asIs
): VerifierKeyComparison {
  const empty = { matched: [], mismatched: [], onChainOnly: [], missingOnChain: [], fingerprints: [] };
  if (read.state !== 'read') {
    return {
      ...empty,
      verdict: 'unknown',
      address: read.address,
      why:
        `this contract's verifier keys could not be read — ${read.why}. NOTHING may be ` +
        'concluded: an unreadable state is not a clean one.'
    };
  }
  const sorted = sortedByMatch(read.operations, expected, digest);
  const { matched, mismatched, onChainOnly } = sorted;
  const seen = new Set(read.operations.map((op) => op.name));
  const missingOnChain = [...expected.keys()].filter((n) => !seen.has(n));
  const lists = { ...sorted, missingOnChain, address: read.address };

  if (mismatched.length > 0) {
    return {
      ...lists,
      verdict: 'disagree',
      why:
        `${mismatched.length} entry point(s) hold a verifier key this build did not produce, in one ` +
        `of their two key slots: ${mismatched.join(', ')}. **THIS IS WHAT A SWAPPED KEY LOOKS LIKE FROM ` +
        "OUTSIDE.** Whoever holds the maintenance authority can put a key into an entry point's empty " +
        'slot or replace one, and the contract then accepts proofs of a DIFFERENT statement under the ' +
        'same name, with the operations map unchanged. Do not submit anything against this contract.'
    };
  }
  if (onChainOnly.length > 0 || missingOnChain.length > 0) {
    return {
      ...lists,
      verdict: 'disagree',
      why:
        'every key this build knows about matches, and the ENTRY POINT SETS DIFFER: ' +
        `${onChainOnly.length} on chain that this build does not know (${onChainOnly.join(', ') || '-'}) ` +
        `and ${missingOnChain.length} in this build that the chain does not carry ` +
        `(${missingOnChain.join(', ') || '-'}). A key this build cannot name is a key nothing here ` +
        'can check, which is a disagreement rather than a silence.'
    };
  }
  if (matched.length === 0) {
    return {
      ...lists,
      verdict: 'unknown',
      why:
        'there was nothing to compare: the chain carries no entry points this build knows ' +
        'about and this build named none. NOTHING may be concluded — a pass over an empty set ' +
        'is an absence where evidence should be, not evidence of absence.'
    };
  }
  return {
    ...lists,
    verdict: 'agree',
    why:
      `all ${matched.length} deployed entry point(s) hold exactly the verifier keys this build ` +
      'produces, in BOTH key slots the ledger keeps for each, compared over full bytes against the ' +
      'key files.'
  };
}

/**
 * The matcher over full bytes: each circuit expects exactly one key, the file
 * as it sits on disk, header and all, which is what the chain hands back.
 */
export function compareVerifierKeys(
  read: OperationsRead,
  expected: ReadonlyMap<string, Uint8Array>
): VerifierKeyComparison {
  return verifierKeysMatch(read, new Map([...expected].map(([name, key]) => [name, [key]])));
}

/** Which released version a contract's keys are, or why they are none. */
export type ReleasedKeysAnswer =
  | { readonly released: true; readonly version: number; readonly why: string }
  | { readonly released: false; readonly why: string };

/** Which released version these keys are: matched, every circuit and slot, against the released list newest first, with
 * none of a version's plug-ins or all of them; a version marked withdrawn is named and refused. */
export function releasedVersionOf(
  read: OperationsRead,
  contract: ReleasedContract,
  versions: readonly ReleasedVersion[] = RELEASED_VERSIONS
): ReleasedKeysAnswer {
  if (read.state !== 'read') return { released: false, why: verifierKeysMatch(read, new Map()).why };
  const held = new Set(read.operations.map((op) => op.name));
  for (const v of versions) {
    const plugins = Object.keys(v.plugins?.[contract] ?? {});
    const some = plugins.filter((p) => held.has(p));
    const match = verifierKeysMatch(read, expectedKeysOf(v, contract, some.length > 0), sha256);
    if (match.verdict !== 'agree') {
      const onlyPluginsMissing = match.mismatched.length === 0 && match.onChainOnly.length === 0;
      if (some.length > 0 && onlyPluginsMissing && match.missingOnChain.every((n) => plugins.includes(n))) {
        return {
          released: false,
          why:
            `these are version ${v.version}'s keys, and the company holds ${some.join(', ')} and not ` +
            `${match.missingOnChain.join(', ')}: a version's plug-ins are added all together or not at all.`
        };
      }
      continue;
    }
    if (v.withdrawn)
      return {
        released: false,
        why: `these are the keys of version ${v.version}, which is withdrawn: ${v.withdrawnBecause ?? 'it does not say why'}`
      };
    return { released: true, version: v.version, why: `every key, in every slot, is version ${v.version}'s.` };
  }
  return {
    released: false,
    why:
      `these keys are not a released version of the ${contract}: no version holds exactly them, ` +
      'circuit by circuit and slot by slot.'
  };
}

/* ------------------------------------------- the later steps of a company's creation */

/** The maintenance update a later step builds, as far as a signer reads and signs it. */
export interface CreationUpdate {
  readonly dataToSign: Uint8Array;
  addSignature(idx: bigint, signature: { tag: string; value: string }): unknown;
}

/** The ledger pieces a later step is built from: a versioned key `K`, its insert `I`, the update `U`. `@midnightntwrk/ledger-v9` satisfies it. */
export interface CreationInsertPrimitives<K = object, I = object, U extends CreationUpdate = CreationUpdate> {
  VerifierKeyInsert: new (operation: string, vk: K) => I;
  ContractOperationVersionedVerifierKey: new (version: 'v3' | 'v4', rawVk: Uint8Array) => K;
  MaintenanceUpdate: new (address: string, updates: I[], counter: bigint) => U;
}

/** The account's circuits by creation step, in order: the deploy's first, then each maintenance update's. */
export type CreationSteps = readonly (readonly string[])[];

/** The ledger's operation version for a compiled verifier key file, read from its header, or null for any other file. */
export function operationVersionOfKeyFile(vk: Uint8Array): 'v3' | 'v4' | null {
  const header = (tag: string) => new TextDecoder().decode(vk.slice(0, tag.length)) === tag;
  if (header('midnight:verifier-key[v6]:')) return 'v3';
  if (header('midnight:verifier-key[v7]:')) return 'v4';
  return null;
}

/** One later step of a company's creation: one maintenance update inserting that step's keys, each under the version its
 * own file names, at the counter its place fixes. Refused before anything is built for any other key set or account. */
export function buildCreationInsert<K, I, U extends CreationUpdate>(
  P: CreationInsertPrimitives<K, I, U>,
  args: {
    address: string;
    /** The step's index in `steps`: 1 for the first maintenance update, whose counter is zero. */
    step: number;
    /** The operations the contract carries when this step lands. */
    onChain: readonly string[];
    keys: ReadonlyMap<string, Uint8Array>;
    steps: CreationSteps;
  }
): { update: U; inserted: string[] } {
  const named = args.steps[args.step];
  if (!Number.isSafeInteger(args.step) || args.step < 1 || named === undefined) {
    throw new Error(`a company's creation has no later step ${args.step}. Nothing was built.`);
  }
  const wanted = [...named];
  const given = [...args.keys.keys()].sort();
  if (given.length !== wanted.length || [...wanted].sort().some((n, i) => n !== given[i])) {
    throw new Error(
      `step ${args.step + 1} inserts exactly ${wanted.join(', ')}, and was handed keys for ${given.join(', ') || 'nothing'}. ` +
        'Nothing was built.'
    );
  }
  const already = wanted.filter((n) => args.onChain.includes(n));
  if (already.length > 0) {
    throw new Error(
      `the account at ${args.address} already carries ${already.join(', ')}, so step ${args.step + 1} has already landed, ` +
        'or somebody else changed it. Read the account again before doing anything; nothing was built.'
    );
  }
  const missingEarlier = args.steps
    .slice(0, args.step)
    .flat()
    .filter((n) => !args.onChain.includes(n));
  if (missingEarlier.length > 0) {
    throw new Error(
      `the account at ${args.address} does not carry ${missingEarlier.join(', ')}, which its earlier steps should have. ` +
        'It is not an account this product created; nothing was built.'
    );
  }
  const writes: VerifierKeyWrite[] = wanted.map((name) => {
    const vk = args.keys.get(name)!;
    const version = operationVersionOfKeyFile(vk);
    if (version === null) {
      throw new Error(
        `the key handed in for ${name} is not a compiled verifier key of a version the ledger takes. Rebuild the keys; ` +
          'nothing was built.'
      );
    }
    return { operation: name, version, verifierKey: vk };
  });
  const refused = verifierKeyRefusals(writes);
  if (refused.length > 0)
    throw new Error(`step ${args.step + 1} will not be built: ${refused.map((r) => r.why).join(' ')}`);
  const updates = writes.map(
    (w) => new P.VerifierKeyInsert(w.operation, new P.ContractOperationVersionedVerifierKey(w.version, w.verifierKey))
  );
  return { update: new P.MaintenanceUpdate(args.address, updates, BigInt(args.step - 1)), inserted: wanted };
}
