/** A vault's pool rebuilt from its filed versions, its payment journal and the company's records, with the chain choosing. */
import type { Hex } from '../core/crypto.js';
import {
  nonceCircuitsFrom,
  NonceSecretNeeded,
  secretsOfTheVault,
  spentNullifierOf,
  splitPieceAmountOf
} from './vault-coin-nonces.js';
import type { VaultCoin } from './vault-coins.js';
import { type AttemptedStep, attemptKey } from './vault-journal.js';
import { changeNoteOf, splitPiecesOf } from './vault-made-coins.js';
import { commitmentForNote, type PoolRecovery, type PoolRecoveryInput, replayVault } from './vault-recovery.js';

/** What the payment journal says was attempted before each call: each payment step. */
export interface AttemptedVaultCalls {
  readonly payments: readonly AttemptedStep[];
}

/** Which record described a note. */
export type RecordOfANote =
  | { readonly kind: 'pool version'; readonly version: number }
  | { readonly kind: 'payment journal' }
  | { readonly kind: 'company records' };

/** A record's name in words. */
export const nameTheRecord = (r: RecordOfANote): string =>
  r.kind === 'pool version'
    ? `version ${r.version} of the pool`
    : r.kind === 'company records'
      ? 'the company\x27s own records'
      : `the ${r.kind}`;

/** A note several records described differently, settled by the chain: what it holds, and what was set aside. */
export interface SettledByTheChain {
  readonly nonce: Hex;
  readonly chainHolds?: { readonly token: Hex; readonly value: bigint; readonly records: readonly RecordOfANote[] };
  readonly setAside: readonly {
    readonly token: Hex;
    readonly value: bigint;
    readonly records: readonly RecordOfANote[];
  }[];
  /** What an earlier filing said the chain held, when the chain now holds none of the descriptions. */
  readonly heldWhenFiled?: { readonly version: number; readonly token: Hex; readonly value: bigint };
}

/** One nonce the chain holds under more than one description: nothing is derived, since the pool keeps one note a nonce. */
export class NoteDescribedTwice extends Error {
  constructor(
    readonly nonce: Hex,
    readonly descriptions: readonly {
      readonly record: RecordOfANote;
      readonly token: Hex;
      readonly value: bigint;
      readonly onChain: boolean;
    }[]
  ) {
    const said = descriptions
      .map(
        (d) =>
          `${nameTheRecord(d.record)} says it is ${d.value} of ${d.token.slice(0, 16)}…` +
          `${d.onChain ? ' (the chain holds this one)' : ''}`
      )
      .join('; ');
    super(
      `note ${nonce} is described more than one way, and the chain holds more than one of those ` +
        `coins: ${said}. Nothing is derived and nothing is written, and no file is moved or changed. ` +
        'This pool keeps one note per nonce, so it cannot record two coins under one nonce, and ' +
        'choosing either would leave the other on chain with nothing naming it. First read the chain ' +
        'again by running this rebuild again: one nonce naming two coins the vault holds is far more ' +
        'likely a wrong read than the truth. If a fresh read still holds both, the money is on chain ' +
        "and it is the vault's, and this machine cannot rebuild this pool or spend either coin until " +
        'a pool can hold two notes under one nonce, which nothing here does yet.'
    );
    this.name = 'NoteDescribedTwice';
  }
}

/** A pool rebuilt, with how each note several records described was settled. */
export interface ReconciledPool extends PoolRecovery {
  readonly settled: readonly SettledByTheChain[];
}

/** The input a reconcile reads: the chain's notes, the pool's versions, the payment journal and the coins named elsewhere. */
export interface ReconcileInput {
  vault: Hex;
  chain: readonly Hex[];
  versions: readonly {
    version: number;
    notes: readonly VaultCoin[];
    settled?: readonly SettledByTheChain[];
  }[];
  attempted?: AttemptedVaultCalls;
  /** Coins named outside the pool: the chain's deposit records, the walk from them, and coins kept on the device. */
  named?: readonly VaultCoin[];
  circuits: PoolRecoveryInput['circuits'];
  indexOf?: (commitment: Hex) => bigint | undefined;
  nonceSecrets?: PoolRecoveryInput['nonceSecrets'];
  /** The vault's split journal, nullifier to masked amount, which names a split's pieces with the secret. */
  splitJournal?: ReadonlyMap<Hex, Hex>;
}

