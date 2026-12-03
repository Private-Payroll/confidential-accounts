/** The company's payroll rounds as this device opens them from their sealed proposals, and when each round's window closes. */

import type { PayrollRound } from '../../../src/core/account.js';
import { keyOf, type KeysHeld } from '../../../src/core/company-key.js';
import { fromHex, type Hex, parseCanonical, type Sealed, toHex, unseal } from '../../../src/core/crypto.js';
import { payrollRoundOf } from '../../../src/core/retry-cover.js';
import { openRecord } from '../../../src/core/sealed-records.js';
import type { SealedProposal } from '../../../src/core/types.js';
import { proposalEntry } from '../../../src/midnight/record-manifest.js';
import { type Vouched, vouchedRefusal } from '../../../src/midnight/record-tree.js';

/**
 * The account's own functions a payroll round's identity on chain is made with: its payload, then its identity from
 * that payload, vault and salt. Handed in by whoever holds the contract, since the page loads none.
 */
export interface RoundIdentity {
  readonly runPayload: (
    root: Uint8Array,
    payees: bigint,
    opensAt: bigint,
    closesAt: bigint,
    required: bigint
  ) => Uint8Array;
  readonly proposalIdOf: (payload: Uint8Array, vault: Uint8Array, salt: Uint8Array) => Uint8Array;
}

const HEX64_LOWER = /^[0-9a-f]{64}$/u;
const WHOLE = /^(0|[1-9][0-9]*)$/u;

/**
 * What a payroll run's sealed payload holds its identity on chain is made from: root, payee count, window, approvals,
 * vault and salt, and the head and random value its raiser vouched for when it carries them.
 */
interface RunSealedHere {
  readonly root: Hex;
  readonly payees: bigint;
  readonly opensAt: bigint;
  readonly closesAt: bigint;
  readonly required: bigint;
  readonly vault: Hex;
  readonly salt: Hex;
  readonly vouched?: Vouched;
}

const runSealedOf = (
  inside: { readonly vault?: unknown; readonly sealedPayload: Sealed },
  viewingKey: Hex
): RunSealedHere | undefined => {
  let payload: {
    window?: Record<string, unknown> | null;
    __required?: unknown;
    __change?: { salt?: unknown; vouched?: unknown };
  };
  try {
    payload = parseCanonical(unseal(inside.sealedPayload, viewingKey));
  } catch {
    /* A payload this key cannot open holds nothing believed here; its reader refuses what it needed. */
    return undefined;
  }
  const w = payload.window;
  if (w === undefined || w === null || typeof w !== 'object') return undefined;
  const whole = (v: unknown): bigint | null =>
    typeof v === 'bigint' && v >= 0n ? v : typeof v === 'string' && WHOLE.test(v) ? BigInt(v) : null;
  const hex = (v: unknown): Hex | null =>
    typeof v === 'string' && HEX64_LOWER.test(v.toLowerCase()) ? (v.toLowerCase() as Hex) : null;
  const root = hex(w.root);
  const payees = whole(w.payees);
  const opensAt = whole(w.opensAt);
  const closesAt = whole(w.closesAt);
  /* Sealed only when not zero, as every raise seals it. */
  const required = payload.__required === undefined ? 0n : whole(payload.__required);
  const vault = hex(inside.vault);
  const salt = hex(payload.__change?.salt);
  if (
    root === null ||
    payees === null ||
    opensAt === null ||
    closesAt === null ||
    required === null ||
    vault === null ||
    salt === null
  ) {
    return undefined;
  }
  const v = payload.__change?.vouched;
  const vouched =
    vouchedRefusal(v) === null && typeof v === 'object' && v !== null && 'head' in v && 'r' in v
      ? { head: String(v.head).toLowerCase(), r: String(v.r).toLowerCase() }
      : undefined;
  return { root, payees, opensAt, closesAt, required, vault, salt, ...(vouched === undefined ? {} : { vouched }) };
};

/**
 * When a payroll round's window closes, in seconds, believed only when its sealed window makes the digest its filing
 * names and that digest makes its identity on chain. Undefined otherwise; never read from the run's leg record.
 */
export const roundClosesAtHere = (
  rec: Pick<SealedProposal, 'digest' | 'chainId'>,
  inside: { readonly vault?: unknown; readonly sealedPayload: Sealed },
  viewingKey: Hex,
  identity: RoundIdentity
): bigint | undefined => {
  const r = runSealedOf(inside, viewingKey);
  if (r === undefined) return undefined;
  const digest = toHex(identity.runPayload(fromHex(r.root), r.payees, r.opensAt, r.closesAt, r.required));
  if (digest !== String(rec.digest).toLowerCase()) return undefined;
  const id = toHex(identity.proposalIdOf(fromHex(digest as Hex), fromHex(r.vault), fromHex(r.salt)));
  return id === String(rec.chainId).toLowerCase() ? r.closesAt : undefined;
};

