/**
 * The rules of the vault-pool rebuild, kept free of screens, files and the network so every decision can be tested.
 * Never write an empty pool over a vault the chain says holds money: an empty pool reads as a vault with nothing in it.
 */

import type { Hex } from 'vaults-core/core/crypto.js';
import { toHex } from 'vaults-core/core/crypto.js';
import { type NonceSecretOpener, openNonceSecrets } from 'vaults-core/midnight/company-nonce-secret.js';
import type { CreatingTransactionFound } from 'vaults-core/midnight/note-index.js';
import { theTransactionTheseEventsAreFrom } from 'vaults-core/midnight/note-index.js';
import type { VaultNonceSecrets } from 'vaults-core/midnight/vault-coin-nonces.js';
import type { Note } from 'vaults-core/midnight/vault-notes.js';
import type { SealedPool } from 'vaults-core/midnight/vault-pool.js';
import {
  nameTheRecord,
  type NoteDescribedTwice,
  type RecordOfANote,
  type SettledByTheChain
} from 'vaults-core/midnight/vault-pool-reconciled.js';
import type { PoolRecovery } from 'vaults-core/midnight/vault-recovery.js';

/** What the door may do, having looked at what the rebuild came back with. */
export type RebuildDecision =
  /** The pool already says what the chain says. Writing would change nothing. */
  | { do: 'nothing'; why: string }
  /** There is a difference worth writing, and what it is. */
  | { do: 'write'; why: string; recovers: number; drops: number; unexplained: number; records: number }
  /** Something is wrong enough that no write is correct. */
  | { do: 'refuse'; why: string };

/**
 * A rebuild adds back the notes the chain holds and removes none unless asked: removing a note can strand the change
 * a payment in flight is about to write against it, so dropping stale notes is opt-in and safe only with no payment running.
 */
