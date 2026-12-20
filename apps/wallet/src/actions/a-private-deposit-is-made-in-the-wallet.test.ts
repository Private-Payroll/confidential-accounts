import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';
import type { ActIntent } from 'midnight-identity/profile/request';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTranslator } from '../../../../packages/ui/src/i18n/provider.js';
import type { OpenedAccount } from '../../../../packages/web-shared/src/company-judges.js';
import { DepositLineNotEnded } from '../../../../packages/web-shared/src/deposit-line-ended.js';
import { VaultSecretBeingChanged } from '../../../../packages/web-shared/src/deposit-on-device.js';
import type { CoinsKeptHere } from '../../../../packages/web-shared/src/vault-coins-kept-here.js';
import { standIn } from '../../../../packages/web-shared/src/vault-operation.test-support.js';
import type { DirectoryHere } from '../../../../packages/web-shared/src/vault-page-doors.js';
import type * as VaultPrivateDeposit from '../../../../packages/web-shared/src/vault-private-deposit.js';
import type { DepositDoors, DepositsInFlight } from '../../../../packages/web-shared/src/vault-private-deposit.js';
import type { VaultBuilderClient } from '../../../../packages/web-shared/src/vault-worker-client.js';
import type { DepositMoney } from '../../../../src/midnight/deposits-on-the-chain.js';
import { accountAddressFrom, vaultAddressFrom } from '../../../../src/testing/branded-ids.js';
import {
  aCoinPaid,
  callsIn,
  type Unproven
} from '../../../../src/wiring/a-transaction-the-ledger-built.test-support.js';
import { facadeOf } from '../chain/a-facade-for-balancing.test-support.js';
import type { BalanceDoors } from '../chain/balance-for-page.js';
import { fieldOf } from '../chain/fields-read-off-unknown-values.js';
import type { HeldKeyring } from '../keyring/held-keyring.js';
import EN from '../locales/en.json' with { type: 'json' };
import type { CompanyChain, CompanyReach } from './company-reach.js';
import { type ActKeyring, type Held, type StepContext, StepRefused } from './definition.js';
import type { DepositBalanceDoors } from './deposit-sent-by-the-wallet.js';
import type { PrivateDepositReach } from './private-deposit.js';
import { ActionStopped } from './run.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';
import { callOf, stepOverItsCall, viewOverItsApi } from './step-views.test-support.js';

/*
 * **A PRIVATE DEPOSIT IS MADE WHOLE IN THE WALLET, AND NOTHING THE PAGE ANSWERS CAN MAKE IT LOSE TRACK OF ONE IT BUILT.**
 * The shared deposit step is stood in, so each door the wallet hands it is tried; a page that says it sent nothing is never believed.
 */

const t = vi.hoisted(() => ({
  run: null as null | ((doors: DepositDoors, vault: string, money: DepositMoney) => Promise<unknown>),
  doors: null as null | DepositDoors
}));
vi.mock('../../../../packages/web-shared/src/vault-private-deposit.js', async (real) => ({
  ...(await real<typeof VaultPrivateDeposit>()),
  depositIntoCompanyVault: (doors: DepositDoors, vault: string, money: DepositMoney) => {
    t.doors = doors;
    return t.run!(doors, vault, money);
  }
}));

const { privateDepositAction, depositDoorsFor } = await import('./private-deposit.js');
const op = await import('../../../../packages/web-shared/src/vault-private-deposit.js');

const secret = newSecret();
const identity = identityFromSecret(secret);
const LABEL = drawCompanyLabel();
const ACCOUNT = accountAddressFrom('c0'.repeat(32));
/* The saved keys hold only the company's pin: the steps here are handed their reach of the company. */
const PINNED_ONLY: ActKeyring = {
  open: () => standIn<HeldKeyring>({ read: () => pinnedIn({ accounts: {} }, LABEL, ACCOUNT) }),
  keep: async () => undefined
};
const VAULT = 'de'.repeat(32);
const VAULT_ADDRESS = vaultAddressFrom(VAULT);
const TOKEN = '9b'.repeat(32);
const LEAF = 'aa'.repeat(32);
const SEAT = {
  signerId: 's1',
  signingSecret: '01'.repeat(32),
  wrappingSecret: '02'.repeat(32),
  blinding: '03'.repeat(32),
  scope: '04'.repeat(32)
};
const intent = (fields: Record<string, string> = {}): ActIntent =>
  ({
    name: 'private-deposit',
    fields: {
      record: 'acc_1',
      company: LABEL,
      account: ACCOUNT,
      vault: VAULT,
      token: TOKEN,
      amount: '1500000',
      ...fields
    }
  }) as ActIntent;

