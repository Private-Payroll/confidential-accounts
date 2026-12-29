/**
 * A public deposit is made whole in the wallet, from one coin of the account picked, and is kept before anybody is asked for
 * its fee. The shared deposit step is stood in, so each door the wallet hands it is tried.
 */
import { NIGHT } from 'vaults-core/core/assets.js';
import { publicDepositKept } from 'vaults-web-shared/public-deposits-in-flight.js';
import type * as VaultInfoHere from 'vaults-web-shared/vault-info-here.js';
import { standIn, THE_CHAINS_TIME } from 'vaults-web-shared/vault-operation.test-support.js';
import type * as VaultPublicDeposit from 'vaults-web-shared/vault-public-deposit.js';
import type { PublicDepositDoors, PublicDepositMoney } from 'vaults-web-shared/vault-public-deposit.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NoOneCoinCovers } from '../chain/balance-refused.js';
import { OwnFeeNotPaid } from '../chain/paid-from-own-dust.js';
import EN from '../locales/en.json' with { type: 'json' };
import { type Held, StepRefused } from './definition.js';
import {
  ACCOUNT,
  balance,
  builderAt,
  builtTx,
  ctxWith,
  HELD,
  intentOf,
  keptHere,
  LABEL,
  MONEY,
  reachOf,
  reachWith,
  refusalOfRun,
  TOKEN,
  VAULT
} from './deposit-in-the-wallet.test-support.js';

const t = vi.hoisted(() => ({
  run: null as null | ((doors: PublicDepositDoors, vault: string, money: PublicDepositMoney) => Promise<unknown>),
  named: { state: 'named', name: 'Payroll' } as unknown
}));
vi.mock('vaults-web-shared/vault-public-deposit.js', async (real) => ({
  ...(await real<typeof VaultPublicDeposit>()),
  depositPubliclyIntoCompanyVault: (doors: PublicDepositDoors, vault: string, money: PublicDepositMoney) =>
    t.run!(doors, vault, money)
}));
vi.mock('vaults-web-shared/vault-info-here.js', async (real) => ({
  ...(await real<typeof VaultInfoHere>()),
  vaultInfoHere: async () => t.named
}));

const { publicDepositAction } = await import('./public-deposit.js');
const { DepositNotSent, DepositNotYetSeen, DepositRefusedOnChain } =
  await import('vaults-web-shared/private-deposit-in-flight.js');

const NAME = 'public-deposit';
const HASH = 'AB'.repeat(32);
const UNTIL = THE_CHAINS_TIME + 60_000;
const en: Record<string, string> = EN;
beforeEach(() => {
  t.run = async () => ({ transactionHash: HASH });
  t.named = { state: 'named', name: 'Payroll' };
});

const pressed = async (kept = keptHere(), blockTime?: number, pays = balance(builtTx(1n), [])) => {
  const { ctx, told, confirmed } = ctxWith(NAME);
  const reach = reachOf({ builder: builderAt(blockTime), onDevice: kept.onDevice });
  const action = publicDepositAction(reachWith({ reachFor: async () => reach, balance: pays }));
  return { refused: await refusalOfRun(action, NAME, ctx), told, confirmed, kept, reach };
};
const stoppedBy = async (e: Error) => {
  t.run = async () => {
    throw e;
  };
  const { refused, told } = await pressed();
  if (!(refused instanceof StepRefused)) throw new Error('the step was expected to refuse', { cause: refused });
  return { refused, told };
};