export const decideWhetherToWrite = (input: {
  recovery: PoolRecovery;
  /** How many notes the newest filed version claims. A write is judged against this. */
  notesTheNewestVersionClaims: number;
  /** Whether the operator asked for notes the chain does not hold to be removed. */
  alsoDropStaleNotes: boolean;
  /**
   * How many notes the write would give a creating transaction that no filed
   * version records - `whatTheRebuildWrites`' `established`. Absent is none.
   */
  transactionsEstablished?: number;
  /**
   * How many nonces the chain settled in this run that no filed version has
   * written down yet - `settlementsNotYetRecorded`. Absent is none.
   */
  settlementsToRecord?: number;
}): RebuildDecision => {
  const r = input.recovery;
  // What would be written: additively the newest version plus what was recovered; when dropping, exactly what the
  // chain holds and this machine can name.
  const wouldHold = input.alsoDropStaleNotes ? r.held.length : input.notesTheNewestVersionClaims + r.recovered.length;

  // Keyed on what would be written, not on what was unexplained: a chain read that answered no notes leaves nothing
  // unexplained, and an empty pool over a funded vault can never be told from the truth afterwards.
  if (wouldHold === 0 && (input.notesTheNewestVersionClaims > 0 || r.unexplained.length > 0)) {
    return {
      do: 'refuse',
      why:
        'what this would write is an EMPTY POOL, and this vault is not empty: ' +
        `${input.notesTheNewestVersionClaims} note(s) are claimed by the pool's newest version ` +
        `and the chain holds ${r.unexplained.length} note(s) the rebuild could not explain. ` +
        '**An empty pool is a claim that this vault has no money**, and it is indistinguishable ' +
        'afterwards from the truth. This is not that: it is this machine holding no record of ' +
        'notes the chain does hold, or the chain not having answered properly. Nothing is ' +
        'written. If the chain reported no notes at all, read it again before believing it -- a ' +
        'state that decoded without its note set reads exactly like a vault with nothing in it. ' +
        'Otherwise find the records first: a pool version from a backup, or the deposits that ' +
        'created those notes -- because a commitment cannot be inverted and no rebuild can ' +
        'invent what a note is worth.'
    };
  }
  if (wouldHold === 0) {
    return {
      do: 'nothing',
      why:
        'the chain holds no notes for this vault and no filed version claims any, so there is ' +
        'nothing to reconcile. A vault that has never been funded looks exactly like this.'
    };
  }
  const drops = input.alsoDropStaleNotes ? r.stale.length : 0;
  // A note gaining its creating transaction is a reason to write: without it the note is held but cannot be spent.
  const records = input.transactionsEstablished ?? 0;
  // A settlement not yet written down is a reason to write: once the coin is spent the chain can no longer answer it.
  const settlements = input.settlementsToRecord ?? 0;
  if (r.recovered.length === 0 && drops === 0 && records === 0 && settlements === 0) {
    return {
      do: 'nothing',
      why:
        r.stale.length > 0
          ? `every note the chain holds is already in this pool (${r.held.length}), and ` +
            `${r.stale.length} note(s) the pool claims are not on chain. **Those are not written ` +
            'away here.** Removing one is only safe when nothing is paying out of this vault, ' +
            'because the note being removed may be the one a payment in flight is about to write ' +
            'its change against. Nothing is lost by leaving them: a payment that chose one is ' +
            'refused by the circuit after two fees, which is a cost and not a loss.'
          : `every note the chain holds is already in this pool's newest version (${r.held.length}) ` +
            "and it claims nothing the chain does not. The pool is the chain's pool. Nothing is " +
            'written, because a rewrite of the money is a chance to write half of it and there is ' +
            'no reason here to take it.'
    };
  }
  return {
    do: 'write',
    why: [
      r.recovered.length > 0
        ? `${r.recovered.length} note(s) the chain holds are missing from the pool's newest version`
        : '',
      drops > 0 ? `${drops} note(s) the pool claims are not on chain and would be refused at the spend` : '',
      records > 0
        ? `${records} note(s) gain the transaction that created them, which is what lets a payment spend them`
        : '',
      settlements > 0
        ? `${settlements} note(s) described more than one way were settled by the chain, and no version ` +
          'records the answer yet; once such a coin is spent the chain can no longer give it'
        : ''
    ]
      .filter(Boolean)
      .join('; '),
    recovers: r.recovered.length,
    drops,
    unexplained: r.unexplained.length,
    records
  };
};

/** Refuses a pool write that would remove a signer's access; re-exported for the doors that import it from here. */
export { assertNoSignerWouldLoseAccess } from 'vaults-core/midnight/vault-readers-kept.js';

/**
 * A rebuild replaces the whole pool from one chain read, and two disagreeing beliefs about which notes exist have no
 * correct merge, so a pool that moved during the read is refused with a request to run again.
 */
export const assertThePoolHasNotMovedSinceTheRebuild = (rebuiltFrom: number, storedNow: number): void => {
  if (rebuiltFrom === storedNow) return;
  throw new Error(
    `this rebuild was worked out from version ${rebuiltFrom} of the pool and the pool is at version ` +
      `${storedNow} now: another writer filed one while the chain was being read. **Nothing has ` +
      'been written**, so what that writer recorded is still there. A rebuild replaces the whole ' +
      'record rather than adding to it, so it cannot be applied to a pool that has moved -- there ' +
      'is no correct merge of two disagreeing records of which notes exist. Run this again; it ' +
      'reads the chain once more and works out the rebuild from what the pool holds now.'
  );
};

// What is written, and whether a payment can spend it.

/** A note the rebuild writes that a payment cannot spend yet, and why. */
export interface NotYetSpendable {
  readonly nonce: string;
  readonly value: bigint;
  readonly why: string;
  /**
   * The whole hash of every transaction the chain lists that could be the one
   * that created it - what a person names to the repair. Empty when none could.
   */
  readonly candidates: readonly string[];
}

