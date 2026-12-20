/**
 * A vault's pool rebuilt from its history: every note the history names is proposed by its commitment, and the chain's
 * note set decides which are held, so a wrong derivation shows as an unexplained commitment, never as a false note.
 */
import {
  CompactTypeField,
  CompactTypeVector,
  convertBytesToUint,
  degradeToTransient,
  transientHash,
  upgradeFromTransient
} from '@midnight-ntwrk/compact-runtime';

import { fromHex, type Hex, toHex } from '../core/crypto.js';
import {
  nonceCircuitsFrom,
  secretsOfTheVault,
  type VaultNonceCircuits,
  type VaultNonceSecrets
} from './vault-coin-nonces.js';
import type { VaultCoin } from './vault-coins.js';
import type { AttemptedStep } from './vault-journal.js';
import {
  batchPaidCoinOf,
  changeAfterSpending,
  changeNoteOf,
  keptByAStep,
  type MadeUnder,
  mergedNoteOf,
  paidCoinOf,
  splitPiecesOf,
  whyNoStepCouldBe
} from './vault-made-coins.js';

/* The ledger kernel's own nonce evolution, which the vault uses for no coin it makes: kept so a check can show that a
 * coin was not made this way. */
const DOMAIN = (text: string) =>
  convertBytesToUint(
    52435875175126190479447740508185965837690552500527637822603658699938581184512n,
    text.length,
    new TextEncoder().encode(text),
    'Field',
    '<standard library>'
  );

const CHANGE_DOMAIN = () => DOMAIN('midnight:kernel:nonce_evolve/2');
const SENT_DOMAIN = () => DOMAIN('midnight:kernel:nonce_evolve');

const FIELD_PAIR = new CompactTypeVector(2, CompactTypeField);

/** The kernel's change evolution of a nonce; not how the vault makes any coin. */
export const changeNonceOf = (spentNonce: Uint8Array): Uint8Array =>
  upgradeFromTransient(transientHash(FIELD_PAIR, [CHANGE_DOMAIN(), degradeToTransient(spentNonce)]));

/** The kernel's sent-coin evolution of a nonce; not how the vault makes any coin. */
export const sentNonceOf = (spentNonce: Uint8Array): Uint8Array =>
  upgradeFromTransient(transientHash(FIELD_PAIR, [SENT_DOMAIN(), degradeToTransient(spentNonce)]));

/** A coin as the vault contract's pure circuits take it. */
interface RawCoin {
  nonce: Uint8Array;
  color: Uint8Array;
  value: bigint;
}

/** The vault contract's own two pure circuits, handed in so this module computes no commitment of its own. */
export interface VaultNoteCircuits {
  heldCommitmentOf(coin: RawCoin, blinding: Uint8Array): Uint8Array;
  noteBlindingOf(vault: Uint8Array, coin: RawCoin): Uint8Array;
}

/** What the chain holds for one note of one vault: the contract's held commitment over its blinding. */
export const commitmentForNote = (circuits: VaultNoteCircuits, vault: Hex, coin: VaultCoin): Hex => {
  const raw: RawCoin = {
    nonce: fromHex(coin.nonce),
    color: fromHex(coin.token),
    value: coin.value
  };
  const vaultBytes = fromHex(vault);
  return toHex(circuits.heldCommitmentOf(raw, circuits.noteBlindingOf(vaultBytes, raw)));
};

/** One thing that happened to this vault, as the owner's records remember it; every spending event names its note. */
export type VaultEvent =
  /** Money arriving: the depositor's own record of the coin sent. */
  | { kind: 'deposit'; coin: VaultCoin }
  /** One payee of an approved run: `spent`, the note paid from first; `further`, the notes it also drew on, in order. */
  | { kind: 'payout'; spent: Hex; amount: bigint; further?: readonly Hex[] }
  /** Up to four payees paid as one step: the notes it drew on in place order, and what each of its four places paid. */
  | { kind: 'batch'; spent: readonly Hex[]; amounts: readonly bigint[] }
  /** Two to four notes into one, kept: their nonces, in place order. */
  | { kind: 'merge'; spent: readonly Hex[] }
  /** One note into two, both kept: `amount` is the piece asked for. */
  | { kind: 'split'; spent: Hex; amount: bigint }
  /* A journal line for a call that was made and may not have landed: what it would have kept is proposed to the chain,
   * and nothing is retired or remembered, since a journal also holds calls the chain refused. */
  | ({ kind: 'payout-attempt' } & AttemptedStep);

