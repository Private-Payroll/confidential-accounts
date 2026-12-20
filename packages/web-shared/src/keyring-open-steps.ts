import type { NotAskedWhy } from 'midnight-identity/profile/channel';

import { WalletClosed } from './wallet-sign-in.js';

/** The steps the page takes to open the saved keys, in order, as the console report names them. */
export const OPEN_STEP = {
  naming: 'naming the company',
  signedIn: 'checking you are signed in',
  savedKeys: 'reading your saved keys from the service',
  savedKeysOlder: 'checking your saved keys',
  companies: 'reading the companies you belong to',
  asking: 'asking the wallet',
  answered: 'taking in what the wallet gave'
} as const;
export type OpenStep = (typeof OPEN_STEP)[keyof typeof OPEN_STEP];

/** What the window is told for a stop at each step before the ask; the wallet says it in its own words. */
export const NOT_ASKED_AT: Readonly<Record<OpenStep, NotAskedWhy>> = {
  [OPEN_STEP.naming]: 'ask-not-built',
  [OPEN_STEP.signedIn]: 'signed-out',
  [OPEN_STEP.savedKeys]: 'saved-keys-unread',
  [OPEN_STEP.savedKeysOlder]: 'saved-keys-older',
  [OPEN_STEP.companies]: 'ask-not-built',
  [OPEN_STEP.asking]: 'ask-not-built',
  [OPEN_STEP.answered]: 'ask-not-built'
};

/** An error's kind, for the console report: its class, and for a wallet window that ended, how. Never its message. */
export const kindOf = (e: unknown): string => {
  if (e instanceof WalletClosed) return `WalletClosed ${e.refusal.of}`;
  if (e instanceof Error)
    return e.constructor.name !== '' && e.constructor.name !== 'Error' ? e.constructor.name : e.name;
  return typeof e;
};
