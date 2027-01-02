/** Where a deposit got to and why one was not made, by name: loads nothing, so the wallet that tells them and the page that
 * words them share it. */

/**
 * Where a deposit is. The action tells the page this before each part that can stop, so a deposit cut off in the middle
 * has already said how far it got.
 */
export const DEPOSIT_STATE = {
  /** Nothing of it left this wallet, or the network never took it: no money moved. */
  notSent: 'not-sent',
  notYetSeen: 'not-yet-seen',
  refused: 'refused',
  landed: 'landed',
  landedNotRecorded: 'landed-not-recorded',
  recorded: 'recorded',
  notYetSpendable: 'not-yet-spendable'
} as const;

/**
 * What the vault does now, read again after the chain refused a deposit into it: it takes deposits, it is retired and
 * takes none, or this is not known.
 */
export const AFTER_REFUSAL = {
  takesDeposits: 'refused-takes-deposits',
  retired: 'refused-retired',
  notKnown: 'refused-not-known'
} as const;
export type AfterRefusal = (typeof AFTER_REFUSAL)[keyof typeof AFTER_REFUSAL];

/** Why a deposit was not made or its fee not paid from here, where the page has words of its own for it. */
export const DEPOSIT_STOP = {
  notMade: 'not-made',
  notEnough: 'not-enough',
  noOneCoin: 'no-one-coin',
  declined: 'declined',
  tooLittleDust: 'too-little-dust',
  justUsed: 'just-used',
  notPaid: 'not-paid'
} as const;
export type DepositStop = (typeof DEPOSIT_STOP)[keyof typeof DEPOSIT_STOP];