type Described = Map<Hex, { coin: VaultCoin; records: RecordOfANote[] }[]>;

/** What an earlier filing settled for this nonce, when it is one of the descriptions given. */
const earlierSettlement = (
  versions: readonly { version: number; settled?: readonly SettledByTheChain[] }[],
  nonce: Hex,
  described: readonly VaultCoin[]
): { version: number; token: Hex; value: bigint } | undefined => {
  for (const v of [...versions].sort((a, b) => b.version - a.version)) {
    for (const s of v.settled ?? []) {
      if (s.nonce !== nonce) continue;
      const said = s.chainHolds
        ? { version: v.version, token: s.chainHolds.token, value: s.chainHolds.value }
        : s.heldWhenFiled;
      if (said && described.some((c) => c.token === said.token && c.value === said.value)) return said;
    }
  }
  return undefined;
};

/** Every note each record names, filed by nonce with every way it was described. */
const notesDescribed = (input: ReconcileInput, attempted: AttemptedVaultCalls) => {
  const everFiled = new Map<Hex, VaultCoin>();
  const described: Described = new Map();
  const file = (note: VaultCoin, record: RecordOfANote) => {
    if (!everFiled.has(note.nonce)) everFiled.set(note.nonce, note);
    const ways = described.get(note.nonce) ?? [];
    const same = ways.find((w) => w.coin.token === note.token && w.coin.value === note.value);
    if (same) same.records.push(record);
    else ways.push({ coin: note, records: [record] });
    described.set(note.nonce, ways);
  };
  for (const v of input.versions) {
    for (const note of v.notes) file(note, { kind: 'pool version', version: v.version });
  }
  for (const coin of input.named ?? []) file(coin, { kind: 'company records' });
  for (const a of attempted.payments) {
    for (const n of [a.spent, ...(a.further ?? [])]) file(n, { kind: 'payment journal' });
  }
  return { everFiled, described };
};

/**
 * Each nonce described more than one way, settled by which description the chain holds; the filed coin becomes it.
 * @throws NoteDescribedTwice when the chain holds more than one of them
 */
const settledByTheChain = (
  input: ReconcileInput,
  everFiled: Map<Hex, VaultCoin>,
  described: Described,
  onChain: ReadonlySet<Hex>
): SettledByTheChain[] => {
  const settled: SettledByTheChain[] = [];
  for (const [nonce, ways] of described) {
    if (ways.length < 2) continue;
    const held = ways.filter((w) => onChain.has(commitmentForNote(input.circuits, input.vault, w.coin)));
    if (held.length > 1) {
      throw new NoteDescribedTwice(
        nonce,
        ways.flatMap((w) =>
          w.records.map((record) => ({
            record,
            token: w.coin.token,
            value: w.coin.value,
            onChain: held.includes(w)
          }))
        )
      );
    }
    const kept = held[0];
    if (kept) everFiled.set(nonce, kept.coin);
    else everFiled.delete(nonce);
    const earlier = kept
      ? undefined
      : earlierSettlement(
          input.versions,
          nonce,
          ways.map((w) => w.coin)
        );
    settled.push({
      nonce,
      ...(kept ? { chainHolds: { token: kept.coin.token, value: kept.coin.value, records: kept.records } } : {}),
      setAside: ways
        .filter((w) => w !== kept)
        .map((w) => ({ token: w.coin.token, value: w.coin.value, records: w.records })),
      ...(earlier ? { heldWhenFiled: earlier } : {})
    });
  }
  return settled;
};

