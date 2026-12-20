/** When a proposal the company's account holds is past its time, read from a device clock that may run ahead of the chain. */
import type { Ledger, Proposal } from '../../contracts/managed/contract/index.js';
import { type Hex, toHex } from '../core/crypto.js';
import { CLOCK_AHEAD_SECONDS } from '../core/proposal-filing.js';
import { PROPOSAL_KIND } from './account-constants.js';

type Timed = Pick<Proposal, 'kind' | 'window' | 'deadline'>;
type Raised = Pick<Proposal, 'kind' | 'removals'>;

const MARGIN = BigInt(CLOCK_AHEAD_SECONDS);

/** Whether the chain's time is past `chainSeconds` even if this device's clock runs ahead by the margin. */
export const surelyPast = (chainSeconds: bigint, nowSeconds: bigint): boolean => nowSeconds - MARGIN >= chainSeconds;

/** Whether the chain's time may be past `chainSeconds` if this device's clock runs behind by the margin. */
export const mayBePast = (chainSeconds: bigint, nowSeconds: bigint): boolean => nowSeconds + MARGIN >= chainSeconds;

/** The chain time, in seconds, from which the account lets anyone close `record`: a run's window end, else its deadline. */
export const timeEndsOf = (record: Timed): bigint =>
  record.kind === PROPOSAL_KIND.run ? record.window.closesAt : record.deadline;

/** Whether the chain surely holds `record` past its time at `nowSeconds`, so a close built now is not refused as early. */
export const surelyPastItsTime = (record: Timed, nowSeconds: bigint): boolean =>
  surelyPast(timeEndsOf(record), nowSeconds);

/** Whether the chain may already hold `record` past its time at `nowSeconds`, so an approval or carry proved now may be refused. */
export const mayBePastItsTime = (record: Timed, nowSeconds: bigint): boolean =>
  mayBePast(timeEndsOf(record), nowSeconds);

/** Whether `record` is a governance proposal the chain may already hold past its deadline, which it never carries out. */
export const governanceMayBePastDeadline = (record: Timed, nowSeconds: bigint): boolean =>
  record.kind === PROPOSAL_KIND.governance && mayBePastItsTime(record, nowSeconds);

/** Whether `record` is a governance proposal raised before a removal the account has counted since, which it never carries out. */
export const voidedByARemoval = (record: Raised, removalsNow: bigint): boolean =>
  record.kind === PROPOSAL_KIND.governance && record.removals < removalsNow;

/** Every run the account holds open that is surely past its window, which any device may close. */
export const runsPastTheirTime = (fields: Pick<Ledger, 'proposals'>, nowSeconds: bigint): Hex[] =>
  [...fields.proposals]
    .filter(([, record]) => record.kind === PROPOSAL_KIND.run && surelyPastItsTime(record, nowSeconds))
    .map(([id]) => toHex(id));
