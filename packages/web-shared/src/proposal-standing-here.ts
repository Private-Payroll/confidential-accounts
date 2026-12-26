/** Where a proposal stands on the chain, and how the chain closed it, read here. */

import { PROPOSAL_CLOSING_CIRCUITS } from 'vaults-core/midnight/account-calls-read.js';

import type { CompanyRecordsHere } from './run-rebuilt-here.js';

/** The calls that close a round without carrying it out: withdrawing it, and closing one nothing can carry any longer. */
const CLOSED_UNPAID = new Set(['cancel', 'closeDeadProposal']);

/**
 * How the chain closed a proposal from its closing calls: `expired` when nothing could carry it out any longer, `closed`
 * when none was read, they were a mix or one is not known, since then it cannot be told whether it was carried out.
 */
export type ClosedAs = 'executed' | 'cancelled' | 'expired' | 'closed';

export function closedAs(closedBy: readonly string[]): ClosedAs {
  if (closedBy.length === 0 || !closedBy.every((c) => PROPOSAL_CLOSING_CIRCUITS.includes(c))) return 'closed';
  if (closedBy.every((c) => c === 'cancel')) return 'cancelled';
  if (closedBy.every((c) => c === 'closeDeadProposal')) return 'expired';
  return closedBy.some((c) => CLOSED_UNPAID.has(c)) ? 'closed' : 'executed';
}

/** The account's circuits that pay an approved run: the last payment they make closes its proposal. */
const PAYING_CIRCUITS: ReadonlySet<string> = new Set(['recordBatchFromVault', 'recordPaymentFromVault']);

/**
 * How the chain closed a proposal that pays: paid whole, over (null) when every call that may have closed it is one that
 * pays nobody, or unsaid. A run that is over may have paid some of its people before it was closed.
 */
export const closedAsPaid = (closedBy: readonly string[]): 'paid' | 'closed-unsaid' | null => {
  if (closedBy.length === 0 || !closedBy.every((c) => PROPOSAL_CLOSING_CIRCUITS.includes(c))) return 'closed-unsaid';
  if (closedBy.every((c) => PAYING_CIRCUITS.has(c))) return 'paid';
  return closedBy.some((c) => PAYING_CIRCUITS.has(c)) ? 'closed-unsaid' : null;
};

/** A closed proposal's status: `executed` when it was carried out, and `cancelled` however else it closed (`closedAs`). */
export const statusOfAClose = (closedBy: readonly string[]): 'executed' | 'cancelled' =>
  closedAs(closedBy) === 'executed' ? 'executed' : 'cancelled';

/** Where a proposal stands as the chain says it does (`standingOnChainHere`). */
interface StandingOnChain {
  readonly status: 'open' | 'executed' | 'cancelled';
  readonly approvalCount: number;
  readonly raisedAt?: string;
  readonly txRef?: string;
  readonly approvedHere?: boolean;
  readonly outrun?: true;
  /** A governance proposal the chain may hold past its deadline by this device's clock, so never carried out. */
  readonly expired?: true;
}

/**
 * Where each proposal stands as the chain says, never the service's fields: one never held reads `open`, since its proof
 * may still be sent. Refused, saying what resolves it, when the page cannot read the chain.
 */
export async function standingOnChainHere<
  P extends {
    readonly id: string;
    readonly chainId: string;
    readonly status: string;
    readonly approvalCount?: number;
    readonly raisedAt?: string;
    readonly txRef?: string;
    readonly executedAt?: string;
    readonly approvedHere?: boolean;
    readonly outrun?: true;
    readonly expired?: true;
  }
>(
  records: Pick<CompanyRecordsHere, 'roundsOnChain'>,
  proposals: readonly P[]
): Promise<(Omit<P, keyof StandingOnChain | 'executedAt'> & StandingOnChain)[]> {
  if (proposals.length === 0) return [];
  if (records.roundsOnChain === undefined) {
    throw new Error(
      "this page cannot read where the company's proposals stand on the chain, so it decides nothing from them. " +
        'Reload the page to get the current version'
    );
  }
  const rounds = await records.roundsOnChain([...new Set(proposals.map((p) => String(p.chainId).toLowerCase()))]);
  return proposals.map((p) => {
    const r = rounds[String(p.chainId).toLowerCase()];
    if (r === undefined) {
      throw new Error(
        `where proposal ${p.id} stands on the chain was not read, so nothing is decided from it. Reload the page`
      );
    }
    const {
      raisedAt: _r,
      txRef: _t,
      executedAt: _e,
      approvedHere: _a,
      outrun: _o,
      expired: _x,
      status: _s,
      approvalCount: _c,
      ...rest
    } = p;
    const status = r.held !== 'closed' ? 'open' : statusOfAClose(r.closedBy ?? []);
    return {
      ...rest,
      status,
      approvalCount: r.approvals,
      ...(r.raisedAt === undefined ? {} : { raisedAt: new Date(r.raisedAt).toISOString() }),
      ...(r.txRef === undefined ? {} : { txRef: r.txRef }),
      ...(r.approvedHere === undefined ? {} : { approvedHere: r.approvedHere }),
      ...(r.held !== 'closed' && r.outrun === true ? { outrun: true as const } : {}),
      ...(r.held !== 'closed' && r.expired === true ? { expired: true as const } : {})
    };
  });
}
