// @vitest-environment jsdom
import * as runtime from '@midnight-ntwrk/compact-runtime';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { firstPayKeyFor, seatKeysFor } from 'midnight-identity/profile/seat-keys';
import * as accountModule from 'vaults-contracts/account';
import { provingKeysHere } from 'vaults-contracts/test/keys-on-disk';
import { fromHex, type Hex, toHex } from 'vaults-core/core/crypto.js';
import { sealingKeyPairOf } from 'vaults-core/midnight/on-chain-seal.js';
import { payKeyOpenerOf } from 'vaults-core/midnight/on-chain-seal-opened.js';
import { wrapsSealedTo } from 'vaults-core/midnight/pay-key-wraps.js';
import { describe, expect, it } from 'vitest';

import { foundingSeatOf } from '../keyring/founding-seat.js';
import {
  aCompanyToFinish,
  type CompanyToFinish,
  type Did,
  type Serves
} from './a-company-created-over-a-test-chain.test-support.js';

/*
 * A company's account created by its founding signer's wallet: every transaction built, sent and followed there, our service
 * only told of it and asked for its fees, and a press cut anywhere taken up again by the next one.
 */
type World = CompanyToFinish;

/** The founding seat's copies of the pay key on the chain, opened with the key its words make. */
const payKeysOpened = async (w: World): Promise<(string | null)[]> => {
  const account = w.chain.deploys[0]!;
  const held = w.chain.contract(account)!;
  const fields = accountModule.ledger(runtime.ContractState.deserialize(held.serialize()).data);
  const { leaf } = await foundingSeatOf(w.identity, w.label);
  const own = sealingKeyPairOf(seatKeysFor(w.identity, w.label, 0).sealingSeed);
  return wrapsSealedTo(fields, fromHex(leaf)).map(payKeyOpenerOf(own.secretKey, { account: account as Hex, leaf }));
};

/** The company as the chain holds it: one account, every step on it, and the founding seat's seal of the first pay key. */
const finishedOnce = async (w: World): Promise<void> => {
  /* RED WHEN: a company taken up again is given a second account. */
  expect(w.chain.deploys).toHaveLength(1);
  expect(w.chain.contract(w.chain.deploys[0]!)!.maintenanceAuthority.counter).toBe(2n);
  /* RED WHEN: the seat seals another key than the company's first pay key, or to another key than its own. */
  expect(await payKeysOpened(w)).toEqual([toHex(firstPayKeyFor(w.identity, w.label))]);
  /* RED WHEN: what was kept of the creation stays in the saved keys of a finished company, or the seat goes with it. */
  expect(w.keysNow().creations?.[w.accountId]).toBeUndefined();
  expect(w.keysNow().accounts[w.accountId]).toBeDefined();
};

const WHOLE: readonly Did[] = [
  'recorded',
  'fee account-deploy',
  'sent account-deploy',
  'fee creation-step',
  'sent creation-step',
  'fee creation-step',
  'sent creation-step',
  'fee account-call',
  'sent account-call'
];
const leaving = (did: readonly Did[]): Did[] => did.filter((d) => d !== 'kept');

