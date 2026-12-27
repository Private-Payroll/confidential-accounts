/** The company-vault routes' own refusals, with the chain and the fee payer stood in. */
import { beforeEach, describe, expect, it } from 'vitest';

import { anAccountNotBornHeld, hex, key, LABEL, theVaultRoutes, VAULT } from './company-vaults.test-support.js';

const w = theVaultRoutes();

describe("A SIGNER'S VAULT KEYS", () => {
  it("ARE NOT TAKEN BY THE VAULT ROUTES: a seat's device files them in the roster, or offers them to be folded in", async () => {
    /* RED WHEN: the vault routes write a signer's keys into the roster again. */
    expect(
      (
        await w.call('/api/accounts/acc_1/vault-keys', 'ada', 'PUT', {
          viewingKey: 'vk',
          committeeKey: key(1),
          recordsKey: hex(0x11),
          signature: 'ab'.repeat(64)
        })
      ).status
    ).toBe(404);
  });
});

describe("A VAULT'S ROUTES", () => {
  it('THE LIST IS WHAT THIS SERVICE RECORDED AND NO WORD ON WHERE A VAULT STANDS, SO NO WORD OF OURS CAN STOP MONEY', async () => {
    await w.keep.companyVault({ accountId: 'acc_1', vault: VAULT, recordedAt: '2026-09-01T00:00:00.000Z' });
    /* The chain answers nothing at all. */
    w.vaultReadFails = () => true;
    w.accountUnreachable = true;
    w.listUnread = true;
    /* RED WHEN: the list asks the chain, or judges a vault, so what a device does rests on this service's answer. */
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows).toEqual([
      { vault: VAULT, recordedAt: '2026-09-01T00:00:00.000Z' }
    ]);
  });
});

describe('THE COMPANY ACCOUNT STANDS BEHIND EVERY VAULT', () => {
  const vaultHeld = async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      recordedAt: ''
    });
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
  };

  describe('ON AN ACCOUNT THE RECORD DOES NOT HOLD AS BORN HELD', () => {
    anAccountNotBornHeld(w);
    it("AN ACCOUNT ONE KEY HOLDS THAT WAS NOT MADE ON ITS FOUNDER'S DEVICE IS TOLD AS HELD BY A KEY NOT KNOWN TO BE THE SUPER ADMINS', AND NOTHING HANDS IT OVER", async () => {
      w.accountAuthority = { committee: [key(9)], threshold: 1, counter: 0n };
      const r = (await w.call('/api/accounts/acc_1/authority', 'ada')).body;
      /* RED WHEN: that key is passed off as the company's committee, in the answer or in its words. */
      expect(r.committee).toBeNull();
      expect(r.why).toMatch(/held by a key that is not known to be your super admins'/);
      expect(r.contracts[0]).toMatchObject({ heldByTheCompany: false });
      expect(r.contracts[0].seats[0]).toMatchObject({ key: key(9), onTheCompanysCommittee: false });
      expect(r.contracts[0].why).toMatch(/this account is held by 1 key\(s\) not known to be your super admins'/);
      /* RED WHEN: the handover route comes back - any member could then install a committee of their own key alone. */
      expect(
        (
          await w.call('/api/accounts/acc_1/authority/handover', 'ada', 'POST', {
            committee: { committee: [key(1)], threshold: 1 }
          })
        ).status
      ).toBe(404);
      /* RED WHEN: the super admins' view carries the signers' threshold, count or a judgement made from them. */
      expect(Object.keys(r).sort()).toEqual(['change', 'committee', 'company', 'contracts', 'why']);
      expect(Object.keys(r.company).sort()).toEqual(['address', 'label']);
      expect(w.sent).toEqual([]);
    });
  });

  it("SETTINGS SHOWS EVERY CONTRACT'S SEATS FROM THE CHAIN AGAINST THE ACCOUNT'S COMMITTEE - AND NEVER WHOSE EACH SEAT IS", async () => {
    /* RED WHEN: the view stops telling apart a seat outside the committee holding the account, or names whose key a seat
     * is, which only the sealed roster may say. */
    await vaultHeld();
    w.authority = { committee: [key(1), key(3)], threshold: 2, counter: 1n };
    const r = await w.call('/api/accounts/acc_1/authority', 'ada');
    expect(r.status).toBe(200);
    /* RED WHEN the label is left out: a signer's wallet would have nothing to derive its committee key from. */
    expect(r.body.company).toEqual({ address: hex(0xc0), label: LABEL });
    expect(r.body.committee).toEqual({ committee: [key(1), key(2)], threshold: 2 });
    const [acct, vault] = r.body.contracts;
    expect(acct).toMatchObject({ contract: 'account', heldByTheCompany: true });
    expect(vault).toMatchObject({
      contract: 'vault',
      heldByTheCompany: false,
      threshold: 2,
      why: expect.stringMatching(
        /^1 seat\(s\) on this vault are held by a key that is not on the company's committee now/
      )
    });
    expect(vault.seats).toEqual([
      { key: key(1), onTheCompanysCommittee: true },
      { key: key(3), onTheCompanysCommittee: false }
    ]);
    /* RED WHEN: a screen says a change owed stops payments - it stops none. */
    expect(r.body.change.possible).toBe(true);
    expect(r.body.change.why).toMatch(/^1 vault is still held by the super admins from before/);
    expect(r.body.change.why).toMatch(/Payments into and out of it go on as before/);
    expect(r.body.change.why).not.toMatch(/no money/i);
    expect((await w.call('/api/accounts/acc_1/authority', 'carol')).status).toBe(404);
    expect(w.sent).toEqual([]);
  });

  it("A VAULT BEHIND THE ACCOUNT'S COMMITTEE IS OFFERED A CHANGE TO IT, WITH ITS COUNTER; THE ACCOUNT ITSELF NEVER IS", async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      recordedAt: ''
    });
    w.accountAuthority = { committee: [key(1), key(2)], threshold: 1, counter: 1n };
    w.authority = { committee: [key(1)], threshold: 1, counter: 0n };
    const settings = (await w.call('/api/accounts/acc_1/authority', 'ada')).body;
    expect(settings.change).toMatchObject({ possible: true });
    const owed = (await w.call('/api/accounts/acc_1/committee-change', 'ada')).body;
    /* RED WHEN: the change offered is to anything but the committee holding the account on the chain now. */
    expect(owed.to).toEqual({ committee: [key(1), key(2)], threshold: 1 });
    expect(owed.contracts.map((c: { contract: string; counter: string }) => [c.contract, c.counter])).toEqual([
      ['vault', '0']
    ]);
  });
});

