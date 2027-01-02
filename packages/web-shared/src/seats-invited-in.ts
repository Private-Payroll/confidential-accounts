/**
 * The seat each invitation's proposal took, read on a device from the account's own history: the leaf each `seatInvited`
 * call put in. A seating this device cannot read, or tell from another, is refused rather than read as no seat.
 */
import { appliedAtAll } from 'vaults-core/midnight/account-calls-read.js';
import type { ContractHistoryEntry } from 'vaults-core/midnight/contract-history.js';
import { HEX64 } from 'vaults-core/midnight/directory-change-shape.js';

import { callsOnTheAccountIn, type GovernedCallDeps } from './governed-call-builder.js';
import { SeatingRefusedOnTheChain, TWO_SEATINGS, UNREAD_SEATING } from './seat-not-read-on-the-chain.js';

/** One seating the account's history shows: the proposal a `seatInvited` call closed and the one leaf it seated. */
export interface Seating {
  readonly proposal: string;
  readonly leaf: string;
}

type HistoryStep = {
  readonly kind: string;
  readonly transaction: string;
  readonly entryPoint?: string;
  readonly succeeded: boolean;
  readonly parts?: ContractHistoryEntry['parts'];
  readonly raw?: Uint8Array;
};

/**
 * Every seating in the account's history, oldest first, read from each `seatInvited` call's own operations.
 * @throws SeatingRefusedOnTheChain for good when a call that applied does not read as one seating: a seat this device
 *   cannot read must not read as no seat
 */
export function seatingsIn(
  deps: Pick<GovernedCallDeps, 'accountLedger' | 'runtimeState'> & Partial<Pick<GovernedCallDeps, 'ledger'>>,
  steps: readonly HistoryStep[],
  account: string
): readonly Seating[] {
  if (deps.accountLedger === undefined) {
    throw new Error(
      "this device was not given the account's reader, so which seat each invitation took was not read. Reload the page"
    );
  }
  const seatings: Seating[] = [];
  const read = new Set<string>();
  for (const step of steps) {
    if (step.kind !== 'call' || !appliedAtAll(step) || read.has(step.transaction)) continue;
    if (step.raw === undefined) {
      if (step.entryPoint === 'seatInvited') {
        throw new Error(
          'a seat taken on the account was served without its transaction, so which invitation it answered was not read. Read again'
        );
      }
      continue;
    }
    read.add(step.transaction);
    const calls = callsOnTheAccountIn(deps, step.raw, account, step.parts).filter(
      (c) => c.entryPoint === 'seatInvited'
    );
    if (step.entryPoint === 'seatInvited' && calls.length === 0) throw new SeatingRefusedOnTheChain(UNREAD_SEATING);
    for (const c of calls) {
      /* One whose seating part did not apply, or is not shown to have, seated nobody. */
      if (c.cutShort === true && c.seated.size === 0) continue;
      if (c.closed.size !== 1 || c.seated.size !== 1) throw new SeatingRefusedOnTheChain(UNREAD_SEATING);
      seatings.push({ proposal: [...c.closed][0]!, leaf: [...c.seated][0]! });
    }
  }
  return seatings;
}

/**
 * The leaf each proposal asked about seated among `seatings`, by its identity in lower case, null for one none closed.
 * @throws SeatingRefusedOnTheChain for good when two seatings closed one proposal, which must not read as either
 * @throws Error for an identity that is not thirty-two bytes
 */
export function seatsInvitedIn(
  seatings: readonly Seating[],
  proposals: readonly string[]
): ReadonlyMap<string, string | null> {
  const out = new Map<string, string | null>();
  for (const asked of proposals) {
    const hex = String(asked).toLowerCase();
    if (!HEX64.test(hex))
      throw new Error("an invitation's proposal was asked about by an identity that is not thirty-two bytes");
    const taken = seatings.filter((x) => x.proposal === hex);
    if (taken.length > 1) throw new SeatingRefusedOnTheChain(TWO_SEATINGS);
    out.set(hex, taken.length === 0 ? null : taken[0]!.leaf);
  }
  return out;
}
