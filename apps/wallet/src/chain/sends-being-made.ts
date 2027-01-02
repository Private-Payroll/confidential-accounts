/**
 * The payments this page is making, from Confirm until the chain is asked about them, and those that stopped after
 * their screen was left.
 */
import type { SendState } from './send.js';
import { type Payment, type SendDraft, SendRefused } from './send-record.js';

type StoppedSend = Extract<SendState, { name: 'refused' }>;

/** One payment that stopped after its screen was left, told until the person has seen it. */
export interface StoppedUnseen {
  readonly id: number;
  readonly payment: Pick<SendDraft, 'recipientBech32' | 'stars'>;
  readonly why: StoppedSend;
}

interface BeingMade {
  readonly id: number;
  readonly walletId: string;
  readonly payment: Payment;
  readonly why: StoppedSend | null;
}

let made: readonly BeingMade[] = [];
/** What each wallet's card draws: the same list for as long as nothing changed. */
let stopped = new Map<string, readonly StoppedUnseen[]>();
let last = 0;
const listeners = new Set<() => void>();

const NONE: readonly StoppedUnseen[] = [];

const changed = (next: readonly BeingMade[]): void => {
  made = next;
  const unseen = new Map<string, StoppedUnseen[]>();
  for (const { id, walletId, payment, why } of made)
    if (why !== null) unseen.set(walletId, [...(unseen.get(walletId) ?? []), { id, payment, why }]);
  stopped = unseen;
  for (const heard of listeners) heard();
};

const without = (id: number): readonly BeingMade[] => made.filter((one) => one.id !== id);

/**
 * Notes a payment the person confirmed.
 *
 * @returns `stopped` once it stopped with nobody looking, and `over` once it needs no note any more.
 */
export function beingMade(
  walletId: string,
  payment: Payment
): { readonly stopped: (why: StoppedSend) => void; readonly over: () => void } {
  last += 1;
  const id = last;
  changed([...made, { id, walletId, payment, why: null }]);
  return {
    stopped: (why) => changed([...without(id), { id, walletId, payment, why }]),
    over: () => changed(without(id))
  };
}

/** @throws SendRefused while this page is making the same payment, which has no record of its own yet. */
export function refusedBesideItsLike(walletId: string, { recipientBech32, stars }: Payment): void {
  const same = made.some(
    ({ why, payment, ...one }) =>
      why === null &&
      one.walletId === walletId &&
      payment.recipientBech32 === recipientBech32 &&
      payment.stars === stars
  );
  if (same) throw new SendRefused('on-its-way');
}

/** Whether this page is making any payment of a wallet: from Confirm until the chain is asked about it. */
export const isMakingOne = (walletId: string): boolean =>
  made.some((one) => one.why === null && one.walletId === walletId);

export const stoppedUnseen = (walletId: string): readonly StoppedUnseen[] => stopped.get(walletId) ?? NONE;

/** The person has seen how it ended. */
export const seenStopped = (id: number): void => changed(without(id));

/** Hears each change, until what it returns is called. */
export function followSendsBeingMade(heard: () => void): () => void {
  listeners.add(heard);
  return () => {
    listeners.delete(heard);
  };
}
