/** An account's creation recorded once, and a vault's start, over the routes with the chain and the fee payer stood in. */
import { describe, expect, it } from 'vitest';

import { hex, key, theVaultRoutes, VAULT } from './company-vaults.test-support.js';

const w = theVaultRoutes();

describe("AN ACCOUNT'S CREATION IS RECORDED ONCE", () => {
  it('A SECOND COMPANY AT ITS ADDRESS, OR A SECOND DEPLOY OF ITS OWN, IS NEVER RECORDED OVER IT', async () => {
    /* A second company's deploy at this address, or a second deploy for this company, is never recorded over the first. */
    expect(
      await w.keep.at('acc_2').write((ops) =>
        ops.recordAccountDeploy({
          accountId: 'acc_2',
          address: hex(0xc0),
          foundingKey: key(1),
          deploy: '',
          inserts: [],
          recordedAt: ''
        })
      )
    ).toBe(false);
    expect(
      await w.keep.at('acc_1').write((ops) =>
        ops.recordAccountDeploy({
          accountId: 'acc_1',
          address: hex(0xc9),
          foundingKey: key(1),
          deploy: '',
          inserts: [],
          recordedAt: ''
        })
      )
    ).toBe(false);
  });
});

describe("A VAULT'S START", () => {
  const heldVault = async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      recordedAt: ''
    });
    w.startedNow = false;
  };

  it('HAS NO ROUTE HERE: THE WALLET SENDS EVERY STEP OF IT', async () => {
    await heldVault();
    for (const step of ['account', 'secret', 'copy']) {
      const answer = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/start/${step}`, 'ada', 'POST', { tx: 'zA==' });
      /* RED WHEN: the service sends a step of a vault's start again. */
      expect(answer.status, step).toBe(404);
    }
    expect(w.sent).toEqual([]);
  });
});
