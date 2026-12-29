/** Whether a seat kept before its leaf was published was never taken and can no longer be, from what was just read of
 * it: its key would open a company and its money, so whatever is not known keeps it. */
import { GOVERNANCE_LIFE_SECONDS } from 'vaults-core/core/proposal-filing.js';
import type { Keyring } from 'vaults-web-shared/keyring-blob.js';

import type { SeatAt } from './seat-at.js';

const DAY_MS = 86_400_000;
/** How long a seat is kept past its offer's end: a proposal raised as the offer ends may seat it for as long as the
 * account keeps a governance proposal open, and a day more is left for clocks that disagree. */
const KEPT_PAST_ITS_OFFER_MS = GOVERNANCE_LIFE_SECONDS * 1000 + DAY_MS;

/** What was read of a kept seat, all of it for this one judgement. */
export interface SeatLookedFor {
  /** The seat the wallet's words make at the kept seat's number and scope. */
  readonly made: SeatAt;
  /** The time of a block, in milliseconds, read before the two below. */
  readonly blockTime: number;
  /** Every seat the account holds. */
  readonly seats: readonly string[];
  /** The leaf the invitation's proposal seated: null where it seated none, undefined where that was not answered. */
  readonly took: string | null | undefined;
}

/** What was read of each kept seat, by the key it is kept under. */
export type SeatsLookedFor = ReadonlyMap<string, SeatLookedFor>;

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Whether the seat kept under `key` is one the wallet's words make again, and no seat saved or set aside has its key. */
export const madeAgain = (k: Keyring, key: string, made: SeatAt): boolean => {
  const kept = k.pendingSeats?.[key];
  if (kept === undefined || kept.seat !== made.n) return false;
  const saved = [...Object.values(k.accounts), ...Object.values(k.formerSeats ?? {})];
  return (
    same(key, made.signingPublicKey) &&
    same(kept.signingSecret, made.signingSecret) &&
    same(kept.wrappingSecret, made.wrappingSecret) &&
    same(kept.blinding, made.blinding) &&
    same(kept.scope, made.scope) &&
    !saved.some((s) => same(s.signingSecret, made.signingSecret))
  );
};

/** Whether any block that could still seat the seat kept under `key` has passed, by a block's time and by this device's
 * own clock: a time told wrongly by either lets nothing go alone. */
export const pastItsOffer = (k: Keyring, key: string, blockTime: number): boolean => {
  const ends = k.pendingSeats?.[key]?.joining?.expiresAt;
  return ends !== undefined && Math.min(blockTime, Date.now()) > ends + KEPT_PAST_ITS_OFFER_MS;
};

/** Whether the seat kept under `key` was never taken and never can be. An account always holds a seat, so a read that
 * shows none is no answer. */
export const neverTaken = (k: Keyring, key: string, { made, blockTime, seats, took }: SeatLookedFor): boolean =>
  madeAgain(k, key, made) &&
  pastItsOffer(k, key, blockTime) &&
  seats.length > 0 &&
  !seats.some((leaf) => same(leaf, made.leaf) || same(leaf, made.leafAtAll)) &&
  took === null;
