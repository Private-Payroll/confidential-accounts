/** The company's pay key against the account's commitment to it, with the contract's own circuits; apart from
 * `run-keys.ts`, so code that only derives nonces and seeds loads no contract. */
import { type Ledger, pureCircuits } from '../../contracts/managed/contract/index.js';
import { fromHex, type Hex, toHex } from '../core/crypto.js';
import type { PayKeyLinks } from './pay-key-epochs.js';

/** The commitment every device checks a pay key against: the contract's own `payKeyCommitmentOf`. */
export const payKeyCommitmentOf = (key: Hex): Hex => toHex(pureCircuits.payKeyCommitmentOf(fromHex(key)));

/** The account's newest pay-key epoch, or null on a state with no epoch written. */
export const newestPayKeyEpochIn = (fields: Pick<Ledger, 'payKeyEpochs'>): bigint | null => {
  const epochs = fields.payKeyEpochs.size();
  return epochs === 0n ? null : epochs - 1n;
};

/** The link to the pay key `earlier` that `key` opens, as the account keeps it beside the epoch of `key`. */
export const payKeyLinkOf = (earlier: Hex, key: Hex): Hex =>
  toHex(pureCircuits.sealedEarlierOf(fromHex(earlier), fromHex(key)));

/** The pay key a link opens under `key`; whether it is the one meant is the caller's check, by its commitment. */
export const payKeyLinkedFrom = (link: Hex, key: Hex): Hex =>
  toHex(pureCircuits.earlierSecretOf(fromHex(link), fromHex(key)));

/** The account's pay-key commitment and link, run here where the contract is loaded, answered as a worker answers them. */
export const payKeyCircuitsHere = {
  commitmentOf: async (key: Hex): Promise<Hex> => payKeyCommitmentOf(key),
  linkedFrom: async (link: Hex, key: Hex): Promise<Hex> => payKeyLinkedFrom(link, key)
};

/** The account's own circuits a pay key's link is opened and its commitment made with. */
export const accountPayKeyLinks: PayKeyLinks = pureCircuits;
