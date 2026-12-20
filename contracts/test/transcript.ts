/**
 * What a transaction publishes in its public transcript, which a check over ledger state misses: a ledger read pushes its argument there and stores nothing.
 * A green run means only that this transaction does not publish the value, in this encoding, on that channel; circuit inputs, the Zswap offer and cross-transaction patterns are not read.
 */
import type { AlignedValue, CallProofData, EncodedStateValue } from '@midnight-ntwrk/compact-runtime';

/** A contract whose impure circuits can be watched in place. */
type Watched = { impureCircuits: Record<string, unknown> };

/** Anything a test is willing to call a secret, in the forms tests hold them. */
export type Secret = Uint8Array | bigint | string;

/**
 * A readable field and where it sits: `push` is a value the circuit put on the VM stack, `popeq` one the ledger handed back and `key` an
 * index in an `idx` path; all three are public, and a hit must be read at its op to tell a secret from a field number.
 */
export type Published = {
  readonly hex: string;
  readonly op: number;
  readonly kind: 'push' | 'popeq' | 'key';
  readonly circuitId: string;
  readonly contractAddress: string;
};

/** One circuit call's public transcript, flattened. */
export type CallTranscript = {
  readonly circuitId: string;
  readonly contractAddress: string;
  readonly opCount: number;
  readonly tags: readonly string[];
  readonly published: readonly Published[];
};

const hex = (u: ArrayLike<number>): string => Buffer.from(u).toString('hex');

/**
 * A `Uint<n>` as the on-chain VM encodes it: little-endian, minimal length, zero as the empty string. A wrong encoding makes an
 * absence assertion pass for the wrong reason, so it lives in one function.
 */
export const encodeUint = (n: bigint): string => {
  if (n < 0n) throw new Error('a Uint cannot be negative');
  let v = n;
  const out: number[] = [];
  while (v > 0n) {
    out.push(Number(v & 0xffn));
    v >>= 8n;
  }
  return hex(Uint8Array.from(out));
};

/**
 * A `Bytes<N>` as the on-chain VM encodes it, with trailing zero bytes stripped (`CompactTypeBytes.toValue`): a needle at full width
 * would miss one value in 256 and report it absent.
 */
export const encodeBytes = (b: Uint8Array): string => {
  let end = b.length;
  while (end > 0 && b[end - 1] === 0) end -= 1;
  return hex(b.slice(0, end));
};

/**
 * A secret in the encoding the transcript would hold it in; a `string` is taken as already-encoded hex and is not normalised.
 */
export const asHex = (s: Secret): string =>
  typeof s === 'bigint' ? encodeUint(s) : typeof s === 'string' ? s.replace(/^0x/, '').toLowerCase() : encodeBytes(s);

/** Every `Uint8Array` field of an `AlignedValue`, or nothing if it is absent. */
const fieldsOf = (av: AlignedValue | undefined): string[] =>
  av && Array.isArray(av.value) ? av.value.map((u) => hex(u)) : [];

/**
 * Every readable field inside an `EncodedStateValue`: a `push` may nest `map` and `array` shapes, and a nested value is no less published.
 */
const fromStateValue = (sv: EncodedStateValue | undefined, into: string[]): void => {
  if (!sv || typeof sv !== 'object') return;
  switch (sv.tag) {
    case 'cell':
      into.push(...fieldsOf(sv.content));
      return;
    case 'map':
      for (const [k, v] of sv.content ?? []) {
        into.push(...fieldsOf(k));
        fromStateValue(v, into);
      }
      return;
    case 'array':
      for (const e of sv.content ?? []) fromStateValue(e, into);
      return;
    case 'boundedMerkleTree': {
      const [, leaves] = sv.content ?? [0, new Map()];
      for (const [, pair] of leaves ?? []) if (pair?.[0]) into.push(hex(pair[0]));
      return;
    }
    default:
      return;
  }
};

/** Flattens one `CallProofData` into ops and the fields a reader can lift out. */
const readCall = (cpd: CallProofData): CallTranscript => {
  const circuitId = String(cpd.circuitId);
  const contractAddress = String(cpd.contractAddress);
  const published: Published[] = [];
  const tags: string[] = [];
  const ops = cpd.publicTranscript ?? [];

  ops.forEach((op, i) => {
    if (typeof op === 'string') {
      tags.push(op);
      return;
    }
    const tag = Object.keys(op)[0]!;
    tags.push(tag);
    const add = (hexes: string[], kind: Published['kind']) => {
      for (const h of hexes) published.push({ hex: h, op: i, kind, circuitId, contractAddress });
    };
    if ('push' in op) {
      const bag: string[] = [];
      fromStateValue(op.push?.value, bag);
      add(bag, 'push');
    } else if ('popeq' in op) add(fieldsOf(op.popeq?.result), 'popeq');
    else if ('idx' in op) {
      const bag: string[] = [];
      for (const k of op.idx?.path ?? []) if (k?.tag === 'value') bag.push(...fieldsOf(k.value));
      add(bag, 'key');
    }
  });
  return { circuitId, contractAddress, opCount: ops.length, tags, published };
};

/**
 * Reads `context.callProofDataTrace`, the public channel beside the ledger state (`sim.ledger`) that `signer-governance.test.ts` reads;
 * a privacy claim needs both.
 */
export class Transcript {
  private constructor(readonly calls: readonly CallTranscript[]) {}

