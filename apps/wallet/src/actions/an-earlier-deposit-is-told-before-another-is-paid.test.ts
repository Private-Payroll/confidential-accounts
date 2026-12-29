/**
 * An earlier deposit kept on this device is told to the person before another is built or any payer asked, private and
 * public, by the wallet's own runner. The shared deposit steps are stood in; the looks, the question and the storage are real.
 */
import type { ActingChannel } from 'midnight-identity/profile/channel';
import { type ActRequest, intentShapeOf, writesIn } from 'midnight-identity/profile/request';
import { NIGHT } from 'vaults-core/core/assets.js';
import { createTranslator } from 'vaults-ui/i18n/provider';
import type * as PrivateDepositSettled from 'vaults-web-shared/private-deposit-settled.js';
import { publicDepositKept } from 'vaults-web-shared/public-deposits-in-flight.js';
import type * as VaultInfoHere from 'vaults-web-shared/vault-info-here.js';
import { standIn, THE_CHAINS_TIME } from 'vaults-web-shared/vault-operation.test-support.js';
import type * as VaultPrivateDeposit from 'vaults-web-shared/vault-private-deposit.js';
import type * as VaultPublicDeposit from 'vaults-web-shared/vault-public-deposit.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import EN from '../locales/en.json' with { type: 'json' };
import type { Asks } from './action-run-shapes.js';
import type { StepContext, Words } from './definition.js';
import {
  balance,
  builtTx,
  ctxWith,
  HELD,
  intentOf,
  keptHere,
  reachOf,
  reachWith,
  TOKEN,
  VAULT
} from './deposit-in-the-wallet.test-support.js';
import { runAction } from './run.js';

type Name = 'private-deposit' | 'public-deposit';
const t = vi.hoisted(() => ({
  order: [] as string[],
  /* How the private deposit kept on this device stands on the chain. */
  privately: 'owed-its-record' as 'arrived' | 'owed-its-record' | 'record-closed' | 'never-arrived' | 'may-arrive',
  /* The public deposits on their way the person was asked about, as the second step is told them. */
  asked: [] as string[],
  /* The coins kept here when the person was asked, as a private deposit's second step is told them. */
  coinsBefore: undefined as ReadonlySet<string> | undefined
}));
vi.mock('vaults-web-shared/vault-private-deposit.js', async (real) => ({
  ...(await real<typeof VaultPrivateDeposit>()),
  depositIntoCompanyVault: async (doors: VaultPrivateDeposit.DepositDoors) => {
    t.coinsBefore = doors.coinsBefore;
    t.order.push('another is built');
    return { note: { nonce: '01'.repeat(32), token: '9b'.repeat(32), value: 1n } };
  }
}));
vi.mock('vaults-web-shared/vault-public-deposit.js', async (real) => ({
  ...(await real<typeof VaultPublicDeposit>()),
  depositPubliclyIntoCompanyVault: async (doors: VaultPublicDeposit.PublicDepositDoors) => {
    t.asked = [...doors.shown];
    t.order.push('another is built');
    return { transactionHash: 'ab'.repeat(32) };
  }
}));
vi.mock('vaults-web-shared/private-deposit-settled.js', async (real) => ({
  ...(await real<typeof PrivateDepositSettled>()),
  earlierDepositHere: async (doors: PrivateDepositSettled.DepositSettlingDoors, vault: string) => {
    const kept = await doors.inFlight.get(vault);
    if (kept === null || kept.told === true) return null;
    return t.privately === 'may-arrive'
      ? { now: t.privately, until: 1, unread: false }
      : { now: t.privately, token: kept.coin.token, value: kept.coin.value, claim: kept.claim };
  },
  settleDepositInFlight: async () => {
    t.order.push('recorded');
    return { state: 'recorded' };
  }
}));
vi.mock('vaults-web-shared/vault-info-here.js', async (real) => ({
  ...(await real<typeof VaultInfoHere>()),
  vaultInfoHere: async () => ({ state: 'named', name: 'Payroll' })
}));
const { privateDepositAction } = await import('./private-deposit.js');
const { publicDepositAction } = await import('./public-deposit.js');