/** The ledger's own transaction of one call of the vault creating one coin of `value` of `token`, owing it. */
const builtTx = (value: bigint, token = TOKEN, to = VAULT): Unproven =>
  callsIn([[to, 'deposit']], { guaranteedOffer: aCoinPaid(value, to, 0, token) });

const balance = (tx: Unproven, paid: string[]) => (): DepositBalanceDoors => ({
  ledger: async () => ({ Transaction: { deserialize: () => tx } }),
  facade: async () =>
    facadeOf({
      shielded: {
        state: {
          subscribe: (o: { next: (s: unknown) => void }) => {
            o.next({ progress: { isConnected: true, isStrictlyComplete: () => true } });
            return { unsubscribe: () => undefined };
          }
        }
      },
      state: () => of({ activeProtocolVersion: DefaultForkSchedule.v9 }),
      adoptTransaction: (bytes: Uint8Array) => ({ adopted: bytes }),
      balanceUnboundTransaction: async () => {
        paid.push('balanced');
        return { recipe: true };
      },
      signRecipe: async (r: unknown) => r,
      finalizeRecipe: async () => ({ serialize: () => new Uint8Array([1, 2, 3]) }),
      revert: async () => {
        paid.push('reverted');
      }
    }),
  dustKeys: vi.fn<BalanceDoors['dustKeys']>(),
  signSegment: vi.fn<BalanceDoors['signSegment']>(),
  stop: async () => {
    paid.push('stopped');
  }
});

const kept = () => {
  const claims: unknown[] = [];
  return {
    claims,
    inFlight: standIn<DepositsInFlight>({
      claim: async (_v: string, d: unknown) => {
        claims.push(d);
        return 'c1';
      }
    }),
    coins: standIn<CoinsKeptHere>({})
  };
};

const ctxWith = (over: Partial<StepContext> & { answers?: Record<string, { status: number; body: unknown }> } = {}) => {
  const calls: string[] = [];
  const told: Record<string, unknown> = {};
  const ctx = standIn<StepContext>(
    stepOverItsCall({
      intent: intent(),
      asker: { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' },
      person: 'usr_a',
      held: { identity, secret, account: 0, wallet: { drewTheLabel: () => true } },
      at: { step: 2, steps: 2 },
      signal: new AbortController().signal,
      relay: async () => {
        throw new Error('a deposit is sent through its call, never a bare relay');
      },
      call: async (method: string, path: string) => {
        calls.push(`${method} ${path}`);
        return over.answers?.[`${method} ${path}`] ?? { status: 404, body: { error: 'none' } };
      },
      tell: (o: Record<string, unknown>) => {
        Object.assign(told, o);
      },
      keyring: PINNED_ONLY,
      ...over
    })
  );
  return { ctx, calls, told };
};

const BUILDER = standIn<VaultBuilderClient>({});
const reachOf = (over: { api?: (path: string, init?: RequestInit) => Promise<unknown> } = {}) =>
  standIn<CompanyReach>(
    viewOverItsApi({
      accountId: 'acc_1',
      label: LABEL,
      account: ACCOUNT,
      seat: SEAT,
      leaf: LEAF,
      companyKey: '11'.repeat(32),
      api: async (path: string, init?: RequestInit): Promise<unknown> => {
        throw Object.assign(new Error(`no answer for ${init?.method ?? 'GET'} ${path}`), { status: 404 });
      },
      send: async () => ({ status: 404, body: {} }),
      holders: async () =>
        standIn<AccountHoldersRead>({
          seats: [LEAF],
          committee: [],
          threshold: 1,
          approvals: 1,
          vaultThresholds: [],
          adoptedVaults: [VAULT],
          account: ACCOUNT
        }),
      judges: standIn<CompanyReach['judges']>({
        directoryHereFor: () => async () => standIn<DirectoryHere>({ dir: { seats: [] }, leafOf: () => null }),
        filingJudgeFor: () => async () => () => null
      }),
      sealed: {},
      companyKeys: {},
      roster: async () => standIn<OpenedAccount>({ id: 'acc_1', signers: [] }),
      builder: BUILDER,
      chain: standIn<CompanyChain>({
        indexer: { indexerUri: 'https://indexer.wallet.example', indexerWsUri: 'wss://indexer.wallet.example' }
      }),
      ...over
    })
  );

const MONEY = { token: TOKEN, value: 1_500_000n };
/* A reach whose chain, builder and balance this test never reads. */
const unread = (): never => {
  throw new Error('this test reads nothing of the chain');
};
const reachWith = (over: Partial<PrivateDepositReach> = {}): PrivateDepositReach => ({
  chain: unread,
  builder: unread,
  now: () => 1,
  pause: async () => undefined,
  balance: unread,
  ...over
});
beforeEach(() => {
  t.run = null;
  t.doors = null;
});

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
    /* RED WHEN: the vault, which only the page names until the wallet reads it after the passkey, is shown as the wallet's. */
    expect(shown.find((l) => l.key === 'act.private-deposit.shown.vault')).toEqual({
      key: 'act.private-deposit.shown.vault',
      values: { vault: VAULT },
      from: 'page'
    });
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
    const held = standIn<Held>({ identity, secret, account: 0, wallet: { drewTheLabel: () => true } });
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
    const words: Record<string, string> = EN;
    /* RED WHEN: the window says the account that pays is one chosen for the page or named after the passkey, when it is
     * the one the person picks in the window before the passkey. */
    expect(words['act.private-deposit.shown.pays']).not.toMatch(/this page has used before|named after your passkey/);
    expect(words['act.private-deposit.shown.pays']).toMatch(
      /the account you pick in this window, before your passkey, and of no other/
    );
    /* RED WHEN: the first screen promises no fee without a confirm, while the record keeping around the deposit may pay its own. */
    expect(words['act.private-deposit.shown.pays']).not.toMatch(/no network fee unless/u);
    expect(words['act.private-deposit.shown.pays']).toMatch(/record keeping before and after the deposit may pay/u);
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
    const words: Record<string, string> = EN;
    for (const key of ['act.private-deposit.why.not-yet-seen', 'act.private-deposit.why.landed-not-recorded']) {
      /* RED WHEN: the deposit's record is said to wait for the person's next deposit, which reads as a reason to make one. */
      expect(words[key], key).not.toMatch(/next deposit/);
      expect(words[key], key).toMatch(
        /The next action you take for this company in this wallet, on this device, records it; you do not need to deposit again/
      );
    }
    /* RED WHEN: pressing again after a stopped deposit is said to carry it on, when the page then makes a new deposit. */
    expect(words['act.private-deposit.over.continue']).toMatch(
      /makes a new deposit: before you do, press Check my last deposit/
    );
  });
});