describe('WHAT THE WINDOW SAYS OF A PUBLIC DEPOSIT BEFORE THE PASSKEY', () => {
  it('names the amount, the vault as the page calls it, that all of it is public, and the one coin it needs', async () => {
    const shown = await publicDepositAction(reachWith()).shown(intentOf(NAME));
    /* RED WHEN: its fee question speaks of later fees, though it sends one transaction. */
    expect(publicDepositAction(reachWith()).sendsOnce).toBe(true);
    const keys = shown.map((l) => l.key.replace('act.public-deposit.shown.', ''));
    expect(keys).toEqual([
      'amount',
      'act.vault.shown.called-checked',
      'public',
      'pays',
      'one-coin',
      'own-fee',
      'vault-check',
      'kept'
    ]);
    /* RED WHEN: the vault's raw address, which nobody can compare, is what the person approves. */
    expect(JSON.stringify(shown)).not.toContain(VAULT);
    for (const { key } of shown) expect(en[key], key).toBeTruthy();
  });

  it('shows NIGHT in its own units, and says it stops generating DUST here', async () => {
    const shown = await publicDepositAction(reachWith()).shown(intentOf(NAME, { token: NIGHT, amount: '2500000' }));
    /* RED WHEN: NIGHT is shown as millions of its smallest unit, or its lost DUST is left unsaid. */
    expect(shown[0]).toMatchObject({ key: 'act.public-deposit.shown.amount-night', values: { night: '2.5' } });
    expect(shown.map((l) => l.key)).toContain('act.public-deposit.shown.night-stops-dust');
  });

  it('refuses before anything is read an amount of nothing, or a wallet with no account chosen', async () => {
    const action = publicDepositAction(reachWith());
    const held = standIn<Held>(HELD);
    expect(await action.check(intentOf(NAME), held)).toBeNull();
    /* RED WHEN: a deposit of nothing is built and paid, or one is paid from an account the person did not choose. */
    expect((await action.check(intentOf(NAME, { amount: '0' }), held))?.key).toBe('act.public-deposit.why.nothing');
    expect((await action.check(intentOf(NAME), { ...held, account: undefined }))?.key).toBe(
      'act.public-deposit.why.no-account'
    );
  });
});

describe('A DEPOSIT INTO A VAULT WITH ANOTHER STILL OPEN', () => {
  const kept = async (publicly: boolean) => {
    const k = keptHere();
    if (publicly)
      await publicDepositKept(
        k.publicInFlight,
        VAULT,
        {
          token: TOKEN,
          value: '5',
          transaction: 'T',
          timeToLive: THE_CHAINS_TIME
        },
        new Set()
      );
    return k;
  };

  it('asks the person first while a public one may still land, and says once that it never did when a block is past its end', async () => {
    const open = await kept(true);
    /* RED WHEN: the same money is put in twice with nobody asked. */
    expect((await pressed(open, THE_CHAINS_TIME)).confirmed).toEqual([['act.deposit.confirm.still-open']]);
    expect(en['act.deposit.confirm.still-open']).toMatch(/If you go on and both arrive, the vault holds both/u);
    /* RED WHEN: a deposit that can no longer land goes on being asked about as one that may, or is let go unsaid. */
    expect((await pressed(open, THE_CHAINS_TIME + 60 * 60_000)).confirmed).toEqual([
      ['act.deposit.confirm.never-arrived', 'act.deposit.confirm.again']
    ]);
    expect((await open.publicInFlight.get(VAULT))?.deposits.map((d) => d.over)).toEqual([true]);
    expect((await pressed(open, THE_CHAINS_TIME + 60 * 60_000)).confirmed).toEqual([]);
  });

  it('asks the person first while a private one may still land', async () => {
    const k = await kept(false);
    await k.inFlight.claim(VAULT, {
      coin: { nonce: '01'.repeat(32), token: TOKEN, value: '5' },
      recordedAt: 0,
      timeToLive: THE_CHAINS_TIME
    });
    /* RED WHEN: money goes in publicly beside a private deposit still on its way with nobody asked. */
    expect((await pressed(k)).confirmed).toEqual([['act.deposit.confirm.still-open']]);
    expect(await k.inFlight.get(VAULT)).not.toBeNull();
  });

  it('a person who does not confirm builds nothing', async () => {
    let built = 0;
    t.run = async () => {
      built += 1;
      return { transactionHash: HASH };
    };
    const no = new Error('the person stopped it');
    const { ctx } = ctxWith(NAME, {
      confirm: async () => {
        throw no;
      }
    });
    const k = await kept(true);
    const action = publicDepositAction(reachWith({ reachFor: async () => reachOf({ onDevice: k.onDevice }) }));
    /* RED WHEN: the person's no is passed over and the deposit is made. */
    expect(await refusalOfRun(action, NAME, ctx)).toBe(no);
    expect(built).toBe(0);
  });
});