/** The settlements this run's chain answers worked out that no filed version writes down yet. */
export const settlementsNotYetRecorded = (
  settled: readonly SettledByTheChain[],
  versions: readonly { readonly settled?: readonly SettledByTheChain[] }[]
): SettledByTheChain[] =>
  settled.filter(
    (s) =>
      s.chainHolds !== undefined &&
      !versions.some((v) =>
        (v.settled ?? []).some(
          (w) =>
            w.nonce === s.nonce &&
            w.chainHolds !== undefined &&
            w.chainHolds.token === s.chainHolds!.token &&
            w.chainHolds.value === s.chainHolds!.value
        )
      )
  );

/**
 * A recorded value counts only in the shape a spend can read; any other would write a note that reads as spendable and
 * is refused at the spend, after its fees, so it is treated as not recorded and the chain is asked.
 */
const isAHash = (value: Hex | undefined): boolean => {
  if (value === undefined) return false;
  try {
    theTransactionTheseEventsAreFrom([], { hash: value });
    return true;
  } catch {
    // Not a transaction hash a spend can read, so it counts as not recorded.
    return false;
  }
};

/**
 * The creating transaction a filed version records for this note, newest version first, so a corrected hash wins and a
 * version written without one never hides the one an older version kept.
 */
const recordedCreatingTransaction = (
  versions: readonly { version: number; notes: readonly Note[] }[],
  note: { nonce: string; token: string; value: bigint }
): Hex | undefined => {
  for (const v of [...versions].sort((a, b) => b.version - a.version)) {
    const same = v.notes.find(
      (n) => n.nonce === note.nonce && n.token === note.token && n.value === note.value && isAHash(n.createdIn)
    );
    if (same) return same.createdIn;
  }
  return undefined;
};

/** The notes the chain holds that no filed version records a creating transaction for: what the chain is asked about. */
export const notesNeedingATransaction = (input: {
  versions: readonly { version: number; notes: readonly Note[] }[];
  held: PoolRecovery['held'];
}): { nonce: Hex; token: Hex; value: bigint }[] =>
  input.held
    .filter((n) => recordedCreatingTransaction(input.versions, n) === undefined)
    .map((n) => ({ nonce: n.nonce, token: n.token, value: n.value }));

/**
 * What a rebuild writes, note by note: each note's coin and creating transaction, a filed version's transaction before
 * the chain's; a held note nothing names the transaction of is still written and listed in `notYetSpendable`.
 */
export const whatTheRebuildWrites = (input: {
  versions: readonly { version: number; notes: readonly Note[] }[];
  held: PoolRecovery['held'];
  alsoDropStaleNotes: boolean;
  /** What the chain answered for `notesNeedingATransaction`. Absent notes were not asked. */
  found: readonly CreatingTransactionFound[];
}): { notes: Note[]; notYetSpendable: NotYetSpendable[]; established: number } => {
  if (input.versions.length === 0) {
    throw new Error('there is no filed version to write a rebuild over, so nothing is written.');
  }
  const newest = [...input.versions].sort((a, b) => b.version - a.version)[0]!;
  const fromTheChain = new Map(input.found.map((f) => [f.nonce as string, f]));
  // The chain was asked about a coin, not a nonce: its answer goes only to the coin it holds under that nonce, never to
  // a version describing the same nonce differently.
  const coinKey = (n: { nonce: string; token: string; value: bigint }) => `${n.nonce}:${n.token}:${n.value}`;
  const asTheChainHoldsIt = new Set(input.held.map(coinKey));

  const written = (n: { nonce: Hex; token: Hex; value: bigint }): Note => {
    const recorded = recordedCreatingTransaction(input.versions, n);
    if (recorded !== undefined) return { nonce: n.nonce, token: n.token, value: n.value, createdIn: recorded };
    const answer = fromTheChain.get(n.nonce);
    if (answer !== undefined && 'createdIn' in answer && asTheChainHoldsIt.has(coinKey(n))) {
      return { nonce: n.nonce, token: n.token, value: n.value, createdIn: answer.createdIn };
    }
    return { nonce: n.nonce, token: n.token, value: n.value };
  };

  const byNonce = new Map<string, Note>();
  if (!input.alsoDropStaleNotes) {
    for (const n of newest.notes) byNonce.set(n.nonce, written(n));
  }
  const onChain = new Set<string>();
  for (const n of input.held) {
    onChain.add(n.nonce);
    // A note in both is written once, as the chain holds it: a version describing the nonce differently is not money,
    // and writing both would put two notes under one nonce.
    const already = byNonce.get(n.nonce);
    if (already && already.token === n.token && already.value === n.value) continue;
    byNonce.set(n.nonce, written(n));
  }

  /* Counted over what is actually written, so a note is counted once whatever it replaced. */
  const established = [...byNonce.values()].filter(
    (n) => n.createdIn !== undefined && recordedCreatingTransaction(input.versions, n) === undefined
  ).length;

  const notYetSpendable: NotYetSpendable[] = [];
  for (const n of byNonce.values()) {
    if (n.createdIn !== undefined || !onChain.has(n.nonce)) continue;
    const answer = fromTheChain.get(n.nonce);
    notYetSpendable.push({
      nonce: n.nonce,
      value: n.value,
      why:
        answer !== undefined && 'unresolved' in answer
          ? answer.unresolved
          : 'the chain was not asked which transaction created it',
      candidates: answer !== undefined && 'unresolved' in answer ? answer.candidates : []
    });
  }
  return { notes: [...byNonce.values()], notYetSpendable, established };
};