/** A note, with wherever the chain filed it if that is known. */
export interface PoolNote extends VaultCoin {
  /** Where the chain filed its commitment, which the tree assigns and nothing derives; absent when not read. */
  index?: bigint;
  /** What the chain holds for it. */
  commitment: Hex;
}

/** What the chain says this vault holds, set against what the pool believed: four answers with four consequences. */
export interface PoolRecovery {
  /** Every note the chain holds that the history names: the pool, rebuilt, to replace the local one. */
  held: PoolNote[];
  /** The notes in `held` the pool did not know: a call landed and the pool write never happened. */
  recovered: PoolNote[];
  /** Notes the pool holds that the chain does not: spent, or never landed, so a payment would be refused on them. */
  stale: PoolNote[];
  /* Commitments the chain holds that nothing in the history explains: the vault's money, never guessed at, named only by
   * whoever made the note. */
  unexplained: Hex[];
  /** Every coin this history paid out, in the order of the events, for serving a lost payslip again. */
  paid: VaultCoin[];
  /** Payments whose payee coin no change on the chain ties to one secret: every candidate, one per secret. */
  paidUnsettled?: { event: number; candidates: VaultCoin[] }[];
  /** Events whose new coins were not worked out, because no nonce secret was given. */
  unnamedWithoutTheSecret?: number[];
}

export interface PoolRecoveryInput {
  /** The vault's own address, hex. */
  vault: Hex;
  /** The vault's `notes` set as the chain holds it, hex commitments. */
  chain: readonly Hex[];
  /** The pool as it was last written: it may be stale, empty or wrong. */
  pool: readonly VaultCoin[];
  /** Everything that happened to the vault; events touching one note in order, events on different notes in any order. */
  history: readonly VaultEvent[];
  /** The contract's `heldCommitmentOf` and `noteBlindingOf`, and the nonce circuits that name a made coin. */
  circuits: VaultNoteCircuits & Partial<VaultNonceCircuits>;
  /* The vault's nonce secrets and its current commitment, refused when none is the vault's; without them only whole coins
   * the history carries are proposed and every event that made a coin is listed as unnamed. */
  nonceSecrets?: VaultNonceSecrets;
  /** Where the chain filed each note, by commitment, if the caller has read it; what is missing is reported missing. */
  indexOf?: (commitment: Hex) => bigint | undefined;
}

/** The circuits and the vault's secrets a made coin is named with. */
interface Naming {
  readonly circuits: VaultNonceCircuits;
  readonly secrets: readonly Hex[];
}

/** One payment's payee coin and change, one of each per secret, in the secrets' order. */
interface PayeeCandidates {
  readonly event: number;
  readonly payee: VaultCoin[];
  readonly change: (VaultCoin | undefined)[];
}

const holding = (notes: readonly VaultCoin[]): bigint => notes.reduce((t, n) => t + n.value, 0n);
const PLACES = [0, 1, 2, 3] as const;

/** A history read event by event: every note it says ever existed, the notes it believes live, and what each payment paid. */
class HistoryReplay {
  /* Every note ever named, by commitment: proposing all of them lets the chain answer the one question it can, whether a
   * call landed. */
  readonly everKnown = new Map<Hex, VaultCoin>();
  readonly live = new Map<Hex, VaultCoin>();
  readonly spentByAnEvent = new Set<Hex>();
  readonly payouts: PayeeCandidates[] = [];
  readonly unnamedWithoutTheSecret: number[] = [];
  readonly #vault: Hex;
  readonly #commitmentOf: (coin: VaultCoin) => Hex;
  readonly #naming: Naming | undefined;

  constructor(vault: Hex, commitmentOf: (coin: VaultCoin) => Hex, naming: Naming | undefined) {
    this.#vault = vault;
    this.#commitmentOf = commitmentOf;
    this.#naming = naming;
  }

  read(e: VaultEvent, i: number): void {
    switch (e.kind) {
      case 'deposit':
        return this.#deposited(e.coin, i);
      case 'payout':
        return (e.further?.length ?? 0) > 0 ? this.#paidFromSeveral(e, i) : this.#paidOut(e, i);
      case 'batch':
        return this.#batchPaid(e, i);
      case 'merge':
        return this.#merged(e, i);
      case 'payout-attempt':
        return this.#attempted(e, i);
      case 'split':
        return this.#split(e, i);
    }
  }