  /**
   * From a context a circuit returned. The trace is depth-first, so a cross-contract payout hands back the callee's `recordPaymentFromVault`
   * first; both are kept because a transaction publishes the whole tree.
   */
  static of(context: { readonly callProofDataTrace?: unknown }): Transcript {
    const trace = context?.callProofDataTrace;
    if (!Array.isArray(trace)) {
      throw new Error(
        'no callProofDataTrace on this context — the runtime did not hand back a transcript, ' +
          'and asserting over an absent one is the failure this instrument exists to avoid'
      );
    }
    return new Transcript(trace.map(readCall));
  }

  /**
   * Watches a contract in place for callers that throw the context away (`AccountSimulator.run` keeps only the state that carries
   * between calls), by wrapping the contract's own `impureCircuits` table; `stop()` puts the originals back.
   */
  static watch(contract: Watched): Tape {
    return tapeOn(contract);
  }

  /** Every readable field, in transcript order, across the whole call tree. */
  get published(): readonly Published[] {
    return this.calls.flatMap((c) => c.published);
  }

  /** Total ops. Zero means there is nothing to assert over — see `assertNotVacuous`. */
  get opCount(): number {
    return this.calls.reduce((n, c) => n + c.opCount, 0);
  }

  /** Where a value appears, if it does. Whole-field equality, never substring. */
  occurrences(secret: Secret): readonly Published[] {
    const needle = asHex(secret);
    if (needle === '') {
      throw new Error(
        'the empty encoding is how the VM writes zero and is in every transcript; ' +
          'asking whether it "appears" is not a question about privacy'
      );
    }
    return this.published.filter((p) => p.hex === needle);
  }

  /**
   * Every named value must be absent from the public transcript; the message names the value and points at its op, because
   * `expected 1 to be 0` teaches nobody anything.
   */
  assertAbsent(secrets: Record<string, Secret>): void {
    const bad: string[] = [];
    for (const [name, value] of Object.entries(secrets)) {
      const hits = this.occurrences(value);
      if (hits.length === 0) continue;
      bad.push(
        `  ${name} (${asHex(value)}) appears ${hits.length}× in the PUBLIC TRANSCRIPT:\n` +
          hits.map((h) => `    ${h.circuitId} op ${h.op} as a ${h.kind}`).join('\n')
      );
    }
    if (bad.length > 0) {
      throw new Error(
        'THE PUBLIC TRANSCRIPT PUBLISHES A VALUE THIS TEST CALLS PRIVATE.\n' +
          bad.join('\n') +
          `\n  (transcript: ${this.calls.map((c) => `${c.circuitId}=${c.opCount} ops`).join(', ')})\n` +
          '  A value in a ledger READ argument reaches the transcript verbatim and writes no\n' +
          '  ledger field, so signer-governance.test.ts:500 cannot see this.'
      );
    }
  }

  /**
   * The positive control: an absence check over a transcript this instrument failed to read is green for the worst reason, so a test
   * must also assert that something is published.
   */
  assertPublishes(values: Record<string, Secret>): void {
    for (const [name, value] of Object.entries(values)) {
      if (this.occurrences(value).length === 0) {
        throw new Error(
          `${name} (${asHex(value)}) was expected in the public transcript and is not there. ` +
            'Either the contract changed or this instrument has stopped reading — and an ' +
            'absence check run through a blind instrument is green for no reason.'
        );
      }
    }
  }

  /** Refuses a transcript with nothing in it. */
  assertNotVacuous(): void {
    if (this.calls.length === 0) throw new Error('no circuit calls were recorded');
    if (this.opCount === 0) throw new Error('the transcript is empty; there is nothing to assert over');
  }

  /** For a report, a build log, or a person reading a failure. */
  describe(): string {
    return this.calls
      .map((c) => `${c.circuitId} @${c.contractAddress.slice(0, 8)} — ${c.opCount} ops: ` + `${c.tags.join(' ')}`)
      .join('\n');
  }
}

/** A running recording of every impure circuit call made on one contract. */
export class Tape {
  private readonly originals = new Map<string, unknown>();
  /** One entry per WATCHED call; each entry is that call's whole depth-first trace. */
  private readonly calls: unknown[][] = [];

  constructor(private readonly contract: Watched) {
    for (const [name, fn] of Object.entries(contract.impureCircuits)) {
      if (typeof fn !== 'function') continue;
      this.originals.set(name, fn);
      contract.impureCircuits[name] = async (...args: unknown[]) => {
        const out = await fn(...args);
        // Every call of the watched trace is kept: `callProofDataTrace` is depth-first with the root last, so its last entry alone would drop
        // every callee. `transcript.test.ts` requires two calls back from one watched cross-contract call.
        const t = out?.context?.callProofDataTrace;
        if (Array.isArray(t) && t.length > 0) this.calls.push([...t]);
        return out;
      };
    }
  }

  /** Puts the contract back the way it was found. */
  stop(): void {
    for (const [name, fn] of this.originals) this.contract.impureCircuits[name] = fn;
  }

  /** Forgets everything recorded so far — for skipping fixture setup. */
  clear(): this {
    this.calls.length = 0;
    return this;
  }

  /** Everything recorded since the last `clear()`, across every watched call. */
  get all(): Transcript {
    return Transcript.of({ callProofDataTrace: this.calls.flat() });
  }

  /**
   * The most recent watched call with everything it called: one whole depth-first trace, not its last entry.
   */
  get last(): Transcript {
    if (this.calls.length === 0) throw new Error('no circuit call has been recorded');
    return Transcript.of({ callProofDataTrace: [...this.calls[this.calls.length - 1]!] });
  }
}

/** A tape on `contract`, declared after both classes so each is read only once it is defined. */
function tapeOn(contract: Watched): Tape {
  return new Tape(contract);
}
