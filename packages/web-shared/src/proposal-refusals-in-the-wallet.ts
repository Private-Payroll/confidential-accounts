/* The reasons the page gives for why the wallet stopped an act on a proposal, a payment or a run it was asked to raise. */

/** The two acts the page asks of the wallet on a proposal, by the names the wallet registers them under. */
export const PROPOSAL_ACT = { approve: 'approve-proposal', withdraw: 'withdraw-proposal' } as const;
export type ProposalAct = (typeof PROPOSAL_ACT)[keyof typeof PROPOSAL_ACT];

/** Why the wallet stopped an act on a proposal, as a page names it. */
export const PROPOSAL_WHY = {
  seat: 'seat',
  notAProposal: 'not-a-proposal',
  notApproved: 'not-approved',
  alreadyCounted: 'already-counted',
  carriedOut: 'carried-out',
  withdrawn: 'withdrawn',
  mayBeSent: 'may-be-sent',
  notAsShown: 'not-as-shown',
  oneOffHeld: 'one-off-held',
  notWithdrawn: 'not-withdrawn',
  closed: 'closed',
  notRaised: 'not-raised',
  outrun: 'outrun',
  stopped: 'stopped',
  other: 'other'
} as const;
export type ProposalWhy = (typeof PROPOSAL_WHY)[keyof typeof PROPOSAL_WHY];
const WHY = PROPOSAL_WHY;

/** The wallet's act that pays an approved run's leg from its vault: its own reasons for stopping are listed beside the proposal acts'. */
export const PAY_RUN = 'pay-run';

/** Why paying a leg stopped, beyond the reasons it shares with the proposal acts: each is a code the wallet's pay-run act answers with. */
export const PAY_RUN_WHY = {
  notOpenYet: 'not-open-yet',
  windowClosed: 'window-closed',
  stopped: 'pay-stopped',
  stoppedUnseen: 'pay-stopped-unseen',
  stoppedNoKey: 'pay-stopped-no-key',
  notPaid: 'not-paid',
  notProved: 'not-proved',
  notAsBuilt: 'payment-not-as-built',
  notPayable: 'not-payable'
} as const;
export type PayRunWhy = ProposalWhy | (typeof PAY_RUN_WHY)[keyof typeof PAY_RUN_WHY];

/** The wallet's refusals of either act that say this device cannot act for the company. */
const SEAT = ['not-a-company', 'no-saved-keys', 'no-seat', 'seat-not-held', 'not-on-chain', 'roster-not-opened'];

const PROPOSAL_WHYS: readonly ProposalWhy[] = Object.values(PROPOSAL_WHY);
const PAY_RUN_WHYS: readonly PayRunWhy[] = [...PROPOSAL_WHYS, ...Object.values(PAY_RUN_WHY)];

const byReason = <W extends string>(
  whys: readonly W[],
  groups: Readonly<Partial<Record<W, readonly string[]>>>
): Readonly<Record<string, W>> =>
  Object.fromEntries(whys.flatMap((why) => (groups[why] ?? []).map((c): [string, W] => [c, why])));

/** Each act's refusal codes to the page's reason, whether the wallet refused under the act or the proposal's kind. Only `may-be-sent` says part of it went. */
const REFUSED: Readonly<Record<ProposalAct, Readonly<Record<string, ProposalWhy>>>> & {
  readonly [PAY_RUN]: Readonly<Record<string, PayRunWhy>>;
} = {
  [PROPOSAL_ACT.approve]: byReason(PROPOSAL_WHYS, {
    [WHY.seat]: SEAT,
    [WHY.notAProposal]: [
      'not-a-proposal',
      'not-a-run',
      'not-a-threshold',
      'not-a-removal',
      'not-a-policy',
      'not-a-bar',
      'not-a-vault',
      'not-a-one-off',
      'not-a-payment',
      'not-a-currency',
      'not-a-known-currency',
      'nothing',
      'payee'
    ],
    [WHY.notAsShown]: ['not-as-shown'],
    [WHY.notApproved]: ['not-approved', 'refused', 'not-found', 'cannot-show', 'not-read'],
    [WHY.alreadyCounted]: ['already-counted', 'run-already-counted'],
    [WHY.carriedOut]: ['carried-out'],
    [WHY.closed]: ['closed', 'run-closed', 'run-paid', 'run-over', 'paid', 'expired', 'unsaid'],
    [WHY.withdrawn]: ['withdrawn'],
    [WHY.notRaised]: ['not-raised', 'run-not-raised'],
    [WHY.outrun]: ['outrun'],
    [WHY.mayBeSent]: [
      'may-be-sent',
      'approval-may-be-sent',
      'raise-may-be-sent',
      'charge-may-be-sent',
      'raise-not-seen',
      'not-carried',
      'not-charged',
      'charge-not-seen',
      'not-paid',
      'not-proved',
      'payment-not-seen',
      'payment-not-recorded',
      'payment-on-its-way'
    ]
  }),
  [PROPOSAL_ACT.withdraw]: byReason(PROPOSAL_WHYS, {
    [WHY.seat]: SEAT,
    [WHY.notAProposal]: ['not-a-proposal'],
    [WHY.notAsShown]: ['not-as-shown'],
    [WHY.oneOffHeld]: ['one-off-held'],
    [WHY.closed]: ['closed'],
    [WHY.notWithdrawn]: [
      'not-withdrawn',
      'started',
      'started-charged',
      'started-may-be-paid',
      'clock-ahead',
      'sent-not-yet-seen',
      'filed-by-another',
      'not-raised-here',
      'raiser-not-read',
      'chain-time-not-read',
      'may-still-land',
      'retirement-filed',
      'never-adopt-vault',
      'never-pay-key',
      'never-recovery',
      'never-vault-secret'
    ],
    [WHY.mayBeSent]: ['may-be-sent']
  }),
  [PAY_RUN]: byReason(PAY_RUN_WHYS, {
    [WHY.seat]: SEAT,
    [WHY.notAProposal]: ['not-a-run'],
    [WHY.notAsShown]: ['not-as-shown'],
    [WHY.notRaised]: ['not-raised'],
    [WHY.closed]: ['closed'],
    [WHY.withdrawn]: ['withdrawn'],
    [PAY_RUN_WHY.notOpenYet]: ['not-open-yet'],
    [PAY_RUN_WHY.windowClosed]: ['window-closed'],
    [PAY_RUN_WHY.notPayable]: ['not-payable'],
    [PAY_RUN_WHY.stopped]: ['stopped'],
    [PAY_RUN_WHY.stoppedUnseen]: ['stopped-unseen'],
    [PAY_RUN_WHY.stoppedNoKey]: ['stopped-no-key'],
    [PAY_RUN_WHY.notAsBuilt]: ['payment-not-as-built'],
    [PAY_RUN_WHY.notPaid]: ['not-paid', 'not-charged'],
    [PAY_RUN_WHY.notProved]: ['not-proved'],
    [WHY.mayBeSent]: [
      'may-be-sent',
      'charge-not-seen',
      'payment-not-seen',
      'payment-not-recorded',
      'payment-on-its-way'
    ]
  })
};

