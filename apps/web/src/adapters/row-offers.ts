/*
 * Which buttons a proposal or a leg of a run gets, and which vendors a one-off payment can go to, worked out from the
 * records and the chain. The wallet decides again, and tells the person, before it signs anything.
 */
import { type AssetRegistry, assets } from 'vaults-core/core/assets.js';
import { type TokenAmount } from 'vaults-ui';
import {
  KIND_FIELD,
  NEVER_WITHDRAWN,
  RUN_FORM,
  RUN_LIST,
  WALLET_KIND
} from 'vaults-web-shared/proposal-in-the-wallet.js';

import { PAID, PAID_STATE, type ProposalRow, type RunLeg, STANDING } from './company-rows.js';
import { PROPOSAL_STANDING } from './proposal-standing-on-chain.js';
import { READ, type Read } from './reads.js';
import { amountOf, markOf, paidTo, type VendorRow } from './records-as-rows.js';

/** The wallet's name for a row's kind, read off the wallet's one list of kinds; none for a kind the wallet does not act on. */
export const walletKindOf = (row: ProposalRow): string | undefined => WALLET_KIND[row.kind];

/**
 * Whether Approve is offered: on a waiting proposal of a known kind with that kind's fields, and on an approved one-off
 * the chain shows unpaid, since paying does not close it. Never on one shown paid, or whose payment was not read.
 */
export const canApprove = (row: ProposalRow): boolean =>
  (row.status === 'open' ||
    (row.status === PROPOSAL_STANDING.approved && row.kind === 'transfer' && row.paidOnChain === false)) &&
  walletKindOf(row) !== undefined &&
  (row.kind === 'pay-key' || Object.keys(row.asks ?? {}).some((k) => k !== KIND_FIELD));

/** Whether Withdraw is offered: a company change or a one-off payment only to the seat whose signed filing raised it, a
 * payroll run to any seated signer, as the account lets any signer withdraw one before its payment window opens. */
export function canWithdraw(row: ProposalRow): boolean {
  if (NEVER_WITHDRAWN.has(row.kind) || WALLET_KIND[row.kind] === undefined) return false;
  if (row.kind === 'payroll') return row.status === 'open' || row.status === 'approved';
  if (row.status !== 'open') return false;
  return row.raisedByYou === true && (row.raiserNotBelieved ?? null) === null;
}

/** Whether Retry is offered on a leg: the chain shows people not paid, the page can name them, and the leg can no longer
 * pay them, its window closed by this device's clock or its proposal stopped. Never on a leg not read. */
export function canRetry(
  leg: Pick<RunLeg, 'proposal' | 'form' | 'paidOnChain' | 'unpaid' | 'amounts' | 'leaves' | 'closesAt'>,
  proposals: Read<readonly ProposalRow[]>,
  nowMs: number
): boolean {
  if (leg.proposal === null || leg.form === null || leg.paidOnChain === undefined || leg.paidOnChain === PAID_STATE.all)
    return false;
  if (
    leg.unpaid === undefined ||
    leg.unpaid.length === 0 ||
    leg.amounts === undefined ||
    leg.amounts.length !== leg.leaves?.length ||
    leg.closesAt === undefined
  )
    return false;
  const row = proposals.of === READ.read ? proposals.value.find((p) => p.id === leg.proposal) : undefined;
  return (
    row !== undefined &&
    (row.status === 'cancelled' ||
      row.status === 'blocked' ||
      row.status === 'expired' ||
      row.status === 'closed' ||
      BigInt(nowMs) >= leg.closesAt * 1000n)
  );
}

/** A vendor a one-off payment can be made to from the vendor list: active, with an address in their entry, and nothing this device holds against paying them. */
export interface PayableVendor {
  id: string;
  name: string;
  address: string;
}

/**
 * The vendors a payment can be made to now. One the wallet would refuse for a reason already known here is not listed.
 */
export function payableVendors(vendors: readonly VendorRow[]): readonly PayableVendor[] {
  return vendors.flatMap((v) =>
    v.standing === STANDING.active && v.notPayable === null && v.address !== null
      ? [{ id: v.id, name: v.name, address: v.address }]
      : []
  );
}

/** A single payment as the public-facts block reads a leg. Null when the address is not one the page can place as private
 * or public, so no screen says what such a payment makes public. */
export function oneOffLegOf(
  one: { vault: string; token: string; units: bigint; address: string; name: string },
  registry: AssetRegistry = assets
): RunLeg | null {
  const paid = paidTo(one.address);
  if (paid === PAID.notKnown) return null;
  return {
    code: one.token,
    asset: one.token,
    symbol: registry.find(one.token)?.symbol ?? null,
    paid,
    vault: one.vault,
    payees: 1,
    proposal: null,
    form: paid === PAID.privately ? RUN_FORM.shielded : RUN_FORM.unshielded,
    list: RUN_LIST.vendors,
    people: 1,
    total: one.units,
    pays: [{ name: one.name, address: one.address, amount: amountOf(one.units, one.token, paid, registry) }]
  };
}

/** A one-off payment waiting on a signer as a vault's page lists it: what it pays, to whom and why, with the approvals it has and needs, and the proposal row to approve or pay. */
export interface OneOffRow {
  id: string;
  amount: TokenAmount | null;
  /** The name it is shown under: the name it was raised with, else the address. */
  payee: string;
  /** The payment as the public-facts block reads it, `null` when the address is not one the page can place as private or public. */
  leg: RunLeg | null;
  reason: string;
  approvals: number;
  needed: number | null;
  proposal: ProposalRow;
}

/** The one-off payments of one vault waiting on a signer and carrying what they pay. A payee shows by the name it was
 * raised with, else by its address; the amount is null for a currency this app does not know. */
export function openOneOffsOf(
  proposals: readonly ProposalRow[],
  vault: string,
  registry: AssetRegistry = assets
): readonly OneOffRow[] {
  return proposals.flatMap((p) => {
    if (p.kind !== 'transfer' || !canApprove(p) || p.asks === undefined) return [];
    const { vault: from, token, amount, payee, payeeName, reason } = p.asks;
    if (typeof from !== 'string' || from.toLowerCase() !== vault.toLowerCase() || typeof payee !== 'string') return [];
    const units =
      typeof amount === 'bigint'
        ? amount
        : typeof amount === 'string' && /^[0-9]+$/u.test(amount)
          ? BigInt(amount)
          : null;
    return [
      {
        id: p.id,
        amount:
          units === null || typeof token !== 'string' ? null : amountOf(units, token, markOf(paidTo(payee)), registry),
        leg:
          units === null || typeof token !== 'string'
            ? null
            : oneOffLegOf(
                { vault: from, token, units, address: payee, name: typeof payeeName === 'string' ? payeeName : '' },
                registry
              ),
        payee: typeof payeeName === 'string' && payeeName !== '' ? payeeName : payee,
        reason: typeof reason === 'string' ? reason : '',
        approvals: p.approvals,
        needed: p.needed,
        proposal: p
      }
    ];
  });
}

/** Whether Pay is offered on a leg, or a retry made into one: only when the chain shows its proposal approved and the leg
 * not paid in full, both of them read. The wallet decides again, on the window and the chain, before it pays. */
export function canPay(
  leg: Pick<RunLeg, 'proposal' | 'form' | 'paidOnChain'>,
  proposals: Read<readonly ProposalRow[]>
): boolean {
  if (leg.proposal === null || leg.form === null || leg.paidOnChain === undefined || leg.paidOnChain === PAID_STATE.all)
    return false;
  return proposals.of === READ.read && proposals.value.some((p) => p.id === leg.proposal && p.status === 'approved');
}