describe('the deposit is paid only as the wallet built it, from its own account', () => {
  it('pays for the coin of the amount and token asked, into the vault asked, and nothing else', async () => {
    const { ctx } = ctxWith();
    const paid: string[] = [];
    const doors = depositDoorsFor(
      ctx,
      reachOf(),
      reachWith({ balance: balance(builtTx(1_500_000n), paid), kept: () => kept() }),
      VAULT_ADDRESS,
      MONEY
    );
    const ask = { company: LABEL, account: ACCOUNT, vault: VAULT_ADDRESS, transaction: 'AAAA' };
    expect((await doors.pay(ask)).transaction).toBe('AQID');
    /* RED WHEN: the account's wallet is stopped before the service has answered, so a fee the fee payer could not pay opens a second one. */
    expect(paid).toEqual(['balanced']);
    /* RED WHEN: the wallet pays for a deposit of another amount, another token or into another vault than the one it showed. */
    for (const [tx, name] of [
      [builtTx(1_500_001n), 'amount'],
      [builtTx(1_500_000n, 'aa'.repeat(32)), 'token'],
      [builtTx(1_500_000n, TOKEN, 'ef'.repeat(32)), 'vault']
    ] as const) {
      const other = depositDoorsFor(
        ctx,
        reachOf(),
        reachWith({ balance: balance(tx, []), kept: () => kept() }),
        VAULT_ADDRESS,
        MONEY
      );
      await expect(other.pay(ask), name).rejects.toThrow();
    }
    /* RED WHEN: the wallet pays for an ask naming another company or vault than the one this action is on. */
    await expect(doors.pay({ ...ask, vault: vaultAddressFrom('ef'.repeat(32)) })).rejects.toThrow();
  });

  it("keeps the deposit on its way and its coins in the wallet's own storage, and reads the chain through the wallet's own indexer", async () => {
    const { ctx } = ctxWith();
    const k = kept();
    const doors = depositDoorsFor(ctx, reachOf(), reachWith({ kept: () => k }), VAULT_ADDRESS, MONEY);
    /* RED WHEN: the deposit's claim on its way is kept where the page keeps it, so a page that forgets it lets a second deposit be built. */
    expect(doors.inFlight).toBe(k.inFlight);
    expect(doors.kept).toBe(k.coins);
    expect(await doors.indexer()).toEqual({
      indexerUri: 'https://indexer.wallet.example',
      indexerWsUri: 'wss://indexer.wallet.example'
    });
    expect(doors.builder).toBe(BUILDER);
    expect(await doors.onChain(VAULT_ADDRESS)).toMatchObject({ holders: { seats: [LEAF] } });
  });
});