beforeEach(() => {
  t.order = [];
  t.privately = 'owed-its-record';
});
const english = createTranslator([{ tag: 'en', messages: EN }], 'en');

/** The action's own steps by the wallet's runner, the person answering `yes`; what they read, in order with what was done. */
const ranWith = async (
  name: Name,
  kept: ReturnType<typeof keptHere>,
  o: {
    yes?: boolean;
    shown?: 'landed' | 'refused' | 'not-seen' | 'not-known';
    blockTime?: number;
    amount?: string;
    token?: string;
  } = {}
) => {
  const read: { asks: Asks | undefined; text: string }[] = [];
  const intent = intentOf(name, { amount: o.amount ?? '1500000', token: o.token ?? TOKEN });
  const reach = reachOf({
    onDevice: kept.onDevice,
    builder: standIn<VaultBuilderClient>({
      vaultCallOnChain: async () =>
        o.shown === undefined || o.shown === 'not-seen'
          ? { of: 'not-seen' }
          : o.shown === 'not-known'
            ? { of: 'not-known', why: 'no result this can read' }
            : { of: o.shown, transactionHash: 'e1'.repeat(32) },
      accountPresence: async () => ({
        held: true,
        blockHeight: 1,
        blockTime: o.blockTime ?? THE_CHAINS_TIME,
        ttl: null
      })
    })
  });
  const handed = reachWith({ reachFor: async () => reach, balance: balance(builtTx(1n), []) });
  const action = name === 'private-deposit' ? privateDepositAction(handed) : publicDepositAction(handed);
  const { ended } = await runAction({
    definition: {
      ...action,
      steps: (i) =>
        action
          .steps(i)
          .filter((s) => !s.title.key.startsWith('act.upkeep.'))
          .map((s) => ({
            ...s,
            run: (c: StepContext) => s.run({ ...ctxWith(name, { intent }).ctx, confirm: c.confirm, signal: c.signal })
          }))
    },
    request: standIn<ActRequest>({ kind: 'act', nonce: 'n1', expiresAt: Date.now() + 600_000, intent }),
    channel: standIn<ActingChannel>({ step: () => true, answer: () => true }),
    held: HELD,
    stop: new AbortController().signal,
    confirm: async (lines: readonly Words[], _cut: AbortSignal, asks?: Asks) => {
      t.order.push('told');
      read.push({ asks, text: lines.map((l) => english.t(l.key, { ...(l.values ?? {}) })).join(' ') });
      return o.yes !== false;
    }
  });
  return { ended, read, order: t.order };
};
const publiclyKept = async (value = '5', token: string = TOKEN) => {
  const kept = keptHere();
  await publicDepositKept(
    kept.publicInFlight,
    VAULT,
    { token, value, transaction: 'T', timeToLive: THE_CHAINS_TIME },
    new Set()
  );
  return kept;
};
const privatelyKept = async (value = '7') => {
  const kept = keptHere();
  await kept.inFlight.claim(VAULT, {
    coin: { nonce: '01'.repeat(32), token: TOKEN, value },
    recordedAt: 0,
    timeToLive: THE_CHAINS_TIME
  });
  return kept;
};

