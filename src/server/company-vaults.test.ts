/** The company-vault routes' own refusals, with the chain and the fee payer stood in. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NothingWasSent } from '../core/jobs.js';
import { CompanyWritesAt } from '../db/company-at.js';
import { keyFileAround } from '../testing/an-operation-holding.js';
import { vaultState } from './company-vaults.js';
import {
  account,
  aFeePayerThatCountsWhatItIsAskedFor,
  anAccountNotBornHeld,
  aRefusedSpendProofThatCannotBePaidAgain,
  hex,
  key,
  LABEL,
  theVaultRoutes,
  VAULT,
  vkOf
} from './company-vaults.test-support.js';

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

  it("the committee is the one holding the company's account on the chain, whoever has given vault keys", async () => {
    /* RED WHEN: the committee is made from the signers' vault keys again - a signer joining or leaving would then change
     * which committee a vault is born held by. */
    let k = await w.call('/api/accounts/acc_1/vault-keys', 'ada');
    expect(k.body.committee).toEqual({ committee: [key(1), key(2)], threshold: 2 });
    /* RED WHEN: the answer says which key is whose - the service then tells anybody who asks. */
    expect(Object.keys(k.body).sort()).toEqual(['committee', 'readers', 'why']);
    await w.give('ada', 1);
    await w.give('bo', 2);
    w.accountAuthority = { committee: [key(7)], threshold: 1, counter: 4n };
    k = await w.call('/api/accounts/acc_1/vault-keys', 'ada');
    expect(k.body.committee).toEqual({ committee: [key(7)], threshold: 1 });
    expect(k.body.readers.sort()).toEqual([hex(0x11), hex(0x12)]);
    /* RED WHEN: an account the chain does not answer for is given a committee anyway. */
    w.accountUnreachable = true;
    k = await w.call('/api/accounts/acc_1/vault-keys', 'ada');
    expect(k.body.committee).toBeNull();
    expect(k.body.why).toMatch(/could not be asked who holds this company's account/);
  });

  it("the readers are given only while the key index counts the seats the chain holds, whatever the service's own count says", async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    /* RED WHEN: the route compares the index with the service's own count of signers: it would give readers here. */
    await w.keep.account(account({ signerCount: 2 }));
    w.acc1Seats = 3;
    expect((await w.call('/api/accounts/acc_1/vault-keys', 'ada')).body.readers).toEqual([]);
    /* RED WHEN: the route reads the service's own count, which says 3 here while the chain holds 2: it would hold the readers back. */
    await w.keep.account(account({ signerCount: 3 }));
    w.acc1Seats = 2;
    expect((await w.call('/api/accounts/acc_1/vault-keys', 'ada')).body.readers.sort()).toEqual([hex(0x11), hex(0x12)]);
    /* RED WHEN: the readers are given where the chain could not be asked how many seats the company holds. */
    w.acc1Seats = null;
    expect((await w.call('/api/accounts/acc_1/vault-keys', 'ada')).body.readers).toEqual([]);
  });

  it("an account still held by this service's temporary key has no committee", async () => {
    /* RED WHEN: the service's own key is offered as the committee a vault is born held by. */
    w.serviceKey = key(9);
    w.accountAuthority = { committee: [key(9)], threshold: 1, counter: 0n };
    const k = await w.call('/api/accounts/acc_1/vault-keys', 'ada');
    expect(k.body.committee).toBeNull();
    expect(k.body.why).toMatch(/still held by the temporary key/);
  });
});