describe('WHAT A DEVICE READS TO PAY OUT OF A VAULT', () => {
  beforeEach(async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      recordedAt: ''
    });
    await w.give('ada', 1);
    await w.give('bo', 2);
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
  });

  it('MONEY IN, A PAYMENT AND A MERGE HAVE NO ROUTE HERE: THE WALLET SENDS THEM', async () => {
    for (const path of ['deposit', 'public-deposit', 'payout', 'merge', 'public-payout']) {
      const answer = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/${path}`, 'ada', 'POST', { tx: '3Q==' });
      /* RED WHEN: the service sends money into a vault, or a step out of one, again. */
      expect(answer.status, path).toBe(404);
    }
    expect(w.sent).toEqual([]);
  });

  it("WHAT A RAISE OR AN APPROVAL IS BUILT ON IS THIS COMPANY'S ACCOUNT AT ONE BLOCK, FOR A MEMBER, AND NOTHING ELSE", async () => {
    /* RED WHEN: the account read is any but this company's, or the address or the block is dropped from the answer. */
    expect(await w.call('/api/accounts/acc_1/call-state', 'ada')).toEqual({
      status: 200,
      body: { account: hex(0xc0), blockHash: 'B', accountState: 'YQ==', parameters: 'cA==' }
    });
    expect(w.asked).toEqual(['call state of c0']);
    /* RED WHEN: a person who is not a member, or nobody, is answered. */
    expect((await w.call('/api/accounts/acc_1/call-state', 'carol')).status).toBe(404);
    expect((await w.call('/api/accounts/acc_1/call-state', null)).status).toBe(401);
    expect(w.asked).toEqual(['call state of c0']);
    w.accountCallState = async () => null;
    expect((await w.call('/api/accounts/acc_1/call-state', 'ada')).status).toBe(409);
    w.accountCallState = async () => {
      throw new Error('the indexer did not answer');
    };
    expect(await w.call('/api/accounts/acc_1/call-state', 'ada')).toMatchObject({
      status: 503,
      body: { error: expect.stringMatching(/the indexer did not answer/) }
    });
    w.accountCallState = undefined;
    expect((await w.call('/api/accounts/acc_1/call-state', 'ada')).status).toBe(503);
  });
});