describe('AN EARLIER DEPOSIT IS TOLD BEFORE ANOTHER IS BUILT OR PAID', () => {
  it('says a public one arrived, for the same amount or another, then asks, by either kind of deposit', async () => {
    for (const name of ['public-deposit', 'private-deposit'] as const)
      for (const amount of ['5', '9']) {
        t.order = [];
        const kept = await publiclyKept();
        const { ended, read, order } = await ranWith(name, kept, { shown: 'landed', amount });
        expect(ended.ended).toBe('done');
        /* RED WHEN: a second deposit is paid before the person was told the first one arrived. */
        expect(order, `${name} of ${amount}`).toEqual(['told', 'another is built']);
        /* RED WHEN: the question is put in the words of a read, which say nothing of an earlier deposit. */
        expect(read[0]?.asks).toBe('earlier');
        for (const part of ['title', 'lede', 'button', 'stop-why'])
          expect(EN).toHaveProperty([`act.confirm.earlier-${part}`]);
        expect(read[0]?.text).toMatch(/^Your earlier deposit of 5 of the token 9b.* arrived in this vault\./u);
        expect(read[0]?.text).toContain(`Do you still want to put another ${amount} of the token`);
        expect((await kept.publicInFlight.get(VAULT))?.deposits.map((d) => d.over)).toEqual([true]);
      }
  });

  it('puts nothing more in on a no, and the record goes since the person was shown it', async () => {
    const kept = await publiclyKept();
    const { ended, order } = await ranWith('public-deposit', kept, { shown: 'landed', yes: false });
    expect([ended.ended, ended.why]).toEqual(['stopped', 'stopped']);
    expect(order).toEqual(['told']);
    expect((await kept.publicInFlight.get(VAULT))?.deposits.map((d) => d.over)).toEqual([true]);
  });

  it('one the network lists and does not say the end of is told as that, and stays kept', async () => {
    const kept = await publiclyKept();
    const { read, order } = await ranWith('public-deposit', kept, {
      shown: 'not-known',
      blockTime: THE_CHAINS_TIME + 60 * 60_000
    });
    expect(order).toEqual(['told', 'another is built']);
    /* RED WHEN: the deposit the person said yes to going beside stops the one they asked for. */
    expect(t.asked).toEqual(['T']);
    /* RED WHEN: a deposit that may be in the vault is told as one that never will be, and its record goes. */
    expect(read[0]?.text).toMatch(/lists your earlier deposit of 5 .* does not say how it ended/u);
    expect((await kept.publicInFlight.get(VAULT))?.deposits).toHaveLength(1);
  });

  it('says NIGHT in its own unit', async () => {
    const { read } = await ranWith('public-deposit', await publiclyKept('2500000', NIGHT), {
      shown: 'landed',
      token: NIGHT,
      amount: '1000000'
    });
    expect(read[0]?.text).toMatch(/^Your earlier deposit of 2\.5 NIGHT .* another 1 NIGHT /u);
  });

  it('says one the chain refused, or that is past its end, never went in, and goes on when the person does', async () => {
    for (const how of [{ shown: 'refused' as const }, { blockTime: THE_CHAINS_TIME + 60 * 60_000 }]) {
      t.order = [];
      const { read, order } = await ranWith('public-deposit', await publiclyKept(), how);
      expect(order).toEqual(['told', 'another is built']);
      expect(read[0]?.text).toMatch(
        /did not go into this vault, and now it never will\. Do you still want to put 1500000/u
      );
      expect(read[0]?.text).not.toMatch(/arrived/u);
    }
  });

  it('records private money found landed whether the person says yes or no, and asks once', async () => {
    const no = await privatelyKept();
    /* RED WHEN: money that arrived stays out of the vault's record because the person put no more in. */
    expect((await ranWith('private-deposit', no, { yes: false })).order).toEqual(['told', 'recorded']);
    t.order = [];
    const yes = await privatelyKept();
    const { read, order } = await ranWith('private-deposit', yes);
    /* The deposit itself records it, before it chooses a coin, once the kept record says the person was told. */
    expect(order).toEqual(['told', 'another is built']);
    expect((await yes.inFlight.get(VAULT))?.told).toBe(true);
    expect(read[0]?.text).toMatch(/Your earlier deposit of 7 .*writes it there whether you put more in or press Stop/u);
  });

  it('tells a private one before a public deposit, writes nothing of it, and keeps it for the next private one', async () => {
    const kept = await privatelyKept();
    const { read, order } = await ranWith('public-deposit', kept);
    expect(order).toEqual(['told', 'another is built']);
    expect(read[0]?.text).toMatch(/It is not lost: this wallet writes it there when you next make a private deposit/u);
    expect(await kept.inFlight.get(VAULT)).toMatchObject({ told: true });
    t.order = [];
    /* RED WHEN: the person is told of the same deposit again each time. */
    expect((await ranWith('public-deposit', kept)).order).toEqual(['another is built']);
  });

  it("says one arrived whose vault's record does not open for this seat yet, and a public deposit goes on", async () => {
    t.privately = 'record-closed';
    const { read, order } = await ranWith('public-deposit', await privatelyKept());
    expect(order).toEqual(['told', 'another is built']);
    expect(read[0]?.text).toMatch(
      /earlier deposit of 7 .* arrived in this vault\. This wallet can't open the vault's record/u
    );
  });

  it('hands a private deposit the coins kept here as the person was asked, so one that lands meanwhile is seen', async () => {
    const kept = await privatelyKept();
    const coin = { nonce: '0c'.repeat(32), token: TOKEN, value: '7' };
    await kept.coins.keep(VAULT, [coin]);
    await ranWith('private-deposit', kept);
    /* RED WHEN: nothing is compared at the claim, and the same money goes in twice from two tabs. */
    expect(t.coinsBefore).toEqual(new Set([coin.nonce]));
  });

  it('refuses a private deposit for its own one still on its way before it asks about a public one', async () => {
    t.privately = 'may-arrive';
    const kept = await privatelyKept();
    await publicDepositKept(
      kept.publicInFlight,
      VAULT,
      {
        token: TOKEN,
        value: '5',
        transaction: 'T',
        timeToLive: THE_CHAINS_TIME
      },
      new Set()
    );
    for (const shown of ['not-seen', 'landed'] as const) {
      const { ended, order } = await ranWith('private-deposit', kept, { shown });
      /* RED WHEN: the person says yes beside a public deposit, and is then refused for the private one. */
      expect(order).toEqual([]);
      expect(ended).toMatchObject({ ended: 'stopped', refused: 'act.private-deposit.why.not-made' });
    }
    expect((await kept.publicInFlight.get(VAULT))?.deposits).toHaveLength(1);
  });

  it('settles no earlier private one from a public deposit, however it ended, since its call list files nothing', async () => {
    for (const how of ['owed-its-record', 'arrived', 'never-arrived'] as const)
      for (const yes of [true, false]) {
        t.order = [];
        t.privately = how;
        const { ended, order } = await ranWith('public-deposit', await privatelyKept(), { yes });
        /* RED WHEN: a public deposit settles a private one by a route its call list does not hold, and stops with no words. */
        expect(order, how).toEqual(yes ? ['told', 'another is built'] : ['told']);
        expect(ended.ended, how).toBe(yes ? 'done' : 'stopped');
      }
    const writes = intentShapeOf('public-deposit')!.calls!.filter((c) => writesIn(c) && c.path.includes('/records'));
    expect(writes).toEqual([]);
  });

  it('leaves the record where the action was stopped before the person answered', async () => {
    const kept = await publiclyKept();
    const stop = new AbortController();
    const { ctx } = ctxWith('public-deposit', {
      signal: stop.signal,
      confirm: async () => {
        stop.abort();
        throw new (await import('./run.js')).ActionStopped('stopped');
      }
    });
    const reach = reachOf({
      onDevice: kept.onDevice,
      builder: standIn<VaultBuilderClient>({
        vaultCallOnChain: async () => ({ of: 'landed', transactionHash: 'e1'.repeat(32) }),
        accountPresence: async () => ({ held: true, blockHeight: 1, blockTime: THE_CHAINS_TIME, ttl: null })
      })
    });
    const action = publicDepositAction(reachWith({ reachFor: async () => reach }));
    await expect(action.steps(intentOf('public-deposit'))[0]!.run(ctx)).rejects.toThrow();
    /* RED WHEN: a window put away unread takes the record of the earlier deposit with it. */
    expect((await kept.publicInFlight.get(VAULT))?.deposits).toHaveLength(1);
  });
});
