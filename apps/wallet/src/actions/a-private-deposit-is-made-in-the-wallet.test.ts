/**
 * A private deposit is made whole in the wallet, and nothing the page answers can make it lose track of one it built. The
 * shared deposit step is stood in, so each door the wallet hands it is tried.
 */
import type { Identity } from 'midnight-identity';
import type { DepositMoney } from 'vaults-core/midnight/deposits-on-the-chain.js';
import { vaultAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { createTranslator } from 'vaults-ui/i18n/provider';
import { DepositLineNotEnded } from 'vaults-web-shared/deposit-line-ended.js';
import { VaultSecretBeingChanged } from 'vaults-web-shared/deposit-on-device.js';
import { type CallKept, refusedBeforeSending, refusedForItsProof } from 'vaults-web-shared/hand-over.js';
import {
  DepositLandedNotYetRecorded,
  DepositNotAsBuilt,
  DepositNotYetSeen,
  DepositRefusedOnChain
} from 'vaults-web-shared/private-deposit-in-flight.js';
import { publicDepositKept } from 'vaults-web-shared/public-deposits-in-flight.js';
import type * as VaultInfoHere from 'vaults-web-shared/vault-info-here.js';
import { standIn, THE_CHAINS_TIME } from 'vaults-web-shared/vault-operation.test-support.js';
import type * as VaultPrivateDeposit from 'vaults-web-shared/vault-private-deposit.js';
import type { DepositDoors } from 'vaults-web-shared/vault-private-deposit.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OwnFeeNotPaid } from '../chain/fee-refused.js';
import EN from '../locales/en.json' with { type: 'json' };
import { type Held, StepRefused } from './definition.js';
import { depositWalletFor } from './deposit-in-the-wallet.js';
import {
  ACCOUNT,
  balance,
  builtTx,
  ctxWith,
  HELD,
  intentOf,
  keptHere,
  LABEL,
  LEAF,
  MONEY,
  reachOf,
  reachWith,
  refusalOfRun,
  TOKEN,
  VAULT
} from './deposit-in-the-wallet.test-support.js';
import { ActionStopped } from './run.js';

const t = vi.hoisted(() => ({
  run: null as null | ((doors: DepositDoors, vault: string, money: DepositMoney) => Promise<unknown>),
  named: { state: 'named', name: 'Payroll' } as unknown
}));
vi.mock('vaults-web-shared/vault-private-deposit.js', async (real) => ({
  ...(await real<typeof VaultPrivateDeposit>()),
  depositIntoCompanyVault: (doors: DepositDoors, vault: string, money: DepositMoney) => t.run!(doors, vault, money)
}));
vi.mock('vaults-web-shared/vault-info-here.js', async (real) => ({
  ...(await real<typeof VaultInfoHere>()),
  vaultInfoHere: async () => t.named
}));

const { privateDepositAction, depositDoorsFor } = await import('./private-deposit.js');

const NAME = 'private-deposit';
const ASKED = { vault: VAULT, money: MONEY };
const intent = (fields: Record<string, string> = {}) => intentOf(NAME, fields);
const UNTIL = THE_CHAINS_TIME + 60_000;
const recorded = async () => ({
  note: { nonce: '01'.repeat(32), token: TOKEN, value: 1n, createdIn: 'AB'.repeat(32) }
});
beforeEach(() => {
  t.run = recorded;
  t.named = { state: 'named', name: 'Payroll' };
});
/** The wallet its person's account pays from, unread by these doors. */
const walletOf = (payer: ReturnType<typeof balance>) => depositWalletFor(payer, standIn<Identity>({}), 0);
const en: Record<string, string> = EN;

/** One run of the deposit's own steps, as the runner would run them. */
const pressed = async (kept = keptHere(), builder?: ReturnType<typeof reachOf>['builder']) => {
  const { ctx, told, confirmed } = ctxWith(NAME);
  const reach = reachOf({ onDevice: kept.onDevice, ...(builder === undefined ? {} : { builder }) });
  const refused = await refusalOfRun(privateDepositAction(reachWith({ reachFor: async () => reach })), NAME, ctx);
  return { refused, told, confirmed, kept };
};

describe('the window lists everything the deposit pays and files before the passkey', () => {
  it('names the amount, the token and the vault as the page asks for them, and every record the deposit may file', async () => {
    const action = privateDepositAction(reachWith());
    const shown = await action.shown(intent());
    const keys = shown.map((l) => [l.key, l.from]);
    /* RED WHEN: the amount and token, which only the page asks for, are shown as if this wallet had read them, or not shown before the passkey. */
    expect(shown.find((l) => l.key === 'act.private-deposit.shown.amount')).toEqual({
      key: 'act.private-deposit.shown.amount',
      values: { amount: '1500000', token: TOKEN },
      from: 'page'
    });
    /* RED WHEN: what the wallet pays with that amount is shown as the page's words or as a read. */
    expect(keys).toContainEqual(['act.private-deposit.shown.pays', 'action']);
    /* RED WHEN: the vault's raw address, which nobody can compare, is what the person approves. */
    expect(shown.find((l) => l.key === 'act.vault.shown.called-checked')).toEqual({
      key: 'act.vault.shown.called-checked',
      values: { name: 'Payroll' },
      from: 'page'
    });
    expect(JSON.stringify(shown)).not.toContain(VAULT);
    /* RED WHEN: a record the deposit may sign and file is left off the window. */
    for (const record of ['journal', 'pool', 'earlier', 'secret-again', 'manifest']) {
      expect(keys, record).toContainEqual([`act.private-deposit.shown.${record}`, 'action']);
    }
    /* RED WHEN: the deposit seals before the company's owed upkeep is done, or ends without anchoring what it filed. */
    const steps = action.steps(intent());
    expect(steps.map((s) => s.title.key)).toEqual([
      'act.private-deposit.step.seat',
      'act.upkeep.step.first',
      'act.private-deposit.step.deposit',
      'act.upkeep.step.last'
    ]);
    /* RED WHEN: the upkeep the deposit may also do is not listed before the passkey, or is listed as the page's words or a read. */
    for (const line of ['may', 'entry', 'rotation', 'roster', 'vaults', 'anchor']) {
      expect(keys, line).toContainEqual([`act.upkeep.shown.${line}`, 'action']);
    }
  });

  it('refuses before anything is read an amount of nothing, or a wallet with no account chosen', async () => {
    const action = privateDepositAction(reachWith());
    const held = standIn<Held>(HELD);
    expect(await action.check(intent(), held)).toBeNull();
    /* RED WHEN: a deposit of nothing is built and paid. */
    expect((await action.check(intent({ amount: '0' }), held))?.key).toBe('act.private-deposit.why.nothing');
    /* RED WHEN: a deposit is paid from an account the person did not choose. */
    expect((await action.check(intent(), { ...held, account: undefined }))?.key).toBe(
      'act.private-deposit.why.no-account'
    );
  });
});

describe('the window says exactly what the wallet does, no more', () => {
  it('names the account as the one picked before the passkey, and keeps the deposit on its way on this device only', async () => {
    const words = en;
    /* RED WHEN: the window says the account that pays is one chosen for the page or named after the passkey, when it is
     * the one the person picks in the window before the passkey. */
    expect(words['act.private-deposit.shown.pays']).not.toMatch(/this page has used before|named after your passkey/);
    expect(words['act.private-deposit.shown.pays']).toMatch(
      /the account you pick in this window, before your passkey, and of no other/
    );
    /* RED WHEN: the first screen promises no fee without a confirm, while the record keeping around the deposit may pay its own. */
    expect(words['act.private-deposit.shown.pays']).not.toMatch(/no network fee unless/u);
    expect(words['act.private-deposit.shown.own-fee']).toMatch(/fees of the deposit and of the record keeping around/u);
    /* RED WHEN: the window says no other deposit is made anywhere, when the claim lives in this device's wallet storage only. */
    for (const key of [
      'act.private-deposit.shown.nothing-else',
      'act.private-deposit.why.not-yet-seen',
      'act.private-deposit.check.one-on-its-way'
    ]) {
      expect(words[key], key).toMatch(/on this device/);
    }
  });

  it('never reads, after a deposit that may still arrive, as advice to deposit again', async () => {
    const words = en;
    for (const key of ['act.private-deposit.why.not-yet-seen', 'act.private-deposit.why.landed-not-recorded']) {
      expect(words[key], key).toMatch(/do not put the same money in again/iu);
      /* RED WHEN: the record is said to be written by any next action, when only the next private deposit asked for writes it. */
      expect(words[key], key).not.toMatch(/next action/u);
      expect(words[key], key).toMatch(/when you next ask for a private deposit into this vault on this device/iu);
    }
    /* RED WHEN: a person told so is not told that asking again puts nothing more in unasked. */
    expect(words['act.private-deposit.why.landed-not-recorded']).toMatch(/asks you before it puts anything more in/u);
    /* RED WHEN: pressing again after a stopped deposit is said to carry it on, when the page then makes a new deposit. */
    expect(words['act.private-deposit.over.continue']).toMatch(
      /makes a new deposit: before you do, press Check my last deposit/
    );
  });
});

describe('the deposit is paid only as the wallet built it, from its own account', () => {
  const ask = { company: LABEL, account: ACCOUNT, vault: VAULT, transaction: 'AAAA' };
  it('gives its coins back when the network refuses its proof, though a payer held it, and for no other refusal then', async () => {
    const givenBack = async (e: Error) => {
      const used: boolean[] = [];
      const wallet = walletOf(balance(builtTx(1n), []));
      wallet.paid({ finished: 'AQID', end: (isUsed) => void used.push(isUsed) });
      const { toChain } = wallet.watched({
        path: 'chain',
        toChain: async (_tx, _call, kept) => {
          await kept?.feeAdded(null);
          throw e;
        }
      });
      const kept: CallKept = { heldBefore: false, feeAdded: async () => undefined, payerSaidNo: async () => undefined };
      await expect(toChain!('AQID', { kind: 'deposit', contract: VAULT, circuit: 'deposit' }, kept)).rejects.toBe(e);
      wallet.end();
      return used;
    };
    /* RED WHEN: the coins of a deposit that can never land stay set aside. */
    expect(await givenBack(refusedForItsProof(refusedBeforeSending(new Error('the proof was not valid'))))).toEqual([
      false
    ]);
    /* RED WHEN: coins a payer's copy may still spend are offered for another payment. */
    expect(await givenBack(refusedBeforeSending(new Error('you chose not to pay')))).toEqual([true]);
  });

  it('pays for the coin of the amount and token asked, into the vault asked, and nothing else', async () => {
    const { ctx } = ctxWith(NAME);
    const paid: string[] = [];
    const doorsOver = (tx: ReturnType<typeof builtTx>, log: string[] = []) =>
      depositDoorsFor(ctx, reachOf(), reachWith(), ASKED, walletOf(balance(tx, log)), new Set());
    const doors = doorsOver(builtTx(1_500_000n), paid);
    expect(await doors.pay(ask)).toBe('AQID');
    expect(paid).toEqual(['balanced']);
    /* RED WHEN: the wallet pays for a deposit of another amount, another token or into another vault than the one it showed. */
    for (const [tx, name] of [
      [builtTx(1_500_001n), 'amount'],
      [builtTx(1_500_000n, 'aa'.repeat(32)), 'token'],
      [builtTx(1_500_000n, TOKEN, 'ef'.repeat(32)), 'vault']
    ] as const) {
      const log: string[] = [];
      await expect(doorsOver(tx, log).pay(ask), name).rejects.toThrow();
      expect(log, name).toEqual([]);
    }
    /* RED WHEN: the wallet pays for an ask naming another company or vault than the one this action is on. */
    await expect(doors.pay({ ...ask, vault: vaultAddressFrom('ef'.repeat(32)) })).rejects.toThrow();
  });

  it("keeps the deposit on its way and its coins in the wallet's own storage, and reads the chain through the wallet's own indexer", async () => {
    const { ctx } = ctxWith(NAME);
    const k = keptHere();
    const reach = reachOf({ onDevice: k.onDevice });
    const before = new Set(['0c'.repeat(32)]);
    const doors = depositDoorsFor(ctx, reach, reachWith(), ASKED, walletOf(balance(builtTx(1n), [])), before);
    /* RED WHEN: the deposit's claim on its way is kept where the page keeps it, so a page that forgets it lets a second deposit be built. */
    const coin = { nonce: '0d'.repeat(32), token: TOKEN, value: '7' };
    const claim = await doors.inFlight.claim(VAULT, { coin, recordedAt: 0 });
    expect(await k.inFlight.get(VAULT)).toMatchObject({ claim, coin });
    await doors.kept.keep(VAULT, [coin]);
    expect((await k.coins.coins(VAULT)).coins).toEqual([coin]);
    /* RED WHEN: the deposit is made without the coins that were kept as the person was asked, so one landed since is not seen. */
    expect(doors.coinsBefore).toBe(before);
    expect(await doors.indexer()).toEqual({
      indexerUri: 'https://indexer.wallet.example',
      indexerWsUri: 'wss://indexer.wallet.example'
    });
    expect(doors.builder).toBe(reach.builder);
    /* RED WHEN: the finished deposit is handed to anything but the wallet's own send. */
    expect(doors.handOver).toBe(reach.handOver);
    expect(await doors.onChain(VAULT)).toMatchObject({ holders: { seats: [LEAF] } });
  });
});

describe('what the person is asked before anything is built', () => {
  it("nothing, when the company's records call the vault as the page does and nothing is on its way", async () => {
    const { refused, confirmed } = await pressed();
    expect(refused).toBeNull();
    expect(confirmed).toEqual([]);
  });

  it("the vault's name, when the company's records give another, none, or cannot be read", async () => {
    for (const [named, key] of [
      [{ state: 'named', name: 'Savings' }, 'act.vault.confirm.named'],
      [{ state: 'none' }, 'act.vault.confirm.no-name'],
      [{ state: 'unread', why: 'no answer', version: null }, 'act.vault.confirm.name-unread']
    ] as const) {
      t.named = named;
      /* RED WHEN: a page that names one vault and asks for another is paid into without the person being told. */
      expect((await pressed()).confirmed).toEqual([[key]]);
    }
  });

  it('whether to go on beside a public deposit into this vault that may still arrive', async () => {
    const kept = keptHere();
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
    let built = 0;
    t.run = async () => {
      built += 1;
      return recorded();
    };
    /* RED WHEN: money is put in again beside an open public deposit with nobody asked. */
    expect((await pressed(kept)).confirmed).toEqual([['act.deposit.confirm.still-open']]);
    expect(built).toBe(1);
  });
});

describe('the deposit step tells the page only where it got to', () => {
  const stoppedBy = async (e: Error) => {
    t.run = async () => {
      throw e;
    };
    const { refused, told } = await pressed();
    if (!(refused instanceof StepRefused)) throw new Error('the step was expected to refuse', { cause: refused });
    return { refused, told };
  };

  it('a deposit recorded tells the vault, recorded, and the transaction the chain made it in', async () => {
    /* RED WHEN: the page is told anything but the vault, where the deposit got to and the chain's transaction. */
    expect((await pressed()).told).toEqual({ vault: VAULT, state: 'recorded', created: 'ab'.repeat(32) });
  });

  it('a deposit finished other than as built refuses as not made, and tells the page nothing was sent', async () => {
    const { refused, told } = await stoppedBy(new DepositNotAsBuilt(VAULT, 'it does not create the one coin.'));
    /* RED WHEN: a deposit that was never sent is told to the page as one on its way or landed. */
    expect(refused.words).toMatchObject({
      key: 'act.private-deposit.why.not-made',
      values: { says: expect.stringMatching(/is not the one this device built/) }
    });
    expect(told).toEqual({ vault: VAULT, state: 'not-sent' });
    expect(refused.code).toBe('not-made');
  });

  it('a deposit cut off once it was about to leave has already told the page it may arrive', async () => {
    t.run = async (doors) => {
      doors.leaving?.(UNTIL);
      throw new ActionStopped('stopped');
    };
    /* RED WHEN: a window stopped between the hand-over and the chain's answer leaves the page with nothing to go by. */
    expect((await pressed()).told).toEqual({
      vault: VAULT,
      state: 'not-yet-seen',
      untilMinute: Math.ceil(UNTIL / 60_000)
    });
  });

  it('one that may still land says so with until when, whatever stopped the send', async () => {
    const plain = await stoppedBy(new DepositNotYetSeen(VAULT, UNTIL));
    expect(plain.refused.words.key).toBe('act.private-deposit.why.not-yet-seen');
    expect(plain.told).toEqual({ vault: VAULT, state: 'not-yet-seen', untilMinute: Math.ceil(UNTIL / 60_000) });
    for (const code of ['declined', 'too-little-dust', 'just-used', 'not-paid'] as const) {
      const unpaid = new OwnFeeNotPaid(code, 'the fee was not paid');
      const { refused, told } = await stoppedBy(new DepositNotYetSeen(VAULT, UNTIL, 'why', { cause: unpaid }));
      /* RED WHEN: a person who said no to their own DUST after a payer was asked reads that the deposit was not sent. */
      expect(refused.words.key).toBe(`act.private-deposit.why.held.${code}`);
      expect(refused.words.values).toHaveProperty('until');
      expect(refused.code).toBe(code);
      expect(told).toEqual({ vault: VAULT, state: 'not-yet-seen', untilMinute: Math.ceil(UNTIL / 60_000) });
      expect(en[refused.words.key]).toMatch(/may still arrive until \{until\}\. Do not put the same money in again/u);
    }
  });

  it('one that landed unrecorded, or that the chain refused, says which', async () => {
    const landed = await stoppedBy(new DepositLandedNotYetRecorded(VAULT));
    expect([landed.refused.words.key, landed.told['state']]).toEqual([
      'act.private-deposit.why.landed-not-recorded',
      'landed-not-recorded'
    ]);
    const refused = await stoppedBy(
      new DepositRefusedOnChain(VAULT, 'e1'.repeat(32), { vault: 'refused-retired', says: 'It is retired.' })
    );
    /* RED WHEN: a deposit the chain refused is held as one that may still arrive. */
    expect([
      refused.refused.words.key,
      refused.refused.words.values,
      refused.refused.code,
      refused.told['state']
    ]).toEqual([
      'act.private-deposit.why.refused-on-chain-then',
      { says: 'It is retired.' },
      'refused-retired',
      'refused'
    ]);
  });

  it("a deposit refused while the vault's secret is being changed after a removal says so in the wallet's own words", async () => {
    const { refused } = await stoppedBy(new VaultSecretBeingChanged(VAULT));
    /* RED WHEN: the refusal reaches the page as the device's raw words, or as a deposit that may be on its way. */
    expect(refused.words).toEqual({ key: 'act.private-deposit.why.secret-being-changed' });
    expect(en[refused.words.key]).toMatch(/deposits into this vault resume/iu);
  });

  it('a stop whose journal line could not be marked keeps its own words and code, and says the line beside them', async () => {
    const translator = createTranslator([{ tag: 'en', messages: en }], 'en');
    const notMarked = (stop: Error) => new DepositLineNotEnded(stop, 'the service did not answer');
    for (const [stop, code, says] of [
      [
        new StepRefused({ key: 'act.private-deposit.why.not-as-built' }),
        'not-as-built',
        /^What this wallet was about to pay for is not the coin it built/u
      ],
      [new VaultSecretBeingChanged(VAULT), 'secret-being-changed', /deposits into this vault resume/iu]
    ] as const) {
      const { refused } = await stoppedBy(notMarked(stop));
      /* RED WHEN: a refusal whose line could not be marked falls to the device's raw words, or loses its code. */
      expect(refused.code).toBe(code);
      const text = translator.t(refused.words.key, { ...(refused.words.values ?? {}) });
      expect(text).toMatch(says);
      expect(text).toMatch(/This deposit's line in the vault's deposit journal could not be marked as never sent/u);
    }
    const stop = new ActionStopped('stopped');
    t.run = async () => {
      throw notMarked(stop);
    };
    /* RED WHEN: the person's own stop, whose line could not be marked, ends as a refusal instead of a stop. */
    expect((await pressed()).refused).toBe(stop);
  });
});
