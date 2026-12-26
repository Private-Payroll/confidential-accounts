/** A transaction finished as its owner's wallet finishes one, for the tests of the fee added to it. */
import type * as L from '@midnightntwrk/ledger-v9';
import { aProvenPut } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';

type Bound = L.Transaction<L.SignatureEnabled, L.Proof, L.Binding>;

/** One proven call bound as its owner's wallet binds it, landing until `landsBy`. */
export const finishedUntil = (landsBy: Date): Bound => {
  const proven = aProvenPut();
  const intents = new Map(
    [...(proven.intents ?? [])].map(([segment, intent]) => {
      intent.ttl = landsBy;
      return [segment, intent] as const;
    })
  );
  proven.intents = intents;
  return proven.bind();
};

/** An hour from now, in whole seconds as the ledger keeps a deadline. */
export const inAnHour = (): Date => new Date(Math.floor((Date.now() + 60 * 60_000) / 1000) * 1000);