const KEY = /^act\.[a-z-]+\.why\.([a-z-]+)$/u;

/** The reason the wallet stopped an act for (the key of its words, `refused`), as a page names it: none is `stopped`, and a code the act does not name is `other`. */
export function proposalWhyOf(act: ProposalAct, refused: string | undefined): ProposalWhy {
  if (refused === undefined) return WHY.stopped;
  const code = KEY.exec(refused)?.[1];
  return code !== undefined && Object.prototype.hasOwnProperty.call(REFUSED[act], code)
    ? REFUSED[act][code]!
    : WHY.other;
}

/** Whether the wallet says part of the act may already have gone, so that pressing the same button again is how to carry on. */
export const partlySent = (why: ProposalWhy): boolean => why === WHY.mayBeSent;

/** The reason a stop of the pay-run act came to, from the code the wallet gave: `stopped` where it gave none, `other` for one not listed. */
export function payRunWhyOf(refused: string | undefined): PayRunWhy {
  if (refused === undefined) return WHY.stopped;
  const code = KEY.exec(refused)?.[1];
  return code !== undefined && Object.prototype.hasOwnProperty.call(REFUSED[PAY_RUN], code)
    ? REFUSED[PAY_RUN][code]!
    : WHY.other;
}

/** Whether a stop of the pay-run act may have paid some people or left a payment landing, so that paying again carries on and pays nobody twice. */
export const payRunPartlyPaid = (why: PayRunWhy): boolean =>
  why === WHY.mayBeSent ||
  why === PAY_RUN_WHY.stopped ||
  why === PAY_RUN_WHY.stoppedUnseen ||
  why === PAY_RUN_WHY.stoppedNoKey ||
  why === PAY_RUN_WHY.notAsBuilt;

/** Why the wallet stopped a run it was asked to raise, as a page names it. */
export const RAISE_RUN_WHY = {
  seat: 'seat',
  notARun: 'not-a-run',
  paymentTime: 'window',
  notAsShown: 'not-as-shown',
  notRaised: 'not-raised',
  mayBeSent: 'may-be-sent',
  stopped: 'stopped',
  other: 'other'
} as const;
export type RaiseRunWhy = (typeof RAISE_RUN_WHY)[keyof typeof RAISE_RUN_WHY];

const RAISE_RUN_REFUSED: Readonly<Record<string, RaiseRunWhy>> = {
  ...Object.fromEntries(SEAT.map((c) => [c, RAISE_RUN_WHY.seat])),
  'not-a-run': RAISE_RUN_WHY.notARun,
  'no-window': RAISE_RUN_WHY.paymentTime,
  'window-open': RAISE_RUN_WHY.paymentTime,
  'not-as-shown': RAISE_RUN_WHY.notAsShown,
  'not-raised': RAISE_RUN_WHY.notRaised,
  'raise-may-be-sent': RAISE_RUN_WHY.mayBeSent
};

/** The page's word for why the wallet stopped a run it was asked to raise; a stop the wallet gave no reason for is `stopped`, one it gave an unknown reason for is `other`. */
export function raiseRunWhyOf(refused: string | undefined): RaiseRunWhy {
  if (refused === undefined) return RAISE_RUN_WHY.stopped;
  const code = KEY.exec(refused)?.[1];
  return code !== undefined && Object.prototype.hasOwnProperty.call(RAISE_RUN_REFUSED, code)
    ? RAISE_RUN_REFUSED[code]!
    : RAISE_RUN_WHY.other;
}