/** Lines for the notes the chain settled, where records here describe one nonce more than one way. */
const settledSection = (lines: string[], settled: readonly SettledByTheChain[]): void => {
  if (settled.length > 0) {
    lines.push('', 'RECORDS HERE DESCRIBE THESE NOTES MORE THAN ONE WAY, AND THE CHAIN SAID WHICH IS MONEY.');
    lines.push('A nonce is one coin. A description is money only if the vault\x27s note set holds its');
    lines.push('commitment, which binds the vault, the nonce, the colour and the value, so nothing here');
    lines.push('chose. Where the chain holds one, the rebuild uses it. No record is edited, moved or dropped: each');
    lines.push('file stays as it is, and every rebuild settles the same note the same way.');
    const described = (d: { value: bigint; records: readonly RecordOfANote[] }) =>
      `${d.records.map(nameTheRecord).join(', ')} say${d.records.length === 1 ? 's' : ''} ${d.value.toLocaleString()}`;
    for (const x of settled.slice(0, 8)) {
      lines.push(`    ${x.nonce.slice(0, 16)}…`);
      lines.push(
        x.chainHolds
          ? `      the chain holds this one:  ${described(x.chainHolds)}`
          : '      the chain holds none of them, so no record here describes money this vault holds now'
      );
      if (!x.chainHolds && x.heldWhenFiled) {
        lines.push(
          `      when version ${x.heldWhenFiled.version} was filed the chain held the one worth ` +
            `${x.heldWhenFiled.value.toLocaleString()}; it has been spent since`
        );
      }
      for (const d of x.setAside) lines.push(`      set aside:                 ${described(d)}`);
    }
    if (settled.length > 8) lines.push(`    … and ${settled.length - 8} more`);
  }
};