/** A split's two pieces, named from the split journal with the secret, filed for every note it may have split. */
const fileTheSplitPieces = (
  input: ReconcileInput,
  everFiled: Map<Hex, VaultCoin>,
  attempted: AttemptedVaultCalls,
  onChain: ReadonlySet<Hex>
): void => {
  const journal = input.splitJournal;
  if (journal !== undefined && journal.size > 0 && input.nonceSecrets === undefined) {
    throw new NonceSecretNeeded(
      `the vault's split journal holds ${journal.size} split(s), and their pieces can be named only with the vault's nonce secret.`
    );
  }
  if (journal !== undefined && journal.size > 0 && input.nonceSecrets !== undefined) {
    const nc = nonceCircuitsFrom(input.circuits);
    const secrets = secretsOfTheVault(nc, input.vault, input.nonceSecrets);
    const byNullifier = new Map<Hex, Hex>(
      [...journal].map(([k, v]) => [k.toLowerCase().replace(/^0x/u, ''), v.toLowerCase().replace(/^0x/u, '')])
    );
    const looked = new Set<Hex>();
    const toLook: VaultCoin[] = [
      ...everFiled.values(),
      ...attempted.payments.map((a) => a.spent),
      ...attempted.payments.flatMap((a) =>
        secrets.flatMap((secret) => {
          if (a.amount <= 0n || a.amount >= a.spent.value) return [];
          const kept = changeNoteOf(a.spent, a.amount, { circuits: nc, vault: input.vault, secret });
          return kept ? [kept] : [];
        })
      )
    ];
    while (toLook.length > 0) {
      const note = toLook.pop()!;
      const key = `${note.nonce}:${note.token}:${note.value}`;
      if (looked.has(key)) continue;
      looked.add(key);
      const nullifier = spentNullifierOf(nc, input.vault, note);
      const masked = byNullifier.get(nullifier);
      if (masked === undefined) continue;
      for (const secret of secrets) {
        const amount = splitPieceAmountOf(nc, secret, nullifier, masked, note.value);
        if (amount === undefined) continue;
        for (const piece of splitPiecesOf(note, amount, { circuits: nc, vault: input.vault, secret })) {
          const filed = everFiled.get(piece.nonce);
          const same = filed !== undefined && filed.token === piece.token && filed.value === piece.value;
          if (
            !same &&
            (filed === undefined ||
              (onChain.has(commitmentForNote(input.circuits, input.vault, piece)) &&
                !onChain.has(commitmentForNote(input.circuits, input.vault, filed))))
          ) {
            everFiled.set(piece.nonce, piece);
          }
          toLook.push(piece);
        }
      }
    }
  }
};

/**
 * Rebuilds a pool from the chain and every note any record ever filed, proposing each and letting the chain choose; a
 * journalled payment is replayed as an attempt, so its change is derived in one place.
 * @throws when there is no record at all to reconcile, or when the chain holds two descriptions of one nonce
 */
export const reconcileVaultPool = (input: ReconcileInput): ReconciledPool => {
  const named = input.named ?? [];
  const journalled = input.attempted?.payments.length ?? 0;
  if (input.versions.length === 0 && named.length === 0 && journalled === 0) {
    throw new Error(
      'this pool has no filed versions, so there is nothing to propose to the chain. That is not ' +
        'a vault holding nothing: it is this machine holding no record of it. A rebuild needs ' +
        "a version of the pool, a journal of what was paid, or the coins the vault's deposit records on " +
        'the chain name, opened with its secret; with none of them there is nothing to reconcile -- a ' +
        'commitment discloses nothing and cannot be inverted.'
    );
  }
  const newest = [...input.versions].sort((a, b) => b.version - a.version)[0] ?? {
    version: 0,
    notes: [] as readonly VaultCoin[]
  };
  const attempted = input.attempted ?? { payments: [] };
  const { everFiled, described } = notesDescribed(input, attempted);
  const onChain = new Set<Hex>(input.chain);
  const settled = settledByTheChain(input, everFiled, described, onChain);
  fileTheSplitPieces(input, everFiled, attempted, onChain);
  const attempts = new Map<string, AttemptedStep>();
  for (const a of attempted.payments) attempts.set(attemptKey(a), a);
  const rebuilt = replayVault({
    vault: input.vault,
    chain: input.chain,
    pool: newest.notes,
    history: [
      ...[...everFiled.values()].map((coin) => ({ kind: 'deposit' as const, coin })),
      ...[...attempts.values()].map((a) => ({ kind: 'payout-attempt' as const, ...a }))
    ],
    circuits: input.circuits,
    ...(input.indexOf === undefined ? {} : { indexOf: input.indexOf }),
    ...(input.nonceSecrets === undefined ? {} : { nonceSecrets: input.nonceSecrets })
  });
  return { ...rebuilt, settled };
};
