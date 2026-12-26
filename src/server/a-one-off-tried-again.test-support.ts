/** One-off payments raised by one seat of the test company, by windows opened afresh, for the tests of trying one again. */
import { type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { type OneOffAsked, type OneOffRaiseDoors } from 'vaults-web-shared/one-off-raised-here.js';
import { type OneOffRaisedHere } from 'vaults-web-shared/one-off-under-way.js';
import { theWalletSends } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import { inFlightInMemory } from 'vaults-web-shared/vault-operation.test-support.js';

import { readCompany } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  CY,
  KEY,
  oneOffRaiseDoorsOf,
  takenByTheChain,
  VAULT
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

aCompanyWhoseSignersChange();

export const NOW = BigInt(Math.floor(Date.now() / 1000));
export const DAY_MS = 86_400_000;
export const asked = (reason: string, o: Partial<OneOffAsked> = {}): OneOffAsked & { viewingKey: typeof KEY } => ({
  vault: VAULT,
  asset: TEST_TOKEN,
  amount: 1_200n,
  form: 'private',
  payee: { ref: null, name: 'Acme', address: payeeFor('a7'.repeat(32), 'undeployed').bech32, network: 'undeployed' },
  reason,
  opensAt: NOW - 60n,
  closesAt: NOW + 6n * 86_400n,
  viewingKey: KEY,
  ...o
});
/** The proposals this seat has written down with the company's service. */
export const written = async (): Promise<readonly string[]> =>
  (await readCompany((r) => r.listProposals()))
    .filter((p) => p.filedBy?.publicKey === signingPublicKeyOf(CY.signingSecret as Hex))
    .map((p) => p.id);
/** A page opened afresh, whose wallet sends as `send` does; each call it hands over is named in `sent`. */
export const afresh = (send: OneOffRaiseDoors['handOver']['toChain'], over: Partial<OneOffRaiseDoors> = {}) => {
  const sent: string[] = [];
  const doors: OneOffRaiseDoors = {
    ...oneOffRaiseDoorsOf(CY),
    handOver: theWalletSends(async (tx, call) => {
      sent.push(call.circuit);
      await send?.(tx, call);
    }),
    ...over
  };
  return { doors, sent };
};
export const lands = takenByTheChain.toChain;

/** The company's proposals as a service that leaves out every one written down since `before` serves them. */
export const hidingSince = (doors: OneOffRaiseDoors, before: readonly string[]): OneOffRaiseDoors => {
  const proposals = async () => {
    const own = signingPublicKeyOf(CY.signingSecret as Hex);
    return (await doors.records.proposals!()).filter((p) => before.includes(p.id) || p.filedBy?.publicKey !== own);
  };
  return { ...doors, records: { ...doors.records, proposals } };
};

/** The chain once `id` is gone from the account's open proposals, closed by `closedBy`; every other as it is. */
export const closedOnChain = (
  doors: OneOffRaiseDoors,
  chainId: string,
  closedBy?: readonly string[]
): OneOffRaiseDoors => ({
  ...doors,
  records: {
    ...doors.records,
    roundsOnChain: async (...of) => {
      const rounds = await doors.records.roundsOnChain!(...of);
      const id = chainId.toLowerCase();
      return rounds[id] === undefined
        ? rounds
        : {
            ...rounds,
            [id]: { ...rounds[id], held: 'closed' as const, ...(closedBy === undefined ? {} : { closedBy }) }
          };
    }
  }
});
/* Another browser of the same person's: nothing kept in it says the first was raised. */
export const elsewhere = () => ({ raised: inFlightInMemory<OneOffRaisedHere>() });
