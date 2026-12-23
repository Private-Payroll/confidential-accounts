import { nanoid } from 'nanoid';

import type { Payee } from '../midnight/payee-address.js';
import type { PaymentFacts } from '../midnight/payout-tree.js';
import type { AssetId, AssetRegistry } from './assets.js';
import { assets as defaultAssets, ledgerTokenOf, privateForm } from './assets.js';
import type { EntryKind } from './types.js';

/**
 * The two kinds of movement and the product rule that separates them: a payroll run pays each person in the form their
 * address is, a one-off transfer in the form the company chooses. The contract knows neither; the rule lives here.
 */

/** What a company thinks it is doing, a value and not a convention; it meets `EntryKind` only in `entryKindOf`. */
export type MovementKind = 'payroll' | 'transfer';

/** Private or public, in the customer's own words rather than the platform's `shielded` and `unshielded`. */
export type Privacy = 'private' | 'public';

/** Read off the address, never asked for: a shielded address settles privately and a plain one publicly. Exhaustive over the union. */
/** What a public payment puts on the record, said once so no two screens can drift apart. */
export const PUBLIC_PAYMENT_SAYS =
  'A public payment puts the address, the amount and the currency on a record anyone can read.';

export const privacyOf = (p: Payee): Privacy => (p.kind === 'shielded' ? 'private' : 'public');

/**
 * Which ledger line a movement writes, in one function, so a transfer is never filed as a payroll.
 * It compiles only while every `MovementKind` is also an `EntryKind`.
 */
export const entryKindOf = (m: MovementKind): EntryKind => m;

/**
 * A payroll run pays each person in the form their address is, out of the vault's public money; nobody chooses, and there
 * is no flag. A payee that is neither kind is refused here by name.
 */
export function payrollPayee(name: string, payee: Payee): Payee {
  if (payee.kind === 'shielded' || payee.kind === 'unshielded') return payee;
  throw new Error(`${name} is set up to be paid at an address that is neither private nor public.`);
}

/**
 * A one-off transfer: the company's own money, to an address it chose, never presented as a payroll run.
 * Approved at the vault's threshold like any movement, by `recordPaymentFromVault`, which never learns it is a transfer.
 */
export interface Transfer {
  readonly id: string;
  readonly accountId: string;
  /** A literal, not a `MovementKind`: a transfer whose kind could be set could be set to `payroll`. */
  readonly movement: 'transfer';
  /** Who is paid. One value, and its kind came out of the decode that made it. */
  readonly payee: Payee;
  readonly asset: AssetId;
  /** In the asset's smallest unit, like every other amount here. */
  readonly amount: bigint;
  /**
   * What the company chose, stored because it is what the records are later asked about; settlement is decided by `payee.kind` alone,
   * and `transferOf` refuses a value that disagrees with the address.
   */
  readonly privacy: Privacy;
  /** What the company calls this payment. Shown back to them, never to a chain. */
  readonly reference: string;
  /** The proposal that settles it: always `null` at construction, written on when the proposal is raised. */
  readonly proposalId: string | null;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface TransferSpec {
  readonly accountId: string;
  readonly payee: Payee;
  readonly asset: AssetId;
  readonly amount: bigint;
  /** The toggle's position as the person left it: a choice that disagrees with the address is refused, never quietly corrected. */
  readonly privacy: Privacy;
  readonly reference: string;
  readonly createdBy: string;
  /** The addresses on this account's payroll roster, required and never defaulted: a person on it is paid through payroll. */
  readonly employees: readonly Payee[];
  readonly at?: Date;
  readonly registry?: AssetRegistry;
}

/**
 * The one way a transfer is made. It refuses a choice that disagrees with the address, private for an asset with no private
 * form, and an amount that is not a positive whole number in the smallest unit.
 */
export function transferOf(spec: TransferSpec): Transfer {
  const registry = spec.registry ?? defaultAssets;
  const asset = registry.require(spec.asset);

  if (typeof spec.amount !== 'bigint') {
    throw new Error("a transfer amount is a whole number in the asset's smallest unit");
  }
  if (spec.amount <= 0n) throw new Error('a transfer has to move a positive amount');

  const says = privacyOf(spec.payee);
  if (spec.privacy !== says) {
    throw new Error(
      `this transfer is set to ${spec.privacy} and the address is a ${says} one. ` +
        'An address decides which way it is paid, and this choice cannot change that. ' +
        `Either switch this transfer to ${says}, or use a ${spec.privacy} address.`
    );
  }

  /* A person on the roster is paid publicly through payroll, not by a public transfer. A private transfer to them is allowed:
   * an expense reimbursed is not a salary. */
  if (spec.privacy === 'public' && spec.employees.some((e) => e.bech32 === spec.payee.bech32)) {
    throw new Error('this address is on the payroll roster. ' + 'Pay them through payroll instead.');
  }

  if (spec.privacy === 'private') {
    const form = privateForm(asset);
    if (form.of !== 'available') throw new Error(form.why);
  }

  const reference = (spec.reference ?? '').trim();
  if (!reference) {
    throw new Error('give this transfer a reference, so it can be recognised later');
  }

  return Object.freeze({
    id: 'trf_' + nanoid(10),
    accountId: spec.accountId,
    movement: 'transfer',
    payee: spec.payee,
    asset: asset.code,
    amount: spec.amount,
    privacy: spec.privacy,
    reference,
    proposalId: null,
    createdBy: spec.createdBy,
    createdAt: (spec.at ?? new Date()).toISOString()
  });
}

/**
 * What the chain needs to settle a transfer: a one-payee run, paid in the ledger's token for the payee's form.
 * A payroll run's payments ask `ledgerTokenOf` the same way, in run-legs.ts.
 */
export const transferFacts = (t: Transfer, registry: AssetRegistry = defaultAssets): PaymentFacts => ({
  payee: t.payee,
  token: ledgerTokenOf(t.asset, t.payee.kind, registry),
  amount: t.amount
});