describe('WHAT THE PUBLIC DEPOSIT STEP HANDS OVER, AND WHAT IT TELLS THE PAGE', () => {
  it("hands the shared step the wallet's own storage, send and coins, and pays for nothing but the deposit shown", async () => {
    const paid: string[] = [];
    const seen: PublicDepositDoors[] = [];
    t.run = async (doors, vault, money) => {
      seen.push(doors);
      expect([vault, money]).toEqual([VAULT, MONEY]);
      /* The wallet is handed a private deposit in the public one's place. */
      return doors.pay({ company: LABEL, account: ACCOUNT, vault: VAULT, transaction: 'AAAA' });
    };
    const { refused, kept, reach, told } = await pressed(keptHere(), undefined, balance(builtTx(1_500_000n), paid));
    const mine = { token: TOKEN, value: '5', transaction: 'T', timeToLive: THE_CHAINS_TIME };
    await publicDepositKept(seen[0]!.publicInFlight, VAULT, mine, new Set());
    expect((await kept.publicInFlight.get(VAULT))?.deposits).toEqual([mine]);
    expect(seen[0]?.handOver).toBe(reach.handOver);
    /* RED WHEN: coins are put into a deposit of another kind than the window showed. */
    expect(refused).toMatchObject({ words: { key: 'act.public-deposit.why.not-as-built' } });
    expect(paid).toEqual(['stopped']);
    expect(told).toEqual({ vault: VAULT, state: 'not-sent' });
  });

  it('one the chain shows is told landed, with the hash the chain gives it', async () => {
    expect((await pressed()).told).toEqual({ vault: VAULT, state: 'landed', landed: HASH.toLowerCase() });
  });

  it('one that may still land says until when, to the person and to the page, whatever stopped the send', async () => {
    const plain = await stoppedBy(new DepositNotYetSeen(VAULT, UNTIL));
    expect(plain.refused.words.key).toBe('act.public-deposit.why.not-yet-seen');
    expect(plain.told).toEqual({ vault: VAULT, state: 'not-yet-seen', untilMinute: Math.ceil(UNTIL / 60_000) });
    for (const code of ['declined', 'too-little-dust', 'just-used', 'not-paid'] as const) {
      const cause = new OwnFeeNotPaid(code, 'the fee was not paid');
      const { refused, told } = await stoppedBy(new DepositNotYetSeen(VAULT, UNTIL, 'why', { cause }));
      /* RED WHEN: a person who said no to their own DUST after a payer was asked reads that the deposit was not sent. */
      expect(refused.words.key).toBe(`act.public-deposit.why.held.${code}`);
      expect(refused.code).toBe(code);
      expect(told['state']).toBe('not-yet-seen');
      expect(en[refused.words.key]).toMatch(/may still arrive until \{until\}\. Do not put the same money in again/u);
    }
  });

  it('one the chain refused, one never sent, and money this wallet cannot pay with one coin each say what to do', async () => {
    const refused = await stoppedBy(
      new DepositRefusedOnChain(VAULT, HASH, { vault: 'refused-retired', says: 'It is retired.' })
    );
    expect([
      refused.refused.words.key,
      refused.refused.words.values,
      refused.refused.code,
      refused.told['state']
    ]).toEqual([
      'act.public-deposit.why.refused-on-chain-then',
      { says: 'It is retired.' },
      'refused-retired',
      'refused'
    ]);
    const notSent = await stoppedBy(new DepositNotSent(VAULT, 'the network would not take it'));
    /* RED WHEN: a deposit that was never sent is told to the page as one on its way. */
    expect(notSent.told).toEqual({ vault: VAULT, state: 'not-sent' });
    expect(notSent.refused.words.values?.['says']).toMatch(/was not sent, so no money moved/u);
    const noCoin = await stoppedBy(new NoOneCoinCovers(TOKEN, MONEY.value));
    /* RED WHEN: a person whose coins are each too small is told they hold too little, or not told how to make one coin. */
    expect(noCoin.refused.words.key).toBe('act.public-deposit.why.no-one-coin');
    expect(en['act.public-deposit.why.no-one-coin']).toMatch(
      /Send that much of this token to this same account's own/u
    );
  });
});