/**
 * A payroll run that claims to vouch for a head of the company's records; it vouches only once its fields make its
 * identity again (`vouchedRunIdentityOf`) and its record proves into a root checked forward from that head.
 */
export interface VouchedRunHere {
  readonly chainId: Hex;
  readonly proposal: string;
  readonly entryDigest: Hex;
  readonly run: RunSealedHere & { readonly vouched: Vouched };
}

/**
 * Every leg's run among `chainIds` that names the head it was raised over, opened with its epoch's key. A retry vouches
 * for nothing: its salt names its leg's root, which its proposal does not carry.
 */
export const vouchedRunsHere = (
  proposals: readonly SealedProposal[],
  accountId: string,
  viewingKey: KeysHeld,
  chainIds: readonly string[]
): VouchedRunHere[] => {
  const asked = new Set(chainIds.map((c) => c.toLowerCase()));
  const out: VouchedRunHere[] = [];
  for (const rec of proposals) {
    const chainId = String(rec.chainId).toLowerCase();
    if (rec.accountId !== accountId || !asked.has(chainId) || !HEX64_LOWER.test(chainId)) continue;
    let envelope: { kind: string; vault?: unknown; sealedPayload: Sealed };
    let key: Hex;
    try {
      key = keyOf(viewingKey, rec.keyEpoch);
      envelope = openRecord('proposals', rec.accountId, rec.sealed, key);
    } catch {
      /* A proposal this device cannot open vouches for nothing. */
      continue;
    }
    if (envelope.kind !== 'payroll') continue;
    const run = runSealedOf(envelope, key);
    const vouched = run?.vouched;
    if (run === undefined || vouched === undefined) continue;
    let opened: unknown;
    try {
      opened = parseCanonical(unseal(envelope.sealedPayload, key));
    } catch {
      /* A payload this device cannot open vouches for nothing. */
      continue;
    }
    if (typeof opened === 'object' && opened !== null && 'retry' in opened && opened.retry !== undefined) continue;
    out.push({
      chainId,
      proposal: rec.id,
      entryDigest: proposalEntry(accountId, rec).digest,
      run: { ...run, vouched }
    });
  }
  return out;
};

/**
 * Whether a round the chain never held can no longer pay: its own window (`roundClosesAtHere`) has closed. Until then
 * its proof may still be sent, and a round with no window it can be held to stays live.
 */
export const unheldPastItsWindow = (
  round: Pick<PayrollRound, 'raisedAt'> & { readonly closesAt?: bigint },
  nowInSeconds: bigint
): boolean => round.raisedAt === undefined && round.closesAt !== undefined && nowInSeconds >= round.closesAt;

/** What a round's liveness is judged at: the account's own functions its identity is made with, and this device's clock in seconds. */
interface RoundsAt {
  readonly identity: RoundIdentity;
  readonly nowInSeconds: bigint;
}

/**
 * The company's payroll rounds, each opened with its epoch's key and standing where the chain says; one the chain never
 * held whose window has closed at this device's clock (`unheldPastItsWindow`) is read as withdrawn.
 */
export const payrollRoundsHere = (
  proposals: readonly SealedProposal[],
  accountId: string,
  viewingKey: KeysHeld,
  at: RoundsAt
): PayrollRound[] =>
  proposals.flatMap((rec) => {
    if (rec.accountId !== accountId) return [];
    const key = keyOf(viewingKey, rec.keyEpoch);
    const inside = openRecord<{ kind: string; vault?: unknown; sealedPayload: Sealed }>(
      'proposals',
      rec.accountId,
      rec.sealed,
      key
    );
    const round = payrollRoundOf(
      {
        id: rec.id,
        kind: inside.kind,
        status: rec.status,
        chainId: rec.chainId,
        sealedPayload: inside.sealedPayload,
        ...(rec.raisedAt === undefined ? {} : { raisedAt: rec.raisedAt })
      },
      key
    );
    if (round === null) return [];
    /* Only withdrawing or closing past its window closes a payroll round, so a closed one is closed unpaid whatever else
       its block held; what it paid is the chain's paid-once record's to say. */
    if (round.status === 'executed') return [{ ...round, status: 'cancelled' as const }];
    const closesAt = roundClosesAtHere(rec, inside, key, at.identity);
    return [
      unheldPastItsWindow({ ...round, ...(closesAt === undefined ? {} : { closesAt }) }, at.nowInSeconds)
        ? { ...round, status: 'cancelled' as const }
        : round
    ];
  });