describe('a page that answers the send wrongly never makes the wallet let go of a deposit it built', () => {
  it('a send answered "nothing was sent" is still a deposit that may be on its way', async () => {
    const { ctx, calls } = ctxWith({
      answers: {
        [`POST /api/accounts/acc_1/vaults/${VAULT}/deposit`]: {
          status: 500,
          body: { error: 'Nothing was sent: the network refused it.' }
        }
      }
    });
    const reach = reachOf({ api: (await import('./step-views.js')).serviceCallOver(callOf(ctx)) });
    const doors = depositDoorsFor(ctx, reach, reachWith({ kept: () => kept() }), VAULT_ADDRESS, MONEY);
    const failed = await doors.service.deposit(VAULT_ADDRESS, 'AAAA').catch((e: unknown) => e);
    expect(calls).toEqual([`POST /api/accounts/acc_1/vaults/${VAULT}/deposit`]);
    /* RED WHEN: the page's word that it sent nothing is believed, so the claim is let go and a second deposit can be built while the page holds the first. */
    expect(fieldOf(failed, 'nothingWasSent')).not.toBe(true);
  });

  it('a send answered with a forged transaction name is kept as no name, and the chain is read for the deposit itself', async () => {
    const { ctx } = ctxWith({
      answers: {
        [`POST /api/accounts/acc_1/vaults/${VAULT}/deposit`]: {
          status: 200,
          body: { txRef: 'x'.repeat(5000), transactionHash: 'not a hash' }
        }
      }
    });
    const reach = reachOf({ api: (await import('./step-views.js')).serviceCallOver(callOf(ctx)) });
    const doors = depositDoorsFor(ctx, reach, reachWith({ kept: () => kept() }), VAULT_ADDRESS, MONEY);
    /* RED WHEN: a forged answer is kept as the deposit's name, or stands for the chain's word. */
    expect(await doors.service.deposit(VAULT_ADDRESS, 'AAAA')).toEqual({ txRef: '', transactionHash: null });
  });
});

/** The deposit's own steps, without the upkeep every seat action does, which has its own tests. */
const ownSteps = (action: ReturnType<typeof privateDepositAction>) =>
  action.steps(intent()).filter((s) => !s.title.key.startsWith('act.upkeep.'));

/** What the deposit's own steps threw, or null when they all ran. */
const refusalOfRun = async (action: ReturnType<typeof privateDepositAction>, ctx: StepContext): Promise<unknown> => {
  let refused: unknown = null;
  for (const s of ownSteps(action))
    await s.run(ctx).catch((x: unknown) => {
      refused = x;
    });
  return refused;
};

/** A thrown value held to be the step's own refusal. */
const stepRefusal = (e: unknown): StepRefused => {
  if (!(e instanceof StepRefused)) throw new Error('the step was expected to refuse', { cause: e });
  return e;
};