/** Lines for the notes the vault holds on the chain that a payment cannot spend yet. */
const notYetSpendableSection = (
  lines: string[],
  notYetSpendable: readonly NotYetSpendable[],
  aNote: (n: { nonce: string; value: bigint }) => string
): void => {
  if (notYetSpendable.length > 0) {
    lines.push('', 'THESE ARE THE VAULT\x27S AND ON CHAIN, AND A PAYMENT CANNOT SPEND THEM YET.');
    lines.push('A payment reads a note\x27s place in the chain from the transaction that created it,');
    lines.push('and nothing names that transaction for these. They are written so they stay named,');
    lines.push('and a payment that would spend one is refused before its money moves. What resolves');
    lines.push('it: run this rebuild again once the reason below is gone, or name the transaction');
    lines.push('that created the note to the repair that records it. Under each note is every');
    lines.push('transaction that could be that one, whole, so it can be copied.');
    // The whole hash on its own line: the reason shortens hashes, and the repair takes a whole one.
    for (const n of notYetSpendable.slice(0, 8)) {
      lines.push(`${aNote(n)}   ${n.why.slice(0, 300)}`);
      if (n.candidates.length === 0) {
        lines.push('      no transaction the chain lists for this vault could be the one');
      }
      for (const c of n.candidates.slice(0, 4)) lines.push(`      could be:  ${c}`);
      if (n.candidates.length > 4) lines.push(`      … and ${n.candidates.length - 4} more`);
    }
    if (notYetSpendable.length > 8) lines.push(`    … and ${notYetSpendable.length - 8} more`);
  }
};

/**
 * What the operator is told: each count has its own consequence, so each list is said apart, unexplained money loudest.
 * The vault's address is never printed, because an address pasted into a wallet destroys the money sent to it.
 */
export const linesForAnOperator = (
  r: PoolRecovery,
  /** Notes that would be written and that a payment cannot spend yet. */
  notYetSpendable: readonly NotYetSpendable[] = [],
  /** Nonces records here describe more than one way, and what the chain said of each. */
  settled: readonly SettledByTheChain[] = []
): string[] => {
  const lines = [
    `notes the chain holds and this machine can name        ${r.held.length}`,
    `of those, notes the pool had lost                      ${r.recovered.length}`,
    `notes the pool claimed and the chain does not hold     ${r.stale.length}`,
    `notes the chain holds that nothing here explains       ${r.unexplained.length}`,
    ...(settled.length > 0 ? [`notes described two ways, settled by the chain         ${settled.length}`] : []),
    ...((r.unnamedWithoutTheSecret?.length ?? 0) > 0
      ? [`calls whose new coins were not named, for want of the secret  ${r.unnamedWithoutTheSecret!.length}`]
      : [])
  ];
  // Every list is cut at eight, so the four counts stay on screen.
  const bounded = <T>(all: readonly T[], show: (one: T) => string): string[] => [
    ...all.slice(0, 8).map(show),
    ...(all.length > 8 ? [`    … and ${all.length - 8} more`] : [])
  ];
  const aNote = (n: { nonce: string; value: bigint }) => `    ${n.nonce.slice(0, 16)}…   ${n.value.toLocaleString()}`;

  // A settled note is shown once, in its own section; a nonce the chain holds none of the descriptions of stays in
  // the stale list too, because an additive rebuild still writes it.
  const settledNonces = new Set<string>(settled.filter((x) => x.chainHolds !== undefined).map((x) => x.nonce));
  settledSection(lines, settled);
  const stuck = new Set(notYetSpendable.map((n) => n.nonce));
  const spendable = r.recovered.filter((n) => !stuck.has(n.nonce) && !settledNonces.has(n.nonce));
  if (spendable.length > 0) {
    lines.push('', 'THE POOL HAD LOST THESE AND THE CHAIN STILL HOLDS THEM. They can be spent again:');
    lines.push(...bounded(spendable, aNote));
  }
  notYetSpendableSection(lines, notYetSpendable, aNote);
  if (r.stale.some((n) => !settledNonces.has(n.nonce))) {
    lines.push('', 'THE POOL CLAIMED THESE AND THE CHAIN DOES NOT HOLD THEM. They are spent, or the');
    lines.push('call that would have created them never landed. Left in, every payment that chose');
    lines.push('one would be proposed, approved, paid for and then refused inside the circuit:');
    lines.push(
      ...bounded(
        r.stale.filter((n) => !settledNonces.has(n.nonce)),
        aNote
      )
    );
  }
  // Coins a payment or split made take their nonces from the vault's nonce secret, so without it they are said here
  // rather than read as money nothing explains.
  if ((r.unnamedWithoutTheSecret?.length ?? 0) > 0) {
    lines.push(
      '',
      'SOME CALLS MADE COINS THIS REBUILD DID NOT NAME, BECAUSE THE VAULT\x27S NONCE SECRET WAS NOT GIVEN.'
    );
    lines.push('The change a payment left and the pieces a split kept take their nonces from that secret,');
    lines.push('so without it they are counted among the notes nothing here explains. What resolves it:');
    lines.push('put the company\x27s nonce-secret record for this vault on this machine and run this again.');
    lines.push(
      `The calls, by their place in the history proposed:  ${r.unnamedWithoutTheSecret!.slice(0, 8).join(', ')}` +
        (r.unnamedWithoutTheSecret!.length > 8 ? ` … and ${r.unnamedWithoutTheSecret!.length - 8} more` : '')
    );
  }
  if (r.unexplained.length > 0) {
    lines.push('', 'THE VAULT HOLDS MONEY THIS MACHINE CANNOT NAME, AND A REBUILD CANNOT FIX IT.');
    lines.push('A commitment discloses nothing and cannot be inverted, so these are notes whose');
    lines.push('nonce, colour and value are not written down anywhere this machine can read.');
    lines.push('They are not lost to the chain and they are not spendable from here. What names');
    lines.push('one is whoever created it: an outside depositor\x27s own record, or a journal from');
    lines.push('the run that made it. The commitments, so they can be matched later:');
    lines.push(...bounded(r.unexplained, (c) => `    ${c.slice(0, 24)}…`));
  }
  return lines;
};

