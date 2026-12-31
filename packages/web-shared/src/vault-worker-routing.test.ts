import { accountCircuitsProvedBy } from 'vaults-core/midnight/deferral.js';
import { ACCOUNT_CIRCUITS_A_VAULT_CALLS, VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import { describe, expect, it } from 'vitest';

/** The account's circuits a device proves, each group with who proves it. */
const PROVED_BY = {
  /* A vault's creation adopts it on the account from the device that made it. */
  governs: [
    'adopt',
    'approve',
    'cancel',
    'propose',
    'removeSignerAndSetThreshold',
    'rotateCompanyKeys',
    'sealToSeat',
    'setPolicy',
    'setPolicyBar',
    'setThreshold',
    'setVaultThreshold'
  ],
  /* An approved run is charged to its vault's period on the paying signer's device. */
  charges: ['clearRun'],
  anchors: ['anchor', 'recoverAnchor'],
  /* The seat a person invited takes is proved by their own wallet. */
  invitee: ['seatInvited'],
  /* A proposal past its time is closed from any device, with no private state. */
  anyone: ['closeDeadProposal']
} as const;

describe("THE COMPANY ACCOUNT'S CIRCUITS A DEVICE PROVES", () => {
  it('are these, and those a vault calls in its own transaction', () => {
    /* RED WHEN: a circuit is given to another prover, or to none. */
    for (const by of ['governs', 'charges', 'anchors', 'invitee', 'anyone'] as const)
      expect(accountCircuitsProvedBy(by), by).toEqual(PROVED_BY[by]);
    expect(ACCOUNT_CIRCUITS_A_VAULT_CALLS).toEqual([
      'approveVaultChange',
      'recordBatchFromVault',
      'recordPaymentFromVault',
      'removalCount',
      'vaultGovernance'
    ]);
  });

  it("share no name with a vault's circuit, so a circuit's name says which contract's key it is proved with", () => {
    const theAccounts: readonly string[] = [...Object.values(PROVED_BY).flat(), ...ACCOUNT_CIRCUITS_A_VAULT_CALLS];
    /* RED WHEN: a vault circuit is named like one of the account's, and a key is looked up under the wrong contract. */
    expect(VAULT_CIRCUITS.filter((c) => theAccounts.includes(c))).toEqual([]);
  });
});