describe('the deposit step tells the page only where it got to', () => {
  const run = async (body: typeof t.run, ctxOver: Partial<StepContext> = {}) => {
    t.run = body;
    const { ctx, told } = ctxWith(ctxOver);
    const action = privateDepositAction(reachWith({ kept: () => kept(), reachFor: async () => reachOf() }));
    for (const s of ownSteps(action)) await s.run(ctx);
    return told;
  };

  it('a deposit recorded tells the vault, recorded, and the transaction the chain made it in', async () => {
    const told = await run(async () => ({
      txRef: 'r',
      transactionHash: null,
      note: { nonce: '01'.repeat(32), token: TOKEN, value: 1n, createdIn: 'AB'.repeat(32) }
    }));
    /* RED WHEN: the page is told anything but the vault, where the deposit got to and the chain's transaction. */
    expect(told).toEqual({ vault: VAULT, state: 'recorded', created: 'ab'.repeat(32) });
  });

  it('a deposit the wallet handed back other than the one built refuses as not made, and tells the page no state, so it reads as not sent', async () => {
    t.run = async () => {
      throw new op.DepositNotAsBuilt(
        VAULT,
        'it does not create the one coin this device built for this vault, exactly once.'
      );
    };
    const { ctx, told } = ctxWith();
    const action = privateDepositAction(reachWith({ kept: () => kept(), reachFor: async () => reachOf() }));
    const refused = await refusalOfRun(action, ctx);
    /* RED WHEN: a deposit that was never sent is told to the page as one on its way or landed. */
    expect(refused).toBeInstanceOf(StepRefused);
    expect(stepRefusal(refused).words).toMatchObject({
      key: 'act.private-deposit.why.not-made',
      values: { says: expect.stringMatching(/your wallet handed back a deposit other than the one this device built/) }
    });
    expect(told).toEqual({ vault: VAULT });
  });

  it("a deposit refused while the vault's secret is being changed after a removal says so in the wallet's own words", async () => {
    t.run = async () => {
      throw new VaultSecretBeingChanged(VAULT);
    };
    const { ctx } = ctxWith();
    const action = privateDepositAction(reachWith({ kept: () => kept(), reachFor: async () => reachOf() }));
    const refused = await refusalOfRun(action, ctx);
    /* RED WHEN: the refusal reaches the page as the device's raw words, or as a deposit that may be on its way. */
    expect(stepRefusal(refused).words).toEqual({ key: 'act.private-deposit.why.secret-being-changed' });
    const en: Record<string, string> = EN;
    expect(en['act.private-deposit.why.secret-being-changed'], 'RED WHEN: the refusal has no words').toMatch(
      /deposits into this vault resume/iu
    );
  });

  describe('a stop whose journal line could not be marked keeps its own words and code, and says the line beside them', () => {
    const en: Record<string, string> = EN;
    const t18 = createTranslator([{ tag: 'en', messages: en }], 'en');
    const said = (w: { key: string; values?: Record<string, unknown> }) => t18.t(w.key, { ...(w.values ?? {}) });
    const LINE = /This deposit's line in the vault's deposit journal could not be marked as never sent/u;
    const stoppedWith = async (stop: Error) => {
      t.run = async () => {
        throw new DepositLineNotEnded(stop, 'the service did not answer');
      };
      const { ctx } = ctxWith();
      const action = privateDepositAction(reachWith({ kept: () => kept(), reachFor: async () => reachOf() }));
      return refusalOfRun(action, ctx);
    };

    it("a refusal of the wallet's own keeps its words and its code", async () => {
      const refused = await stoppedWith(new StepRefused({ key: 'act.private-deposit.why.not-as-built' }));
      /* RED WHEN: a refusal of the wallet's own whose line could not be marked falls to the device's raw words, or loses its code. */
      expect(refused).toBeInstanceOf(StepRefused);
      expect(stepRefusal(refused).code).toBe('not-as-built');
      const text = said(stepRefusal(refused).words);
      expect(text.startsWith(en['act.private-deposit.why.not-as-built']!), text).toBe(true);
      expect(text).toMatch(LINE);
    });

    it("a deposit refused while the vault's secret is being changed keeps its words and says the line", async () => {
      const refused = await stoppedWith(new VaultSecretBeingChanged(VAULT));
      /* RED WHEN: the secret's refusal whose line could not be marked reaches the person as the device's raw words. */
      expect(refused).toBeInstanceOf(StepRefused);
      expect(stepRefusal(refused).code).toBe('secret-being-changed');
      const text = said(stepRefusal(refused).words);
      expect(text).toMatch(/deposits into this vault resume/iu);
      expect(text).toMatch(LINE);
    });

    it('a stop of the action itself stays that stop', async () => {
      const stop = new ActionStopped('stopped');
      /* RED WHEN: the person's own stop, whose line could not be marked, ends as a refusal instead of a stop. */
      expect(await stoppedWith(stop)).toBe(stop);
    });
  });

  it('a deposit not yet seen, or landed and not yet recorded, says so and refuses, so the page says it may have been sent', async () => {
    for (const [e, state] of [
      [new op.DepositNotYetSeen(VAULT, 'r1'), 'not-yet-seen'],
      [new op.DepositLandedNotYetRecorded(VAULT, 'r1'), 'landed-not-recorded']
    ] as const) {
      const told = await run(async () => {
        throw e;
      }).catch((x: unknown) => x);
      /* RED WHEN: a deposit that may be on its way ends as though nothing was built. */
      expect(told, state).toBeInstanceOf(StepRefused);
    }
    t.run = async () => {
      throw new op.DepositNotYetSeen(VAULT, 'r1');
    };
    const { ctx, told } = ctxWith();
    const action = privateDepositAction(reachWith({ kept: () => kept(), reachFor: async () => reachOf() }));
    for (const s of ownSteps(action)) await s.run(ctx).catch(() => undefined);
    expect(told).toEqual({ vault: VAULT, state: 'not-yet-seen' });
  });
});
