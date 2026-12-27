/** The stand-in chain's change of the pay key, driven by the calls a seat's wallet sends, held to what the account's own circuit checks. */
import { type Hex, newBlinding } from 'vaults-core/core/crypto.js';
import { accountPayKeyLinks, payKeyCommitmentOf } from 'vaults-core/midnight/pay-key-commitment.js';
import { earlierPayKeyOf } from 'vaults-core/midnight/pay-key-epochs.js';
import { describe, expect, it } from 'vitest';

import {
  aCompanyWhoseSignersChange,
  ADA,
  BO,
  events,
  ledgerViewNow,
  payKeysOnTheChainNow
} from './a-company-whose-signers-change-on-the-chain.test-support.js';
import { takenFromTheOwnWallet } from './a-wallets-call-on-the-test-companys-chain.test-support.js';

aCompanyWhoseSignersChange();

/** A governed call as a seat's own wallet sends it to the chain. */
const sent = (signer: { readonly seat: string }, order: Record<string, unknown>): Promise<void> =>
  takenFromTheOwnWallet(Buffer.from(JSON.stringify({ signer: signer.seat, order })).toString('base64'));

/** A change of the pay key raised by Ada for `key` and approved by Bo; its proposal id. */
const raised = async (key: Hex): Promise<string> => {
  const proposal = newBlinding();
  await sent(ADA, { circuit: 'propose', proposal, payKey: { kind: 'pay-key', commitment: payKeyCommitmentOf(key) } });
  await sent(BO, { circuit: 'approve', proposal });
  return proposal;
};

const rotated = (proposal: string, key: Hex, previousPayKey: Hex = payKeysOnTheChainNow().at(-1)!): Promise<void> =>
  sent(ADA, {
    circuit: 'rotateCompanyKeys',
    proposal,
    commitment: payKeyCommitmentOf(key),
    previousPayKey,
    payKey: key
  });

describe("THE TEST CHAIN'S CHANGE OF THE PAY KEY IS THE ACCOUNT'S", () => {
  it('refuses a key the change was not raised for, one not linked to the newest key, and any while a run is open', async () => {
    const key = newBlinding() as Hex;
    const proposal = await raised(key);
    /* RED WHEN: the test chain starts an epoch for a key other than the one its approved change names. */
    await expect(rotated(proposal, newBlinding() as Hex)).rejects.toThrow(/not for this pay key/);
    /* RED WHEN: the test chain takes a change whose earlier key is not the account's newest. */
    await expect(rotated(proposal, key, newBlinding() as Hex)).rejects.toThrow(/not one a company can use/);
    const run = newBlinding();
    await sent(ADA, { circuit: 'propose', proposal: run, run: { opensAt: '0', closesAt: '1' } });
    /* RED WHEN: the test chain changes the pay key while a run raised under the old one is still open. */
    await expect(rotated(proposal, key)).rejects.toThrow(/a run is still open/);
    await sent(ADA, { circuit: 'cancel', proposal: run });
    expect(payKeysOnTheChainNow()).toHaveLength(1);
  });

  it("starts the next epoch for the approved key, whose link opens to the key it replaces as the account's does", async () => {
    const [first] = payKeysOnTheChainNow();
    const key = newBlinding() as Hex;
    await rotated(await raised(key), key);
    /* RED WHEN: an approved change of the pay key does not start the account's next epoch for that key. */
    expect(payKeysOnTheChainNow()).toEqual([first, key]);
    expect(events.at(-1)).toBe('chain rotateCompanyKeys');
    /* RED WHEN: the test chain's new epoch carries no link, or one that does not open to the key it replaces. */
    expect(earlierPayKeyOf(ledgerViewNow(), accountPayKeyLinks, 1, key)).toBe(first);
  });
});