/** Where on this machine each record a contradiction names is, so the person can act on the file. */
export const whereTheRecordsAre = (
  refused: NoteDescribedTwice,
  files: {
    /** `vaultPoolVersionFile(poolFile, version)`, relative to the tree. */
    poolVersion: (version: number) => string;
    paymentJournal: string;
  }
): string[] =>
  refused.descriptions.map((d) => {
    const where =
      d.record.kind === 'pool version'
        ? files.poolVersion(d.record.version)
        : d.record.kind === 'company records'
          ? "the vault's deposit records on the chain, and the amounts the company paid"
          : `${files.paymentJournal} and its numbered versions`;
    return `${nameTheRecord(d.record)}${d.onChain ? ' (the chain holds this one)' : ''}: ${where}`;
  });

/**
 * The vault's nonce secrets for a rebuild, opened from the company's nonce-secret record with this machine's seat's copy.
 * A vault whose commitment is zero never had a secret and needs none; any other without the record is refused by name.
 */
export const nonceSecretsForTheRebuild = (input: {
  readonly sealed: SealedPool | null;
  /** Where the record is looked for, as a person would find it. */
  readonly where: string;
  readonly vault: string;
  readonly signer: NonceSecretOpener;
  /** The vault's nonce commitment as the chain holds it, hex. */
  readonly commitment: Hex;
}): VaultNonceSecrets | null => {
  const commitment = String(input.commitment).toLowerCase().replace(/^0x/u, '');
  if (/^0{64}$/u.test(commitment)) return null;
  if (input.sealed === null) {
    throw new Error(
      `this vault has no nonce secret on this machine: ${input.where} does not exist. The change its payments ` +
        'left and the pieces its splits kept are named only with the vault\x27s nonce secret, which the company\x27s ' +
        'nonce-secret record holds, so a rebuild without it would name none of them. Nothing was written. ' +
        'Put the company\x27s nonce-secret record for this vault there and run this again.'
    );
  }
  const opened = openNonceSecrets(input.sealed, input.vault, input.signer);
  return { secrets: [...opened.secrets] as Hex[], commitment: commitment as Hex };
};

/** The vault's split journal as the chain holds it, read whole: a journal not read is not a vault that never split. */
export const splitJournalFromTheChain = (journal: Iterable<[Uint8Array, Uint8Array]>): Map<Hex, Hex> =>
  new Map([...journal].map(([k, v]) => [toHex(k) as Hex, toHex(v) as Hex]));