describe.skipIf(!provingKeysHere())(
  "A COMPANY CREATED FROM ITS FOUNDER'S WALLET [needs contracts/managed/keys; `npm run compact` builds them]",
  { timeout: 120_000 },
  () => {
    it('is recorded, then sent step by step with our service paying, and the page is handed nothing to send', async () => {
      const w = await aCompanyToFinish();
      const pressed = await w.press();
      expect(pressed).toMatchObject({ ended: 'done', step: 3, asked: [] });
      /* RED WHEN: a payer is asked, or anything is sent, before our service holds the creation; or a step is sent twice or out of turn. */
      expect(leaving(pressed.did)).toEqual(WHOLE);
      /* RED WHEN: a transaction leaves before the keys that carry the creation on are kept. */
      expect(pressed.did.indexOf('kept')).toBeLessThan(pressed.did.indexOf('recorded'));
      expect(new Set(pressed.paths)).toEqual(
        new Set(['POST /api/accounts/:record/creation', 'POST /api/accounts/:record/fee'])
      );
      expect(w.service.holds).not.toBeNull();
      await finishedOnce(w);
      expect(w.keysNow().pins?.[w.label]).toMatchObject({ account: w.chain.deploys[0], from: 'created' });
    });

    it('a deploy built for another founding key is refused as not the account this wallet makes, and nothing is kept or sent', async () => {
      const w = await aCompanyToFinish();
      const { build } = w.reach;
      const other = committeeKeyFor(w.identity, drawCompanyLabel());
      const foundingKey = { tag: String(other.tag), value: String(other.value) };
      Object.assign(w.reach, {
        build: (ask: Parameters<typeof build>[0]) =>
          build(Object.assign({}, ask, ask.ask === 'account-deploy' ? { foundingKey } : {}))
      });
      const pressed = await w.press();
      /* RED WHEN: the account as made is not checked, so a deploy held by another key is signed for and sent. */
      expect(pressed.says).toMatchObject({ key: 'act.finish-company.why.deploy-not-as-made' });
      expect(pressed.did).toEqual([]);
    });

    it('saved keys the page does not keep stop the creation before our service or any payer hears of it', async () => {
      const w = await aCompanyToFinish();
      w.page.keeps = false;
      /* RED WHEN: an account is sent whose creation was not kept, so no later press can finish it. */
      expect(await w.press()).toMatchObject({ ended: 'stopped', step: 1, did: [] });
      expect(w.chain.deploys).toEqual([]);
    });

    it("paid wholly from the person's own DUST, it is recorded with us all the same", async () => {
      const w = await aCompanyToFinish();
      w.service.pays = 'refuses';
      w.person.paysTheFee = true;
      const pressed = await w.press();
      expect(pressed.ended).toBe('done');
      /* RED WHEN: the person is not told why they are asked to pay, or a company they paid for is unknown to our service. */
      expect(pressed.asked[0]?.map((l) => l.key)).toContain('act.fee.sponsor-said');
      expect(w.service.holds).not.toBeNull();
      await finishedOnce(w);
    });

    for (const fails of ['fails', 'unreached'] as const)
      it(`a first deploy our service does not record (${fails}) stops before any payer, and the next press carries it on`, async () => {
        const w = await aCompanyToFinish();
        w.service.records = fails;
        const pressed = await w.press();
        /* RED WHEN: a company is put on the chain at an address our service was never told. */
        expect(leaving(pressed.did)).toEqual(['recorded']);
        expect(pressed).toMatchObject({
          ended: 'stopped',
          step: 1,
          says: { key: 'act.finish-company.why.not-recorded' }
        });
        expect(w.chain.deploys).toEqual([]);
        w.service.records = 'as-it-should';
        expect((await w.press()).ended).toBe('done');
        await finishedOnce(w);
      });

    it('our service saying it recorded what it did not stops nothing: its own payer refuses, and own DUST pays', async () => {
      const w = await aCompanyToFinish();
      w.service.records = 'lies';
      w.person.paysTheFee = true;
      const pressed = await w.press();
      /* RED WHEN: a service that lies about the record can keep a company from being created. */
      expect(pressed.ended).toBe('done');
      expect(w.service.holds).toBeNull();
      await finishedOnce(w);
    });

    /* Every place a press can be cut once our service has recorded the creation, and what fails of the service from there on. */
    const CUTS: readonly (readonly [Did, number])[] = [
      ['recorded', 1],
      ['fee account-deploy', 1],
      ['sent account-deploy', 1],
      ['fee creation-step', 1],
      ['sent creation-step', 1],
      ['fee creation-step', 2],
      ['sent creation-step', 2],
      ['fee account-call', 1],
      ['sent account-call', 1]
    ];
    for (const [at, nth] of CUTS)
      it(`the window closed at "${at}" (${nth}): the next press finishes the same company, our service well`, async () => {
        const w = await aCompanyToFinish();
        const cut = await w.press({ cutAt: at, nth });
        expect(cut.ended).toBe('stopped');
        const again = await w.press();
        /* RED WHEN: a press cut anywhere leaves a company no later press can finish. */
        expect(again).toMatchObject({ ended: 'done', says: null });
        await finishedOnce(w);
      });

    for (const [at, nth] of CUTS.slice(1))
      for (const then of ['fails', 'unreached', 'lies'] satisfies Serves[])
        it(`the window closed at "${at}" (${nth}), and our service ${then} from then on: own DUST finishes it`, async () => {
          const w = await aCompanyToFinish();
          await w.press({ cutAt: at, nth });
          w.service.records = then;
          w.service.pays = then;
          w.person.paysTheFee = true;
          const again = await w.press();
          /* RED WHEN: once a company's deploy was recorded, our service can stop it by failing, by silence or by a lie. */
          expect(again).toMatchObject({ ended: 'done' });
          await finishedOnce(w);
        });

    it('the window closed before it heard that our service recorded the deploy: while the service fails, nothing is sent', async () => {
      const w = await aCompanyToFinish();
      await w.press({ cutAt: 'recorded' });
      w.service.records = 'fails';
      w.person.paysTheFee = true;
      /* RED WHEN: a deploy this wallet never heard recorded is taken as recorded. */
      expect((await w.press()).says).toMatchObject({ key: 'act.finish-company.why.not-recorded' });
      expect(w.chain.deploys).toEqual([]);
      w.service.records = 'as-it-should';
      expect((await w.press()).ended).toBe('done');
      await finishedOnce(w);
    });

    for (const [at, nth] of [
      ['sent account-deploy', 0],
      ['sent creation-step', 1],
      ['sent creation-step', 2],
      ['sent account-call', 3]
    ] as const)
      it(`"${at}" taken in with no answer says it may be sent, never that it was not, and is not sent over once it lands (${nth})`, async () => {
        const w = await aCompanyToFinish();
        w.network.push(...Array.from({ length: nth }, () => 'lands' as const), 'waits');
        const pressed = await w.press();
        /* RED WHEN: a step that may still land is told as not sent, or the person is not told to press again. */
        expect(pressed).toMatchObject({ ended: 'stopped', says: { key: 'act.finish-company.why.may-be-sent' } });
        w.chain.poolLands();
        const again = await w.press();
        expect(again.ended).toBe('done');
        /* RED WHEN: a step the chain already shows is paid for and sent again. */
        expect(again.did.filter((d) => d.startsWith('sent'))).toHaveLength(3 - nth);
        await finishedOnce(w);
      });

    it('a step that landed and that the indexer does not show yet is waited for, never sent twice', async () => {
      const w = await aCompanyToFinish();
      const { account } = w.reach.chain;
      let before: Awaited<ReturnType<typeof account>> = null;
      Object.assign(w.reach.chain, {
        /* One read behind the chain, as an indexer still taking in the newest block. */
        account: async (a: string) => {
          const now = await account(a);
          const shown = before ?? now;
          before = now;
          return shown;
        }
      });
      const pressed = await w.press();
      expect(pressed.ended).toBe('done');
      /* RED WHEN: a later step is paid for and sent again while the chain takes it in. */
      expect(pressed.did.filter((d) => d === 'sent creation-step')).toHaveLength(2);
      await finishedOnce(w);
    });

    it('a step that landed though the connection dropped is taken as landed', async () => {
      const w = await aCompanyToFinish();
      w.network.push('lands-unsaid', 'lands-unsaid', 'lands-unsaid', 'lands-unsaid');
      expect((await w.press()).ended).toBe('done');
      await finishedOnce(w);
    });

    it('a copy sent again after an earlier one landed first is refused by the network, and the creation goes on', async () => {
      const w = await aCompanyToFinish();
      w.network.push('waits');
      await w.press();
      const [first] = w.chain.pool;
      w.later(20);
      /* The earlier copy goes into a block just before the newer one reaches the node. */
      const { apply } = w.chain;
      let once = true;
      w.chain.apply = (tx, names) => {
        if (once) {
          once = false;
          apply.call(w.chain, first!.tx, first!.names);
        }
        return apply.call(w.chain, tx, names);
      };
      const again = await w.press();
      /* RED WHEN: the refusal of a second copy is told as a failure though the account is on the chain. */
      expect(again).toMatchObject({ ended: 'done', says: null });
      await finishedOnce(w);
    });

    it('one set aside keeps its keys and its account alone, and is finished from them if the account turns up', async () => {
      const w = await aCompanyToFinish();
      await w.press({ cutAt: 'sent account-deploy' });
      const account = w.chain.deploys[0]!;
      w.startedAgain();
      /* RED WHEN: a creation set aside loses the account it made, or still carries the transactions built for it. */
      expect(w.kept()).toMatchObject({ setAside: true, account, deploy: null, signed: null });
      expect(w.keysNow().accounts[w.accountId]).toBeDefined();
      const again = await w.press();
      /* RED WHEN: an account that turns up after all cannot be finished once its transactions were let go. */
      expect(again).toMatchObject({ ended: 'done', says: null });
      expect(leaving(again.did)).not.toContain('sent account-deploy');
      await finishedOnce(w);
    });

    it('one set aside whose account the chain does not show is never built a second time', async () => {
      const w = await aCompanyToFinish();
      await w.press({ cutAt: 'recorded' });
      w.startedAgain();
      const again = await w.press();
      /* RED WHEN: finishing one set aside builds a new deploy, a second company at another address. */
      expect(again.ended).not.toBe('done');
      expect(JSON.stringify(again.says)).toContain('set-aside-not-there');
      expect(w.chain.deploys).toEqual([]);
      expect(leaving(again.did)).toEqual([]);
    });

    it('a kept deploy short of life is built again for the same account, kept, recorded and only then sent', async () => {
      const w = await aCompanyToFinish();
      w.network.push('waits');
      await w.press();
      const before = w.kept()!.deploy!;
      w.chain.pool.length = 0;
      w.later(40);
      const cut = await w.press({ cutAt: 'recorded' });
      const after = w.kept()!.deploy!;
      /* RED WHEN: a deploy no block can take any more is sent again, or the one built in its place is another account. */
      expect(after.account).toBe(before.account);
      expect(after.tx).not.toBe(before.tx);
      expect(w.service.holds?.deploy).toBe(after.tx);
      expect(leaving(cut.did)).toEqual(['recorded']);
      expect((await w.press()).ended).toBe('done');
      await finishedOnce(w);
    });

    it('a newer copy our service did not keep, which may still land, is said so to the person with how long', async () => {
      const w = await aCompanyToFinish();
      w.network.push('waits');
      await w.press();
      w.chain.pool.length = 0;
      w.later(40);
      w.service.records = 'fails';
      w.network.push('waits');
      const pressed = await w.press();
      /* RED WHEN: another tab, told by our service that the older copy ran out, starts the company again with nobody warned. */
      expect(pressed.says).toMatchObject({
        key: 'act.finish-company.why.may-be-sent-unrecorded',
        values: { minutes: 35 }
      });
      w.chain.poolLands();
      expect((await w.press()).ended).toBe('done');
      await finishedOnce(w);
    });

    it("every time to live is judged by the chain's clock, and a step that did not land names a clock far from it", async () => {
      const w = await aCompanyToFinish(20);
      w.network.push('waits');
      const pressed = await w.press();
      expect(pressed.says).toMatchObject({ key: 'act.finish-company.why.clock-behind', values: { minutes: 20 } });
      const { tx } = w.kept()!.deploy!;
      w.chain.pool.length = 0;
      w.later(5);
      expect((await w.press({ cutAt: 'recorded' })).ended).toBe('stopped');
      /* RED WHEN: a deploy is built, or judged short of life, by this device's clock: it is five minutes old on the chain. */
      expect(w.kept()!.deploy!.tx).toBe(tx);
      expect((await w.press()).ended).toBe('done');
      await finishedOnce(w);
    });

    it('a person who pays no fee our service refused is told the step may be sent, and nothing is sent', async () => {
      const w = await aCompanyToFinish();
      w.service.pays = 'refuses';
      const pressed = await w.press();
      /* RED WHEN: bytes a payer held are said to have gone nowhere, or a no is not taken. */
      expect(pressed).toMatchObject({ ended: 'stopped', says: { key: 'act.finish-company.why.may-be-sent' } });
      expect(pressed.did).not.toContain('sent account-deploy');
      expect(w.chain.deploys).toEqual([]);
    });

    it('a later step nobody pays for is told as that step alone, after the steps that were paid', async () => {
      const w = await aCompanyToFinish();
      w.onEachPause(() => {
        w.service.pays = 'refuses';
      });
      const pressed = await w.press();
      expect(pressed.did).toContain('sent account-deploy');
      expect(pressed.says).toMatchObject({ key: 'act.finish-company.why.may-be-sent' });
      /* RED WHEN: a person whose first steps went through is told of the last one as if nothing had been paid. */
      expect(String(pressed.says?.values?.['says'])).toMatch(/for this step \(the steps before it went through/u);
    });

    it('with no account to send from, nothing leaves the wallet and it says so', async () => {
      const w = await aCompanyToFinish();
      const pressed = await w.press({ account: null });
      expect(pressed.says).toMatchObject({ key: 'act.finish-company.why.not-sent' });
      expect(leaving(pressed.did)).toEqual(['recorded']);
    });
  }
);
