/**
 * The wallet that pays fees, handed to the server by whoever already holds it: a server never acquires one by starting.
 * It holds a live object its caller built, once; no setting or file names one here.
 */
import type { FeePayer } from 'vaults-core/midnight/ledger.js';

/** The wallet this process pays fees with. */
export interface FundedParties {
  readonly sponsor: FeePayer;
}

let handed: FundedParties | null = null;

/**
 * Hands in the wallet that pays, before the server loads.
 *
 * @throws when none is given, or one was handed in already.
 */
export function handInFundedParties(parties: FundedParties): void {
  if (!parties.sponsor) throw new Error('no wallet that pays was handed in, so nothing is held.');
  if (handed) {
    throw new Error(
      'a wallet that pays has already been handed to this process. A second one would sit beside a ledger already ' +
        'built over the first, so the wallet that pays and the one this process reports would disagree. Nothing was ' +
        'replaced.'
    );
  }
  handed = parties;
}

/** What was handed in, or `null`, which is every process started the ordinary way. */
export function handedInFundedParties(): FundedParties | null {
  return handed;
}
