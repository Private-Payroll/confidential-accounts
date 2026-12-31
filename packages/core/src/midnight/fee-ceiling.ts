/**
 * The most one transaction may spend from the fee payer's DUST, and the refusal above it: read off the balanced
 * transaction itself, before it is sent, so an amount that cannot be read is refused and never paid for.
 */
import { NothingWasSent } from '../core/nothing-was-sent.js';

/** The most one transaction may spend from the fee payer's DUST, in SPECKs. */
export interface FeeCeiling {
  readonly perTransaction: bigint;
}

/** The setting a fee payer reads its ceiling from, in SPECKs. */
export const FEE_CEILING_SETTING = 'MIDNIGHT_FEE_CEILING_SPECKS';

/**
 * A refusal from the fee payer before anything was submitted: what was booked is released.
 * It carries the mark the job queue and the server read as nothing sent, so nobody looks for a payment never made.
 */
export class FeeRefused extends NothingWasSent {
  constructor(message: string) {
    super(message);
    this.name = 'FeeRefused';
  }
}

/**
 * The ceiling a deployment's setting names. There is no default: the only one available is to pay whatever is asked.
 *
 * @param raw what `MIDNIGHT_FEE_CEILING_SPECKS` holds
 * @throws when it is not set, or is not a whole number of SPECKs above zero
 */
export function feeCeilingFrom(raw: string | undefined): FeeCeiling {
  if (raw === undefined || raw.trim() === '') {
    throw new Error(
      `${FEE_CEILING_SETTING} is not set, and a fee payer is not built without it. It is the ` +
        'most one transaction may spend from our DUST, in SPECKs, and nothing above it is paid ' +
        'for. There is no default, because the only default available is to pay whatever a ' +
        'transaction costs. Set it to a whole number of SPECKs where the fee payer runs.'
    );
  }
  const trimmed = raw.trim();
  if (!/^[0-9]+$/.test(trimmed) || BigInt(trimmed) === 0n) {
    throw new Error(
      `${FEE_CEILING_SETTING} is set to something that is not a whole number of SPECKs above ` +
        'zero, so no fee payer was built. Set it to digits only, with no unit, no sign and no ' +
        'decimal point.'
    );
  }
  return { perTransaction: BigInt(trimmed) };
}

/** Whether a value has fields to read: what the shape below is read through, a step at a time. */
const hasFields = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

/** Every DUST spend of every intent, in the shape the ledger publishes; null when they cannot be read. */
function dustSpendsOf(tx: unknown): readonly unknown[] | null {
  const intents = hasFields(tx) ? tx.intents : undefined;
  if (!(intents instanceof Map)) return null;
  const all: unknown[] = [];
  for (const intent of intents.values()) {
    if (!hasFields(intent)) return null;
    const actions = intent.dustActions;
    if (actions === undefined || actions === null) continue;
    const spends = hasFields(actions) ? actions.spends : undefined;
    if (!Array.isArray(spends)) return null;
    all.push(...spends);
  }
  return all;
}

/** The DUST coins a transaction spends, each by its nullifier; none when they cannot be read. */
export const dustCoinsSpentBy = (tx: unknown): readonly bigint[] =>
  (dustSpendsOf(tx) ?? [])
    .map((spend) => (hasFields(spend) ? spend.oldNullifier : undefined))
    .filter((coin) => typeof coin === 'bigint');

/**
 * The DUST a transaction declares it will spend, in SPECKs: every spend of every intent, in the shape the ledger
 * publishes. Zero when it spends none; `null` when it cannot be read, which a caller refuses and never takes for zero.
 */
export function dustSpentBy(tx: unknown): bigint | null {
  const spends = dustSpendsOf(tx);
  if (spends === null) return null;
  let total = 0n;
  for (const spend of spends) {
    const fee = hasFields(spend) ? spend.vFee : undefined;
    if (typeof fee !== 'bigint' || fee < 0n) return null;
    total += fee;
  }
  return total;
}

/**
 * Why a transaction expected to cost more than the ceiling is refused before anything is booked, or `null`.
 * An estimate that was not read refuses nothing: `refusalForCommitted` runs afterwards and decides.
 */
export function refusalForExpected(expected: bigint | null, ceiling: FeeCeiling): string | null {
  if (expected === null || expected <= ceiling.perTransaction) return null;
  return (
    `this transaction is expected to cost ${expected} SPECKs, and the most one transaction ` +
    `may spend from the fee payer's DUST is ${ceiling.perTransaction}. Nothing was booked and ` +
    'nothing was sent. If a transaction this size is expected, the ceiling is raised by ' +
    `changing ${FEE_CEILING_SETTING} where the fee payer runs; otherwise the transaction is ` +
    'larger than anything this product pays for.'
  );
}

/** Why the balanced transaction is not sent: it spends more than the ceiling, or what it spends could not be read; else `null`. */
export function refusalForCommitted(committed: bigint | null, ceiling: FeeCeiling): string | null {
  if (committed === null) {
    return (
      'the DUST this transaction would spend could not be read off it, so it could not be ' +
      'checked against the fee ceiling and it was not paid for. Nothing was sent, and what was ' +
      'booked for it was released. This is a fault in the fee payer rather than in the ' +
      'request: it is resolved by a fee payer that can read the fee off what it balances.'
    );
  }
  if (committed <= ceiling.perTransaction) return null;
  return (
    `this transaction would spend ${committed} SPECKs of the fee payer's DUST, and the most ` +
    `one transaction may spend is ${ceiling.perTransaction}. Nothing was sent, and what was ` +
    'booked for it was released. If a transaction this size is expected, the ceiling is raised ' +
    `by changing ${FEE_CEILING_SETTING} where the fee payer runs; otherwise the transaction is ` +
    'larger than anything this product pays for.'
  );
}
