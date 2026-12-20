/** The pay keys a wallet reads off a chain that holds `keys`, oldest first, as the account itself writes each epoch. */
import type { Hex } from '../core/crypto.js';
import { payKeyCommitmentOf, payKeyLinkOf } from '../midnight/pay-key-commitment.js';

const NO_LINK = '00'.repeat(32);

/** Each epoch's commitment and its link to the key before, and the wraps sealed to the seat asking. */
export const payKeysReadOff = (keys: readonly Hex[], wraps: readonly string[] = []) => ({
  payKeyCommitments: keys.map(payKeyCommitmentOf),
  payKeyLinks: keys.map((key, e): string => (e === 0 ? NO_LINK : payKeyLinkOf(keys[e - 1]!, key))),
  payKeyWraps: [...wraps]
});