describe("A VAULT'S ROUTES", () => {
  it('NO COMMITTEE, NO DEPLOY: refused before anything is read or sent', async () => {
    /* RED WHEN: a vault is deployed while no committee holds the company's account on the chain. */
    w.accountUnreachable = true;
    const r = await w.call('/api/accounts/acc_1/vaults', 'ada', 'POST', { tx: 'AAAA' });
    expect(r).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    expect(w.sent).toEqual([]);
  });

  it('refuses a request with no transaction, or one past the limit', async () => {
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada', 'POST', {})).status).toBe(400);
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada', 'POST', { tx: 'A'.repeat(1_000_001) })).status).toBe(400);
  });

  it("A VAULT THIS COMPANY DID NOT CREATE IS NOT THIS COMPANY'S, WHOEVER ASKS", async () => {
    await w.keep.companyVault({
      accountId: 'acc_2',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [], threshold: 1 },
      bornHeld: true
    });
    for (const path of [`/api/accounts/acc_1/vaults/${VAULT}/chain`]) {
      expect((await w.call(path, 'ada')).status).toBe(404);
    }
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' })).status).toBe(
      404
    );
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/handover`, 'ada', 'POST', { tx: 'AAAA' })).status).toBe(
      404
    );
    expect((await w.call(`/api/accounts/acc_2/vaults/${VAULT}/chain`, 'ada')).status).toBe(404);
    expect(w.sent).toEqual([]);
  });

  it('WHOEVER HOLDS THE VAULT ON THE CHAIN, A DEPOSIT GOES IN; A VAULT THE CHAIN DOES NOT ANSWER FOR TAKES NONE', async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    /* RED WHEN: the funding gate compares who holds the vault with any committee - a change of the super admins that has
     * not reached this vault yet would then stop money. */
    const paid = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' });
    expect(paid).toMatchObject({ status: 200, body: { txRef: 'r', transactionHash: 'h' } });
    expect(w.sent).toEqual(['a deposit into a vault']);
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows).toEqual([
      expect.objectContaining({ vault: VAULT, state: 'held-by-committee' })
    ]);
    /* RED WHEN: the gate reads who holds the vault or the account - a contract whose maintenance authority cannot be
     * read would then stop money. */
    w.authority = undefined;
    w.accountAuthority = undefined;
    const unheld = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' });
    expect(unheld).toMatchObject({ status: 200, body: { txRef: 'r' } });
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows[0].state).toBe('held-by-committee');
    w.vaultReadFails = () => true;
    const unread = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' });
    expect(unread).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    expect(unread.body.error).toMatch(/could not be asked/);
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows[0].state).toBe('unknown');
  });

  it('A SIGNER JOINING OR LEAVING STOPS NO PAYMENT, IN OR OUT', async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
    await w.give('ada', 1);
    await w.give('bo', 2);
    /* A third signer seated: the roster's index no longer has every signer's keys. */
    await w.keep.account(account({ signerCount: 3 }));
    /* RED WHEN: a payment reads the signers or their vault keys - a signer joining then stops it. */
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' })).status).toBe(
      200
    );
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'ada', 'POST', { tx: '3Q==' })).status).toBe(
      200
    );
    /* And one leaving. */
    await w.keep.account(account({ signerCount: 1 }));
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/merge`, 'ada', 'POST', { tx: '3Q==' })).status).toBe(200);
    /* RED WHEN: the chain view of a vault carries a verdict on money, which only a device's own read answers. */
    const view = (await w.call(`/api/accounts/acc_1/vaults/${VAULT}/chain`, 'ada')).body;
    expect(view).toMatchObject({ onChain: true, started: true });
    expect(view).not.toHaveProperty('fundable');
    expect(view).not.toHaveProperty('why');
  });

  it('A CHANGE OF THE SUPER ADMINS LANDED ON THE ACCOUNT AND NOT YET ON THE VAULT STOPS NO PAYMENT', async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    w.accountAuthority = { committee: [key(3), key(4)], threshold: 2, counter: 2n };
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
    /* RED WHEN: the funding or payout gate compares the vault's committee with the account's. */
    for (const [path, tx] of [
      ['deposit', 'AAAA'],
      ['payout', '3Q=='],
      ['merge', '3Q=='],
      ['public-payout', '3Q==']
    ] as const) {
      expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/${path}`, 'ada', 'POST', { tx })).status, path).toBe(
        200
      );
    }
    const view = (await w.call(`/api/accounts/acc_1/vaults/${VAULT}/chain`, 'ada')).body;
    expect(view).toMatchObject({ onChain: true, started: true });
    expect(view).not.toHaveProperty('fundable');
    expect(view).not.toHaveProperty('why');
    /* RED WHEN: the view a device reads before a deposit, a payment out or a vault's start reads who holds the vault or
     * the account. */
    expect(
      Object.keys(view).filter((k) => ['authority', 'committee', 'committeeWhy', 'heldByCommittee'].includes(k))
    ).toEqual([]);
  });

  it("NO DEPOSIT INTO A VAULT WHOSE PROOFS ON THE CHAIN ARE NOT THIS BUILD'S, even when the committee holds it", async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
    /* The key it was created with swapped one circuit in the handover itself. */
    w.circuitKeys = (c) => (c === 'payout' ? keyFileAround('vk:someone else') : vkOf(c));
    const refused = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' });
    expect(refused).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    expect(refused.body.error).toMatch(/'payout' circuit is not the one this service's build compiled/);
    const view = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/chain`, 'ada');
    /* RED WHEN: the chain view says why money is refused, so a page could read the service's verdict in place of its own. */
    expect(view.body).toMatchObject({ onChain: true });
    expect(view.body).not.toHaveProperty('fundable');
    expect(view.body).not.toHaveProperty('why');
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows).toEqual([
      expect.objectContaining({ vault: VAULT, state: 'not-fundable', why: expect.stringMatching(/'payout' circuit/) })
    ]);
    expect(w.sent).toEqual([]);
  });

  it('NO DEPOSIT INTO A VAULT NOT BORN HELD, OR NOW PINNED ELSEWHERE, though the chain shows the committee and this build', async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 }
    });
    const refusedEverywhere = async (pattern: RegExp) => {
      const refused = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' });
      expect(refused).toMatchObject({ status: 409, body: { nothingWasSent: true } });
      expect(refused.body.error).toMatch(pattern);
      const view = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/chain`, 'ada');
      expect(view.body).not.toHaveProperty('fundable');
      expect(view.body).not.toHaveProperty('why');
      expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows).toEqual([
        expect.objectContaining({ vault: VAULT, state: 'not-fundable', why: expect.stringMatching(pattern) })
      ]);
    };
    /* Created under some other key, which could have swapped a circuit, used it and put it back before installing the
     * committee: the chain shows the committee and this build's circuits, and only the record tells it apart. */
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
    await refusedEverywhere(/were not read by this service at their creation as held by the company's committee/);
    /* Born held, but the ledger now names an account that is not the company's. */
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    w.pinnedNow = hex(0xd0);
    await refusedEverywhere(/pinned to an account other than the company's/);
    /* RED WHEN: a vault whose state on the chain cannot be read as a vault's is passed rather than refused. */
    w.startingLedgerUnreadable = true;
    await refusedEverywhere(/its state on the chain cannot be read as a vault's/);
    w.startingLedgerUnreadable = false;
    expect(w.sent).toEqual([]);
    w.pinnedNow = hex(0xc0);
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows[0].state).toBe('held-by-committee');
  });

  /* A failed state read is not an alarm: the screen shows the chain could not be asked, and the doors still refuse.
   * RED WHEN: a failed state read is answered as a refusal about the vault rather than as a read that went unanswered. */
  it('A STATE READ THAT FAILS SHOWS AS UNKNOWN, NOT AS AN ALARM, AND STILL SENDS NOTHING', async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows[0].state).toBe('held-by-committee');
    /* Every read of the vault's state fails. */
    w.vaultReads = 0;
    w.vaultReadFails = () => true;
    const rows = (await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows;
    expect(rows).toEqual([
      expect.objectContaining({ vault: VAULT, state: 'unknown', why: expect.stringMatching(/could not be asked/) })
    ]);
    w.vaultReads = 0;
    const refused = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' });
    expect(refused).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    expect(refused.body.error).toMatch(/could not be asked/);
    w.vaultReads = 0;
    const unpaid = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'ada', 'POST', { tx: '3Q==' });
    expect(unpaid).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    expect(unpaid.body.error).toMatch(/^this service pays no fee for a payment out of this vault: /);
    expect(w.sent).toEqual([]);
  });

  /* The view a device reads before a payment out speaks of both directions: the device quotes it and the service refuses on it.
   * RED WHEN: the view's reason is worded for money going in alone. */
  it("A VAULT NOT STARTED, OR WHOSE ACCOUNT IS NOT VOUCHED, IS REFUSED A DEPOSIT AND A PAYMENT OUT IN THE SERVICE'S OWN WORDS, AND ITS CHAIN VIEW GIVES NO REASON", async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    w.startedNow = false;
    const notStarted = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/chain`, 'ada');
    /* RED WHEN: the chain view carries a reason or a verdict again, or stops saying the vault is not started. */
    expect(notStarted.body).toMatchObject({ onChain: true, started: false });
    expect(notStarted.body).not.toHaveProperty('fundable');
    expect(notStarted.body).not.toHaveProperty('why');
    /* RED WHEN: the service sends a deposit or a payment out of a vault that is not started. */
    const deposit = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' });
    expect(deposit).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    expect(deposit.body.error).toMatch(/^no money goes into this vault: /);
    const payout = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'ada', 'POST', { tx: '3Q==' });
    expect(payout).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    expect(payout.body.error).toMatch(/^this service pays no fee for a payment out of this vault: /);
    expect(w.sent).toEqual([]);
  });

  describe('ON AN ACCOUNT THE RECORD DOES NOT HOLD AS BORN HELD', () => {
    anAccountNotBornHeld(w);
    it('A STARTED VAULT WHOSE ACCOUNT IS NOT VOUCHED IS REFUSED A DEPOSIT AND A PAYMENT OUT, AND ITS CHAIN VIEW GIVES NO REASON', async () => {
      await w.give('ada', 1);
      await w.give('bo', 2);
      await w.keep.companyVault({
        accountId: 'acc_1',
        vault: VAULT,
        deployedAt: '',
        deployRef: 'r',
        intended: { committee: [key(1), key(2)], threshold: 2 },
        bornHeld: true
      });
      w.startedNow = true;
      w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
      /* The vault is the committee's; the account it pays out on is not one the record holds as born held. */
      const unvouched = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/chain`, 'ada');
      expect(unvouched.body).not.toHaveProperty('fundable');
      expect(unvouched.body).not.toHaveProperty('why');
      expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' })).status).toBe(
        409
      );
      expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'ada', 'POST', { tx: '3Q==' })).status).toBe(
        409
      );
      expect(w.sent).toEqual([]);
    });
  });

  it('a deployment that cannot send says so, and a send that may have landed is not marked as nothing sent', async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [], threshold: 2 },
      bornHeld: true
    });
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
    w.sendVault = undefined;
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' })).toMatchObject({
      status: 503,
      body: { nothingWasSent: true }
    });
    w.sendVault = async () => {
      throw new Error('the node did not answer');
    };
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' })).toMatchObject({
      status: 502,
      body: { nothingWasSent: false }
    });
    w.sendVault = async () => {
      throw new NothingWasSent('refused. Nothing was sent.');
    };
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' })).toMatchObject({
      status: 422,
      body: { nothingWasSent: true }
    });
  });

  /* RED WHEN: a vault's deploy is kept as bytes nothing reads, or served back. */
  it('A DEPLOY THAT MAY HAVE LANDED IS STILL RECORDED, BORN HELD, SO IT IS NEVER LOST, WITHOUT ITS BYTES; ONE REFUSED IS NOT', async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    w.sendVault = async (_a, what, _arr, bytes, check, read) => {
      const refusal = await check(await read(bytes));
      if (refusal !== null) throw new NothingWasSent(refusal);
      w.sent.push(what);
      throw new Error('the node did not answer');
    };
    w.deployShape = true;
    const r = await w.call('/api/accounts/acc_1/vaults', 'ada', 'POST', { tx: 'AAAA' });
    expect(r).toMatchObject({ status: 502, body: { nothingWasSent: false } });
    expect(await w.keep.at('acc_1').read((reads) => reads.listCompanyVaults())).toEqual([
      expect.objectContaining({
        vault: VAULT,
        deployRef: 'unknown',
        intended: { committee: [key(1), key(2)], threshold: 2 },
        bornHeld: true
      })
    ]);
    expect((await w.keep.at('acc_1').read((reads) => reads.listCompanyVaults()))[0]).not.toHaveProperty('deploy');
    /* The same vault again is refused before anything is sent. */
    const again = await w.call('/api/accounts/acc_1/vaults', 'ada', 'POST', { tx: 'AAAA' });
    expect(again).toMatchObject({ status: 422, body: { nothingWasSent: true } });
    expect(again.body.error).toMatch(/already recorded/);
    expect(w.sent).toEqual(['deploying a vault']);
  });

  it('A DEPLOY THAT MAY HAVE LANDED AND COULD NOT BE RECORDED IS STILL ANSWERED AS MAYBE SENT, SAYING IT IS NOT RECORDED', async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    w.sendVault = async (_a, what, _arr, bytes, check, read) => {
      const refusal = await check(await read(bytes));
      if (refusal !== null) throw new NothingWasSent(refusal);
      w.sent.push(what);
      throw new Error('the node did not answer');
    };
    w.deployShape = true;
    const unwritable = vi
      .spyOn(CompanyWritesAt.prototype, 'write')
      .mockRejectedValue(new Error('the database is not reachable'));
    try {
      /* RED WHEN: a failed record of a deploy that may have landed answers a bare error, as though nothing had happened. */
      const r = await w.call('/api/accounts/acc_1/vaults', 'ada', 'POST', { tx: 'AAAA' });
      expect(r).toMatchObject({ status: 502, body: { nothingWasSent: false } });
      expect(r.body.error).toMatch(/may have landed, and this service could not record it/u);
    } finally {
      unwritable.mockRestore();
    }
    expect(w.sent).toEqual(['deploying a vault']);
  });

  /* RED WHEN: a deploy whose fee could not be paid again after a refused spend proof is recorded as a vault that may have landed. */
  it('A DEPLOY WHOSE FEE COULD NOT BE PAID AGAIN AFTER A REFUSED SPEND PROOF IS NOTHING SENT, AND NOTHING IS RECORDED', async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    w.deployShape = true;
    w.sendVault = aRefusedSpendProofThatCannotBePaidAgain();
    const r = await w.call('/api/accounts/acc_1/vaults', 'ada', 'POST', { tx: 'AAAA' });
    expect(r).toMatchObject({ status: 422, body: { nothingWasSent: true, code: 'fee-not-paid' } });
    expect(await w.keep.at('acc_1').read((reads) => reads.listCompanyVaults())).toEqual([]);
  });

  /* RED WHEN: a private deposit showing its token and amount reaches the fee payer (the route's check stops or runs after the fee). */
  it('A PRIVATE DEPOSIT THAT SHOWS WHICH TOKEN IT MOVES AND HOW MUCH IS REFUSED BEFORE THE FEE PAYER SEES IT', async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    const payer = aFeePayerThatCountsWhatItIsAskedFor();
    w.sendVault = payer.sendVault;
    /* One call to this vault's deposit, nothing public and no fee of its own, whose offer states 500 of one token. */
    w.finishedShape = {
      intents: new Map([[1, { actions: [{ address: VAULT, entryPoint: 'deposit' }] }]]),
      guaranteedOffer: { deltas: new Map([[hex(0x01), 500n]]) }
    };
    const r = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' });
    expect(r).toMatchObject({ status: 422, body: { nothingWasSent: true } });
    expect(r.body.error).toMatch(/could have seen which token it moves and how much/);
    expect(payer.asked).toEqual([]);
  });
});

describe("NO VAULT UNTIL THE COMPANY'S ACCOUNT IS FINISHED", () => {
  it("REFUSES A VAULT FOR AN ACCOUNT NOT CREATED FROM ITS FOUNDING SIGNER'S BROWSER, OR NOT YET RUNNING THIS BUILD'S CIRCUITS", async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    w.deployShape = true;
    /* RED WHEN: a vault is made for an account whose second step has not landed, so it does not run this build's circuits yet. */
    w.accountKeys = (c) => (c === 'recordPaymentFromVault' ? keyFileAround('vk:not-yet') : vkOf(c));
    const early = await w.call('/api/accounts/acc_1/vaults', 'ada', 'POST', { tx: 'AAAA' });
    expect(early).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    expect(early.body.error).toMatch(/not finished being created yet/);
    expect(w.sent).toEqual([]);
    w.accountKeys = vkOf;
    w.deployShape = false;
  });

  describe('ON AN ACCOUNT THE RECORD DOES NOT HOLD AS BORN HELD', () => {
    anAccountNotBornHeld(w);
    it("REFUSES A VAULT FOR AN ACCOUNT NOT CREATED FROM ITS FOUNDING SIGNER'S BROWSER", async () => {
      await w.give('ada', 1);
      await w.give('bo', 2);
      w.deployShape = true;
      /* RED WHEN: a vault is made for an account this service's record does not hold as born held. */
      const old = await w.call('/api/accounts/acc_1/vaults', 'ada', 'POST', { tx: 'AAAA' });
      expect(old).toMatchObject({ status: 409 });
      expect(old.body.error).toMatch(/was not created held by its committee from its first transaction/);
      expect(w.sent).toEqual([]);
      expect(await w.keep.at('acc_1').read((reads) => reads.listCompanyVaults())).toEqual([]);
      w.deployShape = false;
    });
  });
});

describe('THE COMPANY ACCOUNT STANDS BEHIND EVERY VAULT', () => {
  const vaultHeld = async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
  };
  const deposit = () => w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' });

  describe('ON AN ACCOUNT THE RECORD DOES NOT HOLD AS BORN HELD', () => {
    anAccountNotBornHeld(w);
    it('NO MONEY GOES IN ON AN ACCOUNT THIS SERVICE DID NOT READ AT ITS CREATION AS HELD FROM ITS FIRST TRANSACTION', async () => {
      /* RED WHEN: the account's half of the gate stops asking this service's record of the account's creation - an
       * account this service's own temporary key holds is then funded. */
      await vaultHeld();
      w.serviceKey = key(9);
      w.accountAuthority = { committee: [key(9)], threshold: 1, counter: 0n };
      const refused = await deposit();
      expect(refused).toMatchObject({ status: 409, body: { nothingWasSent: true } });
      expect(refused.body.error).toMatch(
        /account, which every vault pays out on, were not read by this service at their creation/
      );
      expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows).toEqual([
        expect.objectContaining({ vault: VAULT, state: 'account-not-fundable' })
      ]);
      /* No committee holds the account, so the vault is held by none the account has, and no money moves. */
      const view = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/chain`, 'ada');
      expect(view.body).not.toHaveProperty('fundable');
      expect(w.sent).toEqual([]);
    });

    it("AN ACCOUNT STILL HELD BY THIS SERVICE'S TEMPORARY KEY NAMES THAT SEAT AS THE SERVICE'S, AND NOTHING HANDS IT OVER", async () => {
      w.serviceKey = key(9);
      w.accountAuthority = { committee: [key(9)], threshold: 1, counter: 0n };
      const r = (await w.call('/api/accounts/acc_1/authority', 'ada')).body;
      /* RED WHEN: the service's own key is passed off as the company's committee. */
      expect(r.committee).toBeNull();
      /* RED WHEN: the service's own key is not passed to the view - the seat then reads as nobody's. */
      expect(r.contracts[0].seats[0]).toMatchObject({ key: key(9), thisService: true });
      expect(r.contracts[0].why).toMatch(/THIS SERVICE'S temporary key holds this account's rules/);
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

  it('A BORN-HELD ACCOUNT IS FUNDED WHOEVER HOLDS IT NOW; NOT WHILE IT RUNS OTHER CIRCUITS OR CANNOT BE READ', async () => {
    await vaultHeld();
    /* RED WHEN: the gate compares who holds the account with any committee - a change of the super admins then stops money. */
    w.accountAuthority = { committee: [key(1), key(3)], threshold: 2, counter: 1n };
    expect((await deposit()).status).toBe(200);
    w.accountAuthority = { committee: [key(1), key(2)], threshold: 2, counter: 2n };
    expect((await deposit()).status).toBe(200);
    w.sent.length = 0;
    /* RED WHEN: the account's circuits stop being compared. */
    w.accountKeys = (c) => (c === 'recordPaymentFromVault' ? keyFileAround('vk:drain') : vkOf(c));
    expect((await deposit()).body.error).toMatch(
      /'recordPaymentFromVault' circuit is not the one this service's build compiled/
    );
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows[0].state).toBe('account-not-fundable');
    w.accountKeys = vkOf;
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows[0].state).toBe('held-by-committee');
    /* RED WHEN: an unreachable account is read as ready. */
    w.accountUnreachable = true;
    expect((await deposit()).body.error).toMatch(/could not be (asked|read)/);
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows[0].state).toBe('unknown');
    expect(w.sent).toEqual([]);
    w.accountUnreachable = false;
    expect(await deposit()).toMatchObject({ status: 200 });
    expect(w.sent).toEqual(['a deposit into a vault']);
  });

  it('A VAULT HELD BY KEYS THE ACCOUNT DOES NOT HAVE TAKES MONEY, AND THE WORD FOR A VAULT READS THE CHAIN FIRST', async () => {
    /* RED WHEN: the list's word for a vault is decided by who holds it rather than by the gate. */
    await vaultHeld();
    w.authority = { committee: [key(1)], threshold: 1, counter: 1n };
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows[0].state).toBe('held-by-committee');
    const read = (
      a: Omit<Extract<Parameters<typeof vaultState>[0], { state: 'read' }>['authority'], 'hasDuplicateMembers'>
    ): Parameters<typeof vaultState>[0] => ({
      state: 'read',
      address: VAULT,
      authority: { ...a, hasDuplicateMembers: false }
    });
    expect(
      vaultState(read({ committee: [key(9)], threshold: 1, counter: 0n, shape: 'one-key' }), { heldByOthers: true })
    ).toBe('held-by-other-keys');
    expect(vaultState({ state: 'absent', address: VAULT, why: '' }, { heldByOthers: true })).toBe('not-on-chain-yet');
    /* What the chain said is read before the refusal's flags.
     * RED WHEN: the `!heldByOthers` branch runs first, so a vault the chain could not be asked about reads as this service's decision. */
    expect(vaultState({ state: 'unreachable', address: VAULT, why: 'down' }, { heldByOthers: false })).toBe('unknown');
    expect(vaultState({ state: 'absent', address: VAULT, why: '' }, { heldByOthers: false })).toBe('not-on-chain-yet');
  });

  it("SETTINGS SHOWS EVERY CONTRACT'S SEATS FROM THE CHAIN AGAINST THE ACCOUNT'S COMMITTEE - AND NEVER WHOSE EACH SEAT IS", async () => {
    /* RED WHEN: `authorityView` stops counting seats outside the committee holding the account - `seatsOutsideTheCommittee`
     * reads 0 for the vault - or the service names whose key a seat is, which only the sealed roster may say. */
    await vaultHeld();
    w.authority = { committee: [key(1), key(3)], threshold: 2, counter: 1n };
    const r = await w.call('/api/accounts/acc_1/authority', 'ada');
    expect(r.status).toBe(200);
    /* RED WHEN the label is left out: a signer's wallet would have nothing to derive its committee key from. */
    expect(r.body.company).toEqual({ address: hex(0xc0), label: LABEL });
    expect(r.body.committee).toEqual({ committee: [key(1), key(2)], threshold: 2 });
    const [acct, vault] = r.body.contracts;
    expect(acct).toMatchObject({ contract: 'account', heldByTheCompany: true, seatsOutsideTheCommittee: 0 });
    expect(vault).toMatchObject({
      contract: 'vault',
      heldByTheCompany: false,
      threshold: 2,
      seatsOutsideTheCommittee: 1
    });
    expect(vault.seats).toEqual([
      { key: key(1), holder: null, thisService: false, onTheCompanysCommittee: true },
      { key: key(3), holder: null, thisService: false, onTheCompanysCommittee: false }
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
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1)], threshold: 1 },
      bornHeld: true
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

describe('A PRIVATE PAYMENT OUT OF A VAULT', () => {
  const PAYOUT_TX = Buffer.from([0xdd, 1]).toString('base64');
  /* A payment with the shape the fee payer reads: one of the vault's coins to one person, asking acc_1's account. */
  const aPayout = (accountAddress = hex(0xc0), vault = VAULT) => ({
    intents: new Map([
      [
        1,
        {
          actions: [
            { address: accountAddress, entryPoint: 'recordPaymentFromVault' },
            { address: vault, entryPoint: 'payout' }
          ]
        }
      ]
    ]),
    guaranteedOffer: { inputs: [{ contractAddress: vault }], outputs: [{}], transients: [] },
    imbalances: () => new Map()
  });
  let arrivals: string[];
  beforeEach(async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [], threshold: 2 },
      bornHeld: true
    });
    /* A vault the service can vouch for: the committee holds it, changed once, this build's circuits, pinned here. */
    await w.give('ada', 1);
    await w.give('bo', 2);
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
    arrivals = [];
    w.payoutShape = aPayout();
    w.sendVault = async (_a, what, arrival, bytes, check, read) => {
      arrivals.push(arrival);
      const refusal = await check(await read(bytes));
      if (refusal !== null) throw new NothingWasSent(refusal);
      w.sent.push(what);
      return { ref: 'r-pay', at: 'now', transactionHash: 'fe'.repeat(32) };
    };
  });

  it("is paid for as the vault's own coins, read as a proven transaction, and answers the transaction that made the change", async () => {
    /* RED WHEN: the route sends under another arrival (the reader or the binding then differ), or drops the hash. */
    const r = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'ada', 'POST', { tx: PAYOUT_TX });
    expect(r).toEqual({ status: 200, body: { txRef: 'r-pay', transactionHash: 'fe'.repeat(32) } });
    expect(arrivals).toEqual(['proven-moving-the-vaults-own-coins']);
    expect(w.sent).toEqual(['a private payment out of a vault']);
  });

  it("IS NOT PAID FOR WHEN IT ASKS ANOTHER COMPANY'S ACCOUNT, OR SPENDS FROM ANOTHER VAULT", async () => {
    /* RED WHEN: the route hands the reader anything but this company's account and this vault. */
    w.payoutShape = aPayout(hex(0xc1));
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'ada', 'POST', { tx: PAYOUT_TX })).toMatchObject({
      status: 422,
      body: { nothingWasSent: true }
    });
    w.payoutShape = aPayout(hex(0xc0), hex(0xaa));
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'ada', 'POST', { tx: PAYOUT_TX })).toMatchObject({
      status: 422,
      body: { nothingWasSent: true }
    });
    expect(w.sent).toEqual([]);
  });

  it('NO FEE IS PAID FOR A PAYMENT OUT OF A VAULT THE SERVICE CANNOT VOUCH FOR, READ FROM THE CHAIN NOW', async () => {
    /* RED WHEN: the route stops asking what the chain shows of the vault before it pays the fee. */
    w.startedNow = false;
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'ada', 'POST', { tx: PAYOUT_TX }))
      /* RED WHEN: the payout door quotes the deposit gate's wording, so a person paying money OUT is told about
       * money going IN. The cause is the one gate's; the consequence belongs to the door that asked. */
      .toMatchObject({
        status: 409,
        body: {
          nothingWasSent: true,
          error: expect.stringMatching(/^this service pays no fee for a payment out of this vault:/)
        }
      });
    expect(
      (await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'ada', 'POST', { tx: PAYOUT_TX })).body.error,
      'RED WHEN: a payout refusal tells the reader that no money goes IN'
    ).not.toMatch(/money goes in|goes into this vault/);
    /* Started now, and the record does not hold it as born held. */
    w.startedNow = true;
    const record = (await w.keep.at('acc_1').read((reads) => reads.getCompanyVault(VAULT)))!;
    await w.keep.companyVault({ ...record, bornHeld: undefined });
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'ada', 'POST', { tx: PAYOUT_TX })).status).toBe(
      409
    );
    await w.keep.companyVault(record);
    w.circuitKeys = (c) => (c === 'payout' ? keyFileAround(new Uint8Array([1])) : vkOf(c));
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'ada', 'POST', { tx: PAYOUT_TX })).status).toBe(
      409
    );
    w.circuitKeys = vkOf;
    w.pinnedNow = hex(0xc1);
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'ada', 'POST', { tx: PAYOUT_TX })).status).toBe(
      409
    );
    expect(arrivals).toEqual([]);
    expect(w.sent).toEqual([]);
  });

  it("A VAULT THAT IS NOT THIS COMPANY'S, A PERSON WHO IS NOT A MEMBER, OR NO TRANSACTION: NOTHING IS READ OR SENT", async () => {
    await w.keep.companyVault({
      accountId: 'acc_2',
      vault: hex(0xba),
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [], threshold: 1 },
      bornHeld: true
    });
    expect(
      (await w.call(`/api/accounts/acc_1/vaults/${hex(0xba)}/payout`, 'ada', 'POST', { tx: PAYOUT_TX })).status
    ).toBe(404);
    expect((await w.call(`/api/accounts/acc_1/vaults/${hex(0xba)}/payout-state`, 'ada')).status).toBe(404);
    expect((await w.call(`/api/accounts/acc_1/vaults/${hex(0xba)}/events/${hex(1)}`, 'ada')).status).toBe(404);
    expect((await w.call(`/api/accounts/acc_1/vaults/${hex(0xba)}/created/${hex(0x0c)}`, 'ada')).status).toBe(404);
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/created/${hex(0x0c)}`, 'carol')).status).toBe(404);
    expect(
      (await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'carol', 'POST', { tx: PAYOUT_TX })).status
    ).toBe(404);
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, null, 'POST', { tx: PAYOUT_TX })).status).toBe(
      401
    );
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout`, 'ada', 'POST', {})).status).toBe(400);
    expect(w.sent).toEqual([]);
    expect(w.asked).toEqual([]);
  });

  /* A merge with the shape the fee payer reads: two of the vault's coins in, one coin back to the vault, one call. */
  const aMerge = (vault = VAULT) => ({
    intents: new Map([[1, { actions: [{ address: vault, entryPoint: 'mergeNotes' }] }]]),
    guaranteedOffer: {
      inputs: [{ contractAddress: vault }, { contractAddress: vault }],
      outputs: [{ contractAddress: vault }],
      transients: []
    },
    imbalances: () => new Map()
  });

  it("A MERGE OF THE VAULT'S NOTES IS RELAYED AS THE VAULT'S OWN COINS, AND ANSWERS ITS TRANSACTION", async () => {
    w.payoutShape = aMerge();
    /* RED WHEN: the merge route is missing, sends under another arrival, or drops the hash. */
    const r = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/merge`, 'ada', 'POST', { tx: PAYOUT_TX });
    expect(r).toEqual({ status: 200, body: { txRef: 'r-pay', transactionHash: 'fe'.repeat(32) } });
    expect(arrivals).toEqual(['proven-moving-the-vaults-own-coins']);
    expect(w.sent).toEqual(["a merge of a vault's notes"]);
  });

  it('THE MERGE ROUTE PAYS NO FEE FOR A PAYMENT, A MERGE OF ANOTHER VAULT, A VAULT IT CANNOT VOUCH FOR, OR A NON-MEMBER', async () => {
    /* RED WHEN: the merge route hands its transaction to any reader but the merge's, or for any vault but this one. */
    w.payoutShape = aPayout();
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/merge`, 'ada', 'POST', { tx: PAYOUT_TX })).toMatchObject({
      status: 422,
      body: { nothingWasSent: true, error: expect.stringMatching(/^this is not a merge of this vault's own notes/) }
    });
    w.payoutShape = aMerge(hex(0xaa));
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/merge`, 'ada', 'POST', { tx: PAYOUT_TX })).toMatchObject({
      status: 422,
      body: { nothingWasSent: true }
    });
    /* RED WHEN: the route stops asking what the chain shows of the vault before it pays the fee. */
    w.payoutShape = aMerge();
    w.startedNow = false;
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/merge`, 'ada', 'POST', { tx: PAYOUT_TX })).toMatchObject({
      status: 409,
      body: {
        nothingWasSent: true,
        error: expect.stringMatching(/^this service pays no fee for a merge of this vault's notes:/)
      }
    });
    w.startedNow = true;
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/merge`, 'carol', 'POST', { tx: PAYOUT_TX })).status).toBe(
      404
    );
    expect(w.sent).toEqual([]);
  });

  it("WHAT A PAYMENT IS BUILT ON IS READ FOR THIS VAULT AND THIS COMPANY'S ACCOUNT, AT ONE BLOCK", async () => {
    /* RED WHEN: the state is read for any other pair, or the block is dropped from the answer. */
    const r = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout-state`, 'ada');
    expect(r).toEqual({
      status: 200,
      body: {
        vault: VAULT,
        account: hex(0xc0),
        blockHash: 'B',
        vaultState: 'dg==',
        zswapState: 'eg==',
        parameters: 'cA==',
        accountState: 'YQ=='
      }
    });
    expect(w.asked).toEqual(['state of ab and c0']);
    w.payoutState = async () => null;
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout-state`, 'ada')).status).toBe(409);
    w.payoutState = async () => {
      throw new Error('the indexer did not answer');
    };
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout-state`, 'ada')).toMatchObject({
      status: 503,
      body: { error: expect.stringMatching(/the indexer did not answer/) }
    });
    w.payoutState = undefined;
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/payout-state`, 'ada')).status).toBe(503);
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

  it("A TRANSACTION'S EVENTS ARE READ ONLY BY ITS HASH, AND A READER THAT CANNOT ANSWER SAYS WHICH KIND OF NO", async () => {
    const tx = hex(0x0e);
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/events/${tx}`, 'ada')).toEqual({
      status: 200,
      body: { events: [{ transactionHash: tx, details: { tag: 'zswapOutput', mtIndex: '7' } }] }
    });
    /* RED WHEN: the hash is not checked before the chain is asked. */
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/events/${'0e'.repeat(33)}`, 'ada')).status).toBe(400);
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/events/not-a-hash`, 'ada')).status).toBe(400);
    expect(w.asked).toEqual(['events of 0e']);
    w.eventsOf = async () => {
      throw Object.assign(new Error('not yet'), { name: 'NoteIndexUnreadable' });
    };
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/events/${tx}`, 'ada')).toMatchObject({
      status: 503,
      body: { error: 'not yet', kind: 'NoteIndexUnreadable' }
    });
  });

  it("THE TRANSACTION THAT CREATED AN OUTPUT IS LOOKED FOR IN THIS VAULT'S HISTORY, BY THE OUTPUT'S COMMITMENT ALONE", async () => {
    const out = hex(0x0c);
    /* RED WHEN: the route asks any vault's history but the one in its address, or drops the events from the answer. */
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/created/${out.toUpperCase()}`, 'ada')).toEqual({
      status: 200,
      body: {
        found: true,
        transactionHash: hex(0x0e),
        events: [
          {
            transactionHash: hex(0x0e),
            details: { tag: 'zswapOutput', commitment: out, contract: VAULT, mtIndex: '7' }
          }
        ]
      }
    });
    /* RED WHEN: nothing found is answered as an error, or as a transaction. */
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/created/${hex(0x0d)}`, 'ada')).toEqual({
      status: 200,
      body: { found: false }
    });
    /* RED WHEN: the commitment is not checked before the chain is asked. */
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/created/${'0c'.repeat(33)}`, 'ada')).status).toBe(400);
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/created/not-a-commitment`, 'ada')).status).toBe(400);
    expect(w.asked).toEqual([`created 0c in ${VAULT.slice(0, 2)}`, `created 0d in ${VAULT.slice(0, 2)}`]);
    w.createdBy = async () => {
      throw Object.assign(new Error('not yet'), { name: 'NoteIndexUnreadable' });
    };
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/created/${out}`, 'ada')).toMatchObject({
      status: 503,
      body: { error: 'not yet', kind: 'NoteIndexUnreadable' }
    });
    w.createdBy = undefined;
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/created/${out}`, 'ada')).status).toBe(503);
  });
});

describe("THE VAULT'S NOTES ARE VOUCHED FOR ONLY WHEN READ OFF A LEDGER OF THIS BUILD'S SHAPE", () => {
  const view = async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    return w.call(`/api/accounts/acc_1/vaults/${VAULT}/chain`, 'ada');
  };

  it("says so beside the notes when the ledger is this build's", async () => {
    const v = await view();
    /* RED WHEN: the view stops saying whether its notes were read off this build's ledger - a device then cannot tell. */
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ notes: [hex(0x5a)], notesFromThisBuild: true });
    expect(v.body.notesWhy).toBeUndefined();
  });

  it('says not, and why, when the ledger is another shape, and keeps the rest of the view', async () => {
    w.ledgerIsThisBuilds = async () => {
      throw new Error("this vault's ledger holds 4 fields where this build's holds 5");
    };
    const v = await view();
    /* RED WHEN: a ledger of another shape is vouched for - a device then compares its record with some other field. */
    expect(v.status).toBe(200);
    expect(v.body.notesFromThisBuild).toBe(false);
    expect(v.body.notesWhy).toMatch(/holds 4 fields where this build's holds 5/u);
    /* RED WHEN: the whole view is refused - handing a vault over and depositing read it too, and they gate on shape themselves. */
    expect(v.body).toMatchObject({ onChain: true, notes: [hex(0x5a)] });
  });

  it('does not vouch when the chain reader has no way to check', async () => {
    w.ledgerIsThisBuilds = undefined;
    const v = await view();
    /* RED WHEN: a reader that cannot check is read as one that checked. */
    expect(v.body.notesFromThisBuild).toBe(false);
    expect(v.body.notesWhy).toMatch(
      /not set up to check how a vault is laid out.*Whoever runs the service turns that check on$/su
    );
  });
});

describe("THE VAULT'S VIEW SAYS WHAT IT HOLDS IN PUBLIC MONEY", () => {
  const NIGHT = 'ab'.repeat(32);
  const OTHER = 'cd'.repeat(32);
  const view = async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    return w.call(`/api/accounts/acc_1/vaults/${VAULT}/chain`, 'ada');
  };

  it("lists every public token the vault's state holds, with its amount as a whole number", async () => {
    w.vaultBalance = new Map<unknown, bigint>([
      [{ tag: 'unshielded', raw: OTHER }, 5n],
      [{ tag: 'dust' }, 9n],
      [{ tag: 'unshielded', raw: NIGHT }, 12_000_000n]
    ]);
    const v = await view();
    /* RED WHEN the view leaves the balance out, lists the fee token, or sends an amount a page reads as a float. */
    expect(v.status).toBe(200);
    expect(v.body.publicBalances).toEqual([
      { token: NIGHT, amount: '12000000' },
      { token: OTHER, amount: '5' }
    ]);
    expect(v.body.publicBalancesWhy).toBeUndefined();
  });

  it('sends an EMPTY list for a vault whose balance holds no public token', async () => {
    w.vaultBalance = new Map();
    /* RED WHEN an empty balance is sent as unreadable. */
    expect((await view()).body.publicBalances).toEqual([]);
  });

  it('says why, and sends no list, when the state carries no balance it can read, and keeps the rest of the view', async () => {
    const v = await view();
    /* RED WHEN an unreadable balance is sent as an empty list: a page would then show a funded vault as holding nothing. */
    expect(v.body.publicBalances).toBeUndefined();
    expect(v.body.publicBalancesWhy).toMatch(/carries no balance this client can read.*does not mean it is empty/su);
    /* RED WHEN one unreadable part refuses the whole view, which a handover and a deposit read too. */
    expect(v.body).toMatchObject({ onChain: true, notes: [hex(0x5a)] });
  });

  it('says only that it could not read it when the read fails some other way, and passes on no raw error', async () => {
    w.vaultBalance = new (class extends Map<unknown, bigint> {
      override [Symbol.iterator](): MapIterator<[unknown, bigint]> {
        throw new Error('iterator exploded at 0x1f');
      }
    })();
    const v = await view();
    /* RED WHEN any exception's own message is sent to the page as the reason. */
    expect(v.body.publicBalances).toBeUndefined();
    expect(v.body.publicBalancesWhy).toBe('this service could not read what the vault holds in public money');
  });
});