  #under(naming: Naming, secret: Hex): MadeUnder {
    return { circuits: naming.circuits, vault: this.#vault, secret };
  }

  #remember(coin: VaultCoin): void {
    this.everKnown.set(this.#commitmentOf(coin), coin);
    this.live.set(coin.nonce, coin);
  }

  /* Proposed and not remembered: an attempt's coin is offered to the chain only, since writing it into `live` would make
   * the last attempt's remainder what its nonce is worth, though the chain may have refused that call. */
  #propose(coin: VaultCoin): void {
    this.everKnown.set(this.#commitmentOf(coin), coin);
  }

  #spend(nonce: Hex, amount: bigint, at: number, what: string): VaultCoin {
    const note = this.live.get(nonce);
    if (!note) {
      throw new Error(
        `event ${at} ${what} note ${nonce}, which this vault's history has never held ` +
          '(or has already spent). No note derived past this point is real, so nothing is ' +
          'derived: correct the history, or reconcile against the chain from the last ' +
          'event you are sure of.'
      );
    }
    if (amount <= 0n) {
      throw new Error(`event ${at} moves ${amount}, which is not a ${what}`);
    }
    if (amount > note.value) {
      throw new Error(
        `event ${at} ${what} ${amount} out of note ${nonce}, which holds ${note.value}. ` +
          'The history is wrong, and no note derived past this point is real.'
      );
    }
    this.live.delete(nonce);
    this.spentByAnEvent.add(nonce);
    return note;
  }

  /** Every note a step spent, in place order, looked up before any is retired, so a bad step stops the replay whole. */
  #spendAll(nonces: readonly Hex[], at: number, what: string): VaultCoin[] {
    if (nonces.length === 0) throw new Error(`event ${at} ${what} from no note at all, which no step does`);
    if (new Set(nonces).size !== nonces.length) {
      throw new Error(`event ${at} ${what} from one note twice, which the vault refuses, so it cannot have happened.`);
    }
    const notes = nonces.map((nonce) => {
      const note = this.live.get(nonce);
      if (!note) {
        throw new Error(
          `event ${at} ${what} from note ${nonce}, which this vault's history has never held ` +
            '(or has already spent). No note derived past this point is real, so nothing is derived.'
        );
      }
      return note;
    });
    for (const nonce of nonces) {
      this.live.delete(nonce);
      this.spentByAnEvent.add(nonce);
    }
    return notes;
  }

  #deposited(coin: VaultCoin, i: number): void {
    if (coin.value <= 0n) throw new Error(`event ${i} deposits ${coin.value}, which is not a deposit`);
    if (this.live.has(coin.nonce)) {
      throw new Error(
        `event ${i} deposits note ${coin.nonce}, which this vault already holds. ` +
          'Two notes cannot share a nonce, so one of these two records is wrong.'
      );
    }
    this.#remember(coin);
  }

  #paidFromSeveral(e: Extract<VaultEvent, { kind: 'payout' }>, i: number): void {
    const notes = this.#spendAll([e.spent, ...(e.further ?? [])], i, 'pays');
    const first = notes[0]!;
    if (e.amount <= 0n) throw new Error(`event ${i} moves ${e.amount}, which is not a payment`);
    if (e.amount > holding(notes)) {
      throw new Error(
        `event ${i} pays ${e.amount} from notes holding ${holding(notes)}. The history is wrong, and no note derived past this point is real.`
      );
    }
    const naming = this.#naming;
    if (!naming) {
      this.unnamedWithoutTheSecret.push(i);
      return;
    }
    const change = naming.secrets.map((s) =>
      changeAfterSpending(first, holding(notes), e.amount, this.#under(naming, s))
    );
    for (const kept of change) if (kept) this.#remember(kept);
    this.payouts.push({
      event: i,
      payee: naming.secrets.map((s) => paidCoinOf(first, e.amount, this.#under(naming, s))),
      change
    });
  }

  #batchPaid(e: Extract<VaultEvent, { kind: 'batch' }>, i: number): void {
    const notes = this.#spendAll(e.spent, i, 'pays a batch');
    const first = notes[0]!;
    if (e.amounts.length !== 4 || e.amounts.some((a) => a < 0n)) {
      throw new Error(
        `event ${i} is a batch with ${e.amounts.length} places; a batch has four, each an amount of zero or more`
      );
    }
    const total = e.amounts.reduce((t, a) => t + a, 0n);
    if (total === 0n) throw new Error(`event ${i} is a batch that pays nobody, which the vault refuses`);
    if (total > holding(notes)) {
      throw new Error(
        `event ${i} pays a batch of ${total} from notes holding ${holding(notes)}. The history is wrong, and no note derived past this point is real.`
      );
    }
    const naming = this.#naming;
    if (!naming) {
      this.unnamedWithoutTheSecret.push(i);
      return;
    }
    const change = naming.secrets.map((s) => changeAfterSpending(first, holding(notes), total, this.#under(naming, s)));
    for (const kept of change) if (kept) this.#remember(kept);
    for (const place of PLACES) {
      const amount = e.amounts[place] ?? 0n;
      if (amount === 0n) continue;
      this.payouts.push({
        event: i,
        payee: naming.secrets.map((s) => batchPaidCoinOf(first, place, amount, this.#under(naming, s))),
        change
      });
    }
  }

  #merged(e: Extract<VaultEvent, { kind: 'merge' }>, i: number): void {
    if (e.spent.length < 2)
      throw new Error(`event ${i} merges ${e.spent.length} note(s), and a merge takes at least two`);
    const notes = this.#spendAll(e.spent, i, 'merges');
    const naming = this.#naming;
    if (!naming) {
      this.unnamedWithoutTheSecret.push(i);
      return;
    }
    for (const s of naming.secrets) this.#remember(mergedNoteOf(notes, this.#under(naming, s)));
  }

  /** One candidate per secret, and the chain holds the one the vault made; no change when the note was spent exactly. */
  #paidOut(e: Extract<VaultEvent, { kind: 'payout' }>, i: number): void {
    const note = this.#spend(e.spent, e.amount, i, 'pays');
    const naming = this.#naming;
    if (!naming) {
      this.unnamedWithoutTheSecret.push(i);
      return;
    }
    const change = naming.secrets.map((s) => changeNoteOf(note, e.amount, this.#under(naming, s)));
    for (const kept of change) if (kept) this.#remember(kept);
    this.payouts.push({
      event: i,
      payee: naming.secrets.map((s) => paidCoinOf(note, e.amount, this.#under(naming, s))),
      change
    });
  }

  /* Derived from its own line and proposed: a line no call could be is refused, and a line whose note the pool never held
   * only proposes a commitment the chain does not hold. */
  #attempted(e: Extract<VaultEvent, { kind: 'payout-attempt' }>, i: number): void {
    const why = whyNoStepCouldBe(e);
    if (why !== null) throw new Error(`event ${i} ${why} Nothing is derived past this point.`);
    if (e.merge !== true && e.amount === holding([e.spent, ...(e.further ?? [])])) return;
    const naming = this.#naming;
    if (!naming) {
      this.unnamedWithoutTheSecret.push(i);
      return;
    }
    for (const s of naming.secrets) {
      const kept = keptByAStep(e, this.#under(naming, s));
      if (kept) this.#propose(kept);
    }
  }

  /** A split keeps both halves, so both are proposed; the contract refuses a split that leaves nothing. */
  #split(e: Extract<VaultEvent, { kind: 'split' }>, i: number): void {
    const note = this.#spend(e.spent, e.amount, i, 'splits');
    if (e.amount >= note.value) {
      throw new Error(
        `event ${i} splits ${e.amount} out of a note holding ${note.value}. A split has to ` +
          'leave something behind, so the contract refuses this and it cannot have happened.'
      );
    }
    const naming = this.#naming;
    if (!naming) {
      this.unnamedWithoutTheSecret.push(i);
      return;
    }
    for (const s of naming.secrets) {
      const [piece, rest] = splitPiecesOf(note, e.amount, this.#under(naming, s));
      this.#remember(piece);
      this.#remember(rest);
    }
  }
}

/** Every note proposed set against the chain's set and the pool as written: held, recovered, stale and unexplained. */
const poolAgainstTheChain = (
  input: PoolRecoveryInput,
  everKnown: ReadonlyMap<Hex, VaultCoin>,
  onChain: ReadonlySet<Hex>,
  commitmentOf: (coin: VaultCoin) => Hex
): Pick<PoolRecovery, 'held' | 'recovered' | 'stale' | 'unexplained'> => {
  const knownToPool = new Map<Hex, VaultCoin>(input.pool.map((n) => [commitmentOf(n), n]));
  const noteFor = (commitment: Hex, coin: VaultCoin): PoolNote => ({
    ...coin,
    commitment,
    index: input.indexOf?.(commitment)
  });

  const held: PoolNote[] = [];
  const recovered: PoolNote[] = [];
  for (const [commitment, coin] of everKnown) {
    if (!onChain.has(commitment)) continue;
    const note = noteFor(commitment, coin);
    held.push(note);
    if (!knownToPool.has(commitment)) recovered.push(note);
  }

  const stale: PoolNote[] = [];
  for (const [commitment, coin] of knownToPool) {
    if (!onChain.has(commitment)) stale.push(noteFor(commitment, coin));
  }

  const explained = new Set<Hex>(held.map((n) => n.commitment));
  const unexplained = input.chain.filter((c) => !explained.has(c));
  return { held, recovered, stale, unexplained };
};

/* Which secret made each payee coin: with one secret, that one; with several, the one whose change the chain holds or a
 * later event spent; with none of those, every candidate is reported and none chosen. */
const payeeCoinsSettled = (
  replay: HistoryReplay,
  onChain: ReadonlySet<Hex>,
  commitmentOf: (coin: VaultCoin) => Hex
): Required<Pick<PoolRecovery, 'paid' | 'paidUnsettled'>> => {
  const paid: VaultCoin[] = [];
  const paidUnsettled: { event: number; candidates: VaultCoin[] }[] = [];
  for (const p of replay.payouts) {
    const settledBy =
      p.payee.length === 1
        ? [0]
        : p.change.flatMap((c, j) =>
            c !== undefined && (onChain.has(commitmentOf(c)) || replay.spentByAnEvent.has(c.nonce)) ? [j] : []
          );
    if (settledBy.length === 1) paid.push(p.payee[settledBy[0]!]!);
    else paidUnsettled.push({ event: p.event, candidates: p.payee });
  }
  return { paid, paidUnsettled };
};

/**
 * Rebuilds a vault's pool from its history and the chain's own note set: every note in `held` is one the chain holds.
 * @throws where the history cannot be true (a note spent that never existed, an amount above its note), or when none
 *   of the secrets given is the vault's
 */
export const replayVault = (input: PoolRecoveryInput): PoolRecovery => {
  const { vault, circuits } = input;
  const commitmentOf = (coin: VaultCoin): Hex => commitmentForNote(circuits, vault, coin);
  /* The secrets are checked before any event is read, so a record none of whose secrets is the vault's is refused by name. */
  const naming =
    input.nonceSecrets === undefined
      ? undefined
      : (() => {
          const nc = nonceCircuitsFrom(circuits);
          return { circuits: nc, secrets: secretsOfTheVault(nc, vault, input.nonceSecrets) };
        })();
  const replay = new HistoryReplay(vault, commitmentOf, naming);
  input.history.forEach((e, i) => replay.read(e, i));
  const onChain = new Set<Hex>(input.chain);
  const { held, recovered, stale, unexplained } = poolAgainstTheChain(input, replay.everKnown, onChain, commitmentOf);
  const { paid, paidUnsettled } = payeeCoinsSettled(replay, onChain, commitmentOf);
  return {
    held,
    recovered,
    stale,
    unexplained,
    paid,
    paidUnsettled,
    unnamedWithoutTheSecret: replay.unnamedWithoutTheSecret
  };
};

/** The one-line answer for an operator, naming how the pool and the chain differ rather than whether they do. */
export const describeRecovery = (r: PoolRecovery): string =>
  `${r.held.length} note(s) held, ${r.recovered.length} recovered that the pool did not know ` +
  `about, ${r.stale.length} the pool held that the chain does not, ` +
  `${r.unexplained.length} commitment(s) nothing in the history explains` +
  ((r.unnamedWithoutTheSecret?.length ?? 0) > 0
    ? `, and ${r.unnamedWithoutTheSecret!.length} event(s) whose new coins were not named because the vault's nonce secret was not given`
    : '');
