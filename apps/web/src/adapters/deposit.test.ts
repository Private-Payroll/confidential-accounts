// @vitest-environment jsdom
import type { Asset, AssetRegistry } from 'vaults-core/core/assets.js';
import type * as CheckWhatThisBrowserSent from 'vaults-web-shared/check-what-this-browser-sent.js';
import type * as InFlightInThisBrowser from 'vaults-web-shared/in-flight-in-this-browser.js';
import type * as Keyring from 'vaults-web-shared/keyring.js';
import type * as ServiceTransport from 'vaults-web-shared/service-transport.js';
import type * as WalletAsks from 'vaults-web-shared/wallet-asks.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as CompanyVaultsRead from './company-vaults-read.js';
import type {
  AmountRefusal,
  AmountToPutIn,
  DepositMethod,
  DepositNow,
  DepositPick,
  DepositStep,
  LastDepositChecked,
  PutMoneyIn
} from './deposit.js';
import { aViewOf } from './page-view.test-support.js';

/* Putting money into a vault from a screen, through the adapter: the wallet, the service and this device's seat are stood
 * in for; the amount, what the wallet is asked and the tab's deposit are the adapter's. */
const VAULT = 'ab'.repeat(32);
const OTHER_VAULT = 'cd'.repeat(32);
const LABEL = `co_${'c1'.repeat(32)}`;
const ACCOUNT = 'c0'.repeat(32);
const TDUST = 'c1'.repeat(32);
const PUB = 'c2'.repeat(32);
const COMPANY_KEY = '11'.repeat(32);
const INDEXER = {
  indexerUri: 'https://indexer.wallet.example/api/v3/graphql',
  indexerWsUri: 'wss://indexer.wallet.example/api/v3/graphql/ws'
};
const HOLDERS = {
  committee: [],
  threshold: 1,
  seats: [],
  approvals: 1,
  adoptedVaults: [VAULT],
  vaultThresholds: [],
  policyBar: null,
  founding: null,
  account: ACCOUNT
};
const HASH = 'ee'.repeat(32);

type Doors = Record<string, unknown>;
const st = vi.hoisted(() => ({
  signedIn: true,
  companyKey: null as string | null,
  released: 0,
  holdersAsked: 0,
  check: null as null | ((doors: Doors, vault: string) => Promise<unknown>),
  seat: null as null | ((personId: string, companyId: string, release?: () => Promise<unknown>) => Promise<unknown>),
  /* What the company's records call the vault, as this page reads them. */
  called: 'Payroll' as string | undefined,
  /* Every deposit asked of the wallet, as the page names it, and how the wallet's action ends. */
  acts: [] as Record<string, unknown>[],
  act: null as
    null | ((ask: Record<string, unknown>, onStep: (at: { step: number; steps: number }) => void) => Promise<unknown>)
}));
vi.mock('vaults-web-shared/keyring.js', async (real) => ({
  ...(await real<typeof Keyring>()),
  companyKeyReleasedFor: () => st.companyKey,
  companyKeysForVaults: async () => {
    st.released += 1;
    st.companyKey = COMPANY_KEY;
    return { companyKey: COMPANY_KEY };
  },
  /* The person's wallet, running the deposit whole: what it is asked, and how its action ends. */
  depositInTheWallet: async (
    ask: Record<string, unknown>,
    _origin: string,
    opts: { onStep?: (at: { step: number; steps: number }) => void } = {}
  ) => {
    st.acts.push(ask);
    return st.act!(ask, opts.onStep ?? (() => undefined));
  }
}));
vi.mock('vaults-web-shared/wallet-asks.js', async (real) => ({
  ...(await real<typeof WalletAsks>()),
  holdersFromTheWallet: async () => {
    st.holdersAsked += 1;
    return { holders: HOLDERS, vault: null, indexer: INDEXER };
  }
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) =>
  (await import('./service-in-memory.test-support.js')).withTheView({
    ...(await real<typeof ServiceTransport>()),
    api: async (path: string) => {
      if (path === '/api/accounts/c1') return { id: 'c1', companyLabel: LABEL, contractAddress: ACCOUNT };
      throw new Error(`no answer for ${path}`);
    }
  })
);
vi.mock('./company-vaults-read.js', async (real) => ({
  ...(await real<typeof CompanyVaultsRead>()),
  readVaultName: async () => st.called
}));
vi.mock('./keyring-person.js', () => ({ keyringFor: async () => st.signedIn }));
vi.mock('./vault-builder.js', () => ({ theVaultBuilder: async () => ({ isTheBuilder: true }) }));
vi.mock('vaults-web-shared/in-flight-in-this-browser.js', async (real) => ({
  ...(await real<typeof InFlightInThisBrowser>()),
  browserInFlightRecords: () => ({ isThisBrowser: true }),
  browserDepositsInFlight: (opener: unknown) => ({ isDepositsInFlight: true, opener })
}));
vi.mock('vaults-web-shared/vault-coins-kept-here.js', () => ({
  coinsKeptOnThisDevice: (_r: unknown, opener: unknown) => ({ isCoinsKept: true, opener })
}));
vi.mock('./vault-private-money.js', () => ({
  seatAndRecordsHere: (...a: [string, string, (() => Promise<unknown>)?]) => st.seat!(...a)
}));
vi.mock('vaults-web-shared/check-what-this-browser-sent.js', async (real) => ({
  ...(await real<typeof CheckWhatThisBrowserSent>()),
  checkTheDepositsFiled: (doors: Doors, vault: string) => st.check!(doors, vault)
}));

/** The seat this device holds for the company: what a private deposit is given is built from it. */
const SIGNERS = async () => [];
const MINE = { signerId: 'seat-1', wrappingSecret: '22'.repeat(32) };
const HERE = {
  sealed: {},
  company: LABEL,
  account: ACCOUNT,
  opened: { id: 'c1', signers: [], notBelieved: [] },
  builder: { isTheBuilder: true },
  companyKey: COMPANY_KEY,
  mine: MINE,
  directory: async () => ({}),
  readers: { signers: SIGNERS },
  records: () => ({}),
  unread: new Map<string, unknown>()
};

/** The wallet's deposit, ended done: its two steps told, and what it got to. */
const aWalletDeposit =
  (outcome: Record<string, string> = { vault: VAULT, state: 'recorded', created: HASH }) =>
  async (_ask: Record<string, unknown>, onStep: (at: { step: number; steps: number }) => void): Promise<unknown> => {
    onStep({ step: 1, steps: 2 });
    onStep({ step: 2, steps: 2 });
    return { of: 'done', steps: 2, outcome };
  };
/** The wallet's deposit, stopped at step `step` with `unconfirmed` counted, and `outcome` and the stop's `code` told. */
const aStoppedDeposit =
  (why: string, step: number, unconfirmed: number, outcome?: Record<string, string | number>, code?: string) =>
  async (): Promise<unknown> => ({
    of: 'stopped',
    step,
    steps: 2,
    unconfirmed,
    why,
    ...(outcome === undefined ? {} : { outcome }),
    ...(code === undefined ? {} : { code, refused: 'act.a-deposit.why.renamed' })
  });

const asset = (symbol: string, decimals: number, shielded: string | null, unshielded: string | null): Asset => ({
  code: (shielded ?? unshielded)!,
  symbol,
  name: symbol,
  decimals,
  ledger: { shielded, unshielded },
  enabled: true,
  sortOrder: symbol.length
});
const registryOf = (list: Asset[]): AssetRegistry => ({
  all: () => list,
  enabled: () => list,
  find: (c) => list.find((a) => a.code === c) ?? null,
  require: (c) => list.find((a) => a.code === c)!
});
/** A private token with six decimals, and a public-only one with two. */
const REG = registryOf([asset('TDUST', 6, TDUST, null), asset('PUB', 2, null, PUB)]);
const PRIVATE_TDUST: DepositPick = { code: TDUST, kind: 'private' };
const PUBLIC_PUB: DepositPick = { code: PUB, kind: 'public' };

const aTurn = () =>
  new Promise((r) => {
    setTimeout(r, 0);
  });
const flush = async () => {
  await aTurn();
  await aTurn();
  await aTurn();
};

/** A view of the company as the page under test opens it: from the modules each load reads afresh. */
let opened: (company: string) => ReturnType<typeof aViewOf> = aViewOf;

async function load() {
  vi.resetModules();
  opened = (await import('./page-view.test-support.js')).aViewOf;
  return { m: await import('./deposit.js') };
}
/* The adapter and the shared code under it take seconds to compile the first time; that is spent here, not in the first test's time. Each test still loads them afresh. */
beforeAll(async () => {
  await load();
}, 120_000);
beforeEach(() => {
  st.signedIn = true;
  st.companyKey = COMPANY_KEY;
  st.released = 0;
  st.holdersAsked = 0;
  st.check = null;
  st.called = 'Payroll';
  st.acts = [];
  st.act = aWalletDeposit();
  st.seat = async (_p, _c, release) => {
    if (st.companyKey === null && release !== undefined) await release();
    return HERE;
  };
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the amount a person types', () => {
  it("is put in in the token's smallest units only when it is a plain amount above nothing and within what is held", async () => {
    const { m } = await load();
    const HELD = 5_000_000n;
    const answerOf = (typed: string, held: bigint | null, pick: DepositPick) => {
      const answer: AmountToPutIn = m.amountToPutIn(typed, pick, held, REG);
      return answer.of === m.PUT_IN.refused ? answer.why : answer.units;
    };
    const rows: [string, AmountRefusal | bigint, string, (bigint | null)?, DepositPick?][] = [
      ['', 'empty', 'nothing typed is taken as an amount'],
      ['   ', 'empty', 'spaces alone are taken as an amount'],
      ['abc', 'not-a-number', 'words are taken as an amount'],
      ['1e3', 'not-a-number', 'a number written as a power of ten is taken as an amount'],
      ['+1', 'not-a-number', 'a sign other than minus is taken as an amount'],
      ['.', 'not-a-number', 'a point alone is taken as an amount'],
      ['-1', 'negative', 'a negative amount is put in, or refused for the wrong reason'],
      ['0', 'zero', 'an amount of nothing is put in'],
      ['0.000', 'zero', 'an amount of nothing written with decimals is put in'],
      ['1.0000001', 'too-many-decimals', "an amount finer than the token's smallest unit is rounded and put in"],
      ['1,000', 'group-separator', 'a comma between digits is read as grouping, or as a decimal point, and put in'],
      ['1 000', 'group-separator', 'a space between digits is read as grouping and put in'],
      ["1'000", 'group-separator', 'an apostrophe between digits is read as grouping and put in'],
      ['1.000.000', 'group-separator', 'points used to group digits are read as an amount'],
      ['5.000001', 'above-held', 'more than the wallet said is held is put in'],
      ['1', 'held-not-known', 'an amount is put in when the wallet did not say what is held', null],
      [
        '1',
        'token-not-known',
        'a token the app does not name is put in',
        HELD,
        { code: 'c9'.repeat(32), kind: 'private' }
      ],
      [
        '1',
        'no-private-form',
        'a token with no private form is put in privately, or turned into a public deposit',
        HELD,
        { code: PUB, kind: 'private' }
      ],
      ['1', 'no-public-form', 'a token with no public form is put in publicly', HELD, { code: TDUST, kind: 'public' }],
      [
        '1',
        'token-not-known',
        'a way of putting money in that is neither private nor public is taken',
        HELD,
        // @ts-expect-error: a way of putting money in that is neither kind, as a tampered screen could ask
        { code: TDUST, kind: 'sideways' }
      ],
      ['1.5', 1_500_000n, "a plain amount is not turned into the token's smallest units exactly"],
      ['1.500000000', 1_500_000n, "trailing zeros past the token's decimals refuse a plain amount"],
      ['.5', 500_000n, 'an amount below one written without its leading zero is refused'],
      [' 5 ', 5_000_000n, 'all of what is held, typed with spaces around it, is refused']
    ];
    for (const [typed, want, redWhen, held = HELD, pick = PRIVATE_TDUST] of rows) {
      expect(answerOf(typed, held, pick), `RED WHEN: ${redWhen} (${JSON.stringify(typed)})`).toEqual(want);
    }
  });

  it("makes the amount a screen shows from the registry's decimals and symbol, private for a private row and public for a public one", async () => {
    const { m } = await load();
    const { visibilityOf, formatTokenAmount } = await import('vaults-ui/format/token-amount');
    const priv = m.amountToPutIn('1.25', PRIVATE_TDUST, 5_000_000n, REG);
    const pub = m.amountToPutIn('0.07', PUBLIC_PUB, 100n, REG);
    if (priv.of !== m.PUT_IN.amount || pub.of !== m.PUT_IN.amount) throw new Error('both are amounts');
    /* RED WHEN: a private row's amount is shown as public, or with another token's decimals or symbol. */
    expect([visibilityOf(priv.amount), priv.amount.symbol, formatTokenAmount(priv.amount, 'en')]).toEqual([
      'private',
      'TDUST',
      '1.25'
    ]);
    /* RED WHEN: a public row's amount is shown as private, or with another token's decimals or symbol. */
    expect([visibilityOf(pub.amount), pub.amount.symbol, formatTokenAmount(pub.amount, 'en'), pub.units]).toEqual([
      'public',
      'PUB',
      '0.07',
      7n
    ]);
  });

  it('takes Max as exactly what the wallet said is held, and nothing when nothing is held or the wallet did not say', async () => {
    const { m } = await load();
    const held = 1_234_567_891_234_567n;
    const max = m.amountToPutIn(m.MAX, PRIVATE_TDUST, held, REG);
    /* RED WHEN: Max puts in anything but all of what is held, to the smallest unit. */
    expect(max.of === m.PUT_IN.amount ? max.units : max.why).toBe(held);
    /* RED WHEN: Max with nothing held, or with a balance the wallet did not say, is put in. */
    expect(m.amountToPutIn(m.MAX, PRIVATE_TDUST, 0n, REG)).toEqual({ of: 'refused', why: 'zero' });
    expect(m.amountToPutIn(m.MAX, PUBLIC_PUB, null, REG)).toEqual({ of: 'refused', why: 'held-not-known' });
    /* RED WHEN: the deposit started from Max is given anything but all of what is held. */
    const r = m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, m.MAX, held, REG);
    if (r.of !== m.PUT_IN.started) throw new Error('it starts');
    await r.ended;
    expect(st.acts.map((x) => [x['token'], x['units']])).toEqual([[TDUST, held]]);
  });
});

/** Presses Put money in with `pick` and answers how it ended, the deposit put away. */
const pressed = async (
  m: Awaited<ReturnType<typeof load>>['m'],
  pick: DepositPick = PRIVATE_TDUST,
  typed = '1'
): Promise<Exclude<DepositNow, { of: 'running' }>> => {
  const r = m.putMoneyIn('u1', opened('c1'), VAULT, pick, typed, 5_000_000n, REG);
  if (r.of !== m.PUT_IN.started) throw new Error('it starts');
  const end = await r.ended;
  m.putAwayEndedDeposit(VAULT);
  if (end.of === 'running') throw new Error('it ends');
  return end;
};

describe("a deposit is asked of the person's wallet by intent, and made there whole", () => {
  it('asks the wallet once, naming only ids, the amount and what the vault is called, whichever way it goes in', async () => {
    const { m } = await load();
    st.companyKey = null;
    const where = { record: 'c1', company: LABEL, account: ACCOUNT, vault: VAULT, called: 'Payroll' };
    expect(await pressed(m, PRIVATE_TDUST, '1.5')).toMatchObject({
      of: 'done',
      kind: 'private',
      chainTransaction: HASH
    });
    st.act = aWalletDeposit({ vault: VAULT, state: 'landed', landed: HASH });
    expect(await pressed(m, PUBLIC_PUB, '2.5')).toMatchObject({ of: 'done', kind: 'public', chainTransaction: HASH });
    /* RED WHEN: the page asks the wallet for another kind, token or amount than the row picked, or names a transaction. */
    expect(st.acts).toEqual([
      { ...where, kind: 'private', token: TDUST, units: 1_500_000n },
      { ...where, kind: 'public', token: PUB, units: 250n }
    ]);
    /* RED WHEN: a deposit reads who holds the vault here, or opens a second wallet window to release the company key. */
    expect([st.holdersAsked, st.released]).toEqual([0, 0]);
  });

  it('asks all the same for a vault the records here give no name', async () => {
    const { m } = await load();
    st.called = undefined;
    await pressed(m);
    /* RED WHEN: a vault with no name takes no money, or is given one the records do not hold. */
    expect(st.acts[0]).toMatchObject({ vault: VAULT, called: undefined });
  });

  it('never puts a private pick in publicly', async () => {
    const { m } = await load();
    /* RED WHEN: a private pick of a token with no private form is put in publicly, or anything at all is started. */
    expect(
      m.putMoneyIn('u1', opened('c1'), VAULT, { code: PUB, kind: m.DEPOSIT_KIND.private }, '1', 500n, REG)
    ).toEqual({ of: 'refused', why: m.AMOUNT_REFUSAL.noPrivateForm });
    expect(st.acts).toEqual([]);
  });

  it('asks nothing for somebody not signed in', async () => {
    const { m } = await load();
    st.signedIn = false;
    for (const pick of [PRIVATE_TDUST, PUBLIC_PUB])
      /* RED WHEN: a deposit starts for somebody not signed in, or asks the wallet. */
      expect(await pressed(m, pick)).toMatchObject({ of: 'failed', mayHaveBeenSent: false, refusal: 'not-signed-in' });
    expect(st.acts).toEqual([]);
  });
});

describe('a deposit runs in this tab, whatever the screen does', () => {
  it('keeps running when the panel closes, and keeps its result until it is put away', async () => {
    const { m } = await load();
    let finish: () => void = () => undefined;
    st.act = async (_i, onStep) => {
      onStep({ step: 1, steps: 2 });
      onStep({ step: 2, steps: 2 });
      await new Promise<void>((r) => {
        finish = r;
      });
      return { of: 'done', steps: 2, outcome: { vault: VAULT, state: 'recorded', created: HASH } };
    };
    const seen: (string | undefined)[] = [];
    const stop = m.watchDeposit(VAULT, () => {
      seen.push(m.depositNow(VAULT)?.of);
    });
    const r = m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG);
    if (r.of !== m.PUT_IN.started) throw new Error('it starts');
    await flush();
    /* RED WHEN: a running deposit is not shown at the step its wallet action is on, as step n of the kind's steps. */
    expect(m.depositNow(VAULT)).toMatchObject({
      of: m.DEPOSITED.running,
      step: m.DEPOSIT_STEP.makingTheDeposit,
      n: 2,
      steps: { length: 2 }
    });
    stop();
    m.putAwayEndedDeposit(VAULT);
    /* RED WHEN: closing the panel, or putting away while it runs, stops or forgets a deposit that is running. */
    expect(m.depositNow(VAULT)?.of).toBe('running');
    finish();
    await r.ended;
    /* RED WHEN: a deposit that ended while no panel watched loses its result. */
    expect(m.depositNow(VAULT)).toMatchObject({ of: 'done', chainTransaction: HASH });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((x) => x === 'running')).toBe(true);
    expect(m.depositNow(OTHER_VAULT)).toBeNull();
    m.putAwayEndedDeposit(VAULT);
    expect(m.depositNow(VAULT)).toBeNull();
  });

  it('sends nothing for a second press while a deposit into the vault runs', async () => {
    const { m } = await load();
    let finish: () => void = () => undefined;
    st.act = async () => {
      await new Promise<void>((r) => {
        finish = r;
      });
      return { of: 'done', steps: 2, outcome: { vault: VAULT, state: 'recorded' } };
    };
    const first: PutMoneyIn = m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG);
    /* RED WHEN: a second press while the first runs starts another deposit, asks the wallet or sends anything. */
    expect(m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG)).toEqual({
      of: 'already-running'
    });
    expect(m.putMoneyIn('u1', opened('c1'), VAULT, PUBLIC_PUB, '1', 500n, REG)).toEqual({ of: 'already-running' });
    await flush();
    finish();
    if (first.of !== m.PUT_IN.started) throw new Error('it starts');
    await first.ended;
    expect(st.acts).toHaveLength(1);
    st.act = aWalletDeposit();
    expect(m.putMoneyIn('u1', opened('c1'), OTHER_VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG).of).toBe('started');
    expect(m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG).of).toBe('started');
    await flush();
  });
});

describe('the steps a deposit shows', () => {
  it('offers one way in, for either kind', async () => {
    const { m } = await load();
    expect(m.DEPOSIT_METHODS).toEqual([{ id: 'from-your-wallet', kinds: ['private', 'public'] }]);
    expect(m.DEPOSIT_METHODS.map((x): DepositMethod => x.id)).toEqual(['from-your-wallet']);
  });

  it('moves through the steps as the deposit reports them', async () => {
    const { m } = await load();
    for (const pick of [PRIVATE_TDUST, PUBLIC_PUB]) {
      const steps: [number, DepositStep][] = [];
      const stop = m.watchDeposit(VAULT, () => {
        const now = m.depositNow(VAULT);
        if (now?.of === 'running' && steps.at(-1)?.[1] !== now.step) steps.push([now.n, now.step]);
      });
      const r = m.putMoneyIn('u1', opened('c1'), VAULT, pick, '1', 5_000_000n, REG);
      if (r.of !== m.PUT_IN.started) throw new Error('it starts');
      await r.ended;
      stop();
      m.putAwayEndedDeposit(VAULT);
      /* RED WHEN: a step the deposit reports is not shown as its step, or a step is shown out of order or with the wrong number. */
      expect(steps, pick.kind).toEqual([
        [1, 'paying-in-your-wallet'],
        [2, 'making-the-deposit']
      ]);
    }
  });
});

describe('how a deposit ended, and whether anything may have been sent', () => {
  it('shows the transaction the wallet saw the chain make the deposit in, and none while the chain cannot name it', async () => {
    const { m } = await load();
    expect(await pressed(m)).toMatchObject({ of: 'done', chainTransaction: HASH, notYetSpendable: false });
    st.act = aWalletDeposit({ vault: VAULT, state: 'not-yet-spendable' });
    /* RED WHEN: a deposit whose transaction the chain cannot name yet shows any transaction, or is said to be payable out. */
    expect(await pressed(m)).toMatchObject({ of: 'done', chainTransaction: null, notYetSpendable: true });
  });

  it('names which stop of the wallet it was, for either kind, and prints no key or code', async () => {
    const { m } = await load();
    const nothing = { vault: VAULT, state: 'not-sent' };
    const mayLand = { vault: VAULT, state: 'not-yet-seen' };
    const cases: readonly (readonly [string, Record<string, string>, string | undefined, boolean])[] = [
      ['not-made', nothing, 'not-made', false],
      ['not-enough', nothing, 'not-enough', false],
      ['no-one-coin', nothing, 'no-one-coin', false],
      ['declined', mayLand, 'declined', true],
      ['too-little-dust', mayLand, 'too-little-dust', true],
      ['just-used', mayLand, 'just-used', true],
      ['not-paid', mayLand, 'not-paid', true],
      ['something-new', mayLand, undefined, true],
      ['not-yet-seen', mayLand, undefined, true],
      /* RED WHEN: a deposit that is in the vault, its record not written, reads as never sent, with a button to try again. */
      ['not-made', { vault: VAULT, state: 'landed-not-recorded' }, 'not-made', true]
    ];
    for (const pick of [PRIVATE_TDUST, PUBLIC_PUB])
      for (const [key, outcome, stopped, maybe] of cases) {
        st.act = aStoppedDeposit('check-failed', 3, 0, outcome, key);
        const end = await pressed(m, pick);
        if (end.of !== 'failed') throw new Error('it fails');
        /* RED WHEN: a stop the page has words for is not told apart, or one it has none for is given another's. */
        expect(end.stopped, key).toBe(stopped);
        /* RED WHEN: a deposit that may still land reads as not sent, or one never sent as one that may have been. */
        expect(end.mayHaveBeenSent, key).toBe(maybe);
        expect(end.reasons, key).toEqual([]);
      }
  });

  it('says until when a deposit may still arrive, as the wallet said it', async () => {
    const { m } = await load();
    st.act = aStoppedDeposit('check-failed', 2, 0, { vault: VAULT, state: 'not-yet-seen', untilMinute: 30_000_000 });
    /* RED WHEN: the time the person is told not to put the money in again before is one this page made up. */
    for (const pick of [PRIVATE_TDUST, PUBLIC_PUB])
      expect(await pressed(m, pick)).toMatchObject({ mayHaveBeenSent: true, until: 30_000_000 * 60_000 });
  });

  it('says a deposit the chain refused is over, with nothing in the vault', async () => {
    const { m } = await load();
    for (const pick of [PRIVATE_TDUST, PUBLIC_PUB]) {
      st.act = aStoppedDeposit('check-failed', 2, 1, { vault: VAULT, state: 'refused' });
      /* RED WHEN: a deposit the chain refused is held back as one that may still arrive. */
      expect(await pressed(m, pick)).toMatchObject({
        of: 'failed',
        mayHaveBeenSent: false,
        chainRefused: 'refused-not-known'
      });
      st.act = aStoppedDeposit('check-failed', 2, 1, { vault: VAULT, state: 'refused' }, 'refused-retired');
      /* RED WHEN: a retired vault that refused the deposit is told as one not known to take no more. */
      expect(await pressed(m, pick)).toMatchObject({ chainRefused: 'refused-retired' });
    }
  });

  it('says a stop with no outcome may have sent the deposit when anything was handed over, and not when nothing was', async () => {
    const { m } = await load();
    for (const [unconfirmed, maybe] of [
      [1, true],
      [0, false]
    ] as const) {
      st.act = aStoppedDeposit('went-quiet', 3, unconfirmed);
      /* RED WHEN: a wallet window that ended with no answer after something was handed over is said to have sent nothing. */
      expect(await pressed(m), `${unconfirmed}`).toMatchObject({ mayHaveBeenSent: maybe });
      st.act = aStoppedDeposit('check-failed', 3, unconfirmed, { vault: VAULT }, 'not-made');
      /* RED WHEN: the name of a stop, and not what the wallet handed over, decides whether money may have moved. */
      expect(await pressed(m), `named, ${unconfirmed}`).toMatchObject({ mayHaveBeenSent: maybe });
    }
  });

  it("takes neither a no in the window nor a send of the company's records for the deposit", async () => {
    const { m } = await load();
    const { WalletClosed } = await import('vaults-web-shared/wallet-sign-in.js');
    st.act = async () => {
      throw new WalletClosed({ of: 'declined' }, 'declined');
    };
    /* RED WHEN: a deposit declined in the wallet is said to have sent money. */
    expect(await pressed(m)).toMatchObject({ mayHaveBeenSent: false, refusal: 'declined' });
    st.act = aStoppedDeposit('check-failed', 2, 1, { state: 'not-sent', upkeep: 'partial' });
    /* RED WHEN: a send the action made before the deposit's own step is taken for the deposit. */
    expect(await pressed(m)).toMatchObject({ mayHaveBeenSent: false });
  });

  it('may have sent the deposit when the wallet is cut off while it makes it, and not before', async () => {
    const { m } = await load();
    for (const [reached, maybe] of [
      [1, false],
      [2, true]
    ] as const) {
      st.act = async (_ask, onStep) => {
        onStep({ step: reached, steps: 2 });
        throw new Error('the wallet went away', { cause: new Error('the frame closed') });
      };
      /* RED WHEN: a wallet closed while it sends the deposit is told as nothing sent, though the wallet itself sends it. */
      expect(await pressed(m, PUBLIC_PUB), String(reached)).toMatchObject({
        mayHaveBeenSent: maybe,
        reasons: ['the wallet went away', 'the frame closed']
      });
    }
  });

  it('is done when the wallet recorded or saw the deposit land, whatever its action stopped in afterwards', async () => {
    const { m } = await load();
    for (const [pick, state, hash] of [
      [PRIVATE_TDUST, 'recorded', 'created'],
      [PRIVATE_TDUST, 'not-yet-spendable', 'created'],
      [PUBLIC_PUB, 'landed', 'landed']
    ] as const) {
      st.act = aStoppedDeposit('out-of-time', 4, 3, { vault: VAULT, state, [hash]: HASH });
      /* RED WHEN: a deposit that landed is said to have failed, so the person puts the money in again. */
      expect(await pressed(m, pick), state).toMatchObject({ of: 'done', chainTransaction: HASH });
    }
    st.act = aStoppedDeposit('stopped', 2, 0, { vault: VAULT, state: 'landed-not-recorded' });
    /* RED WHEN: a deposit the wallet saw land and not yet recorded is said to have sent nothing. */
    expect(await pressed(m)).toMatchObject({ of: 'failed', mayHaveBeenSent: true });
  });
});

describe('check my last deposit', () => {
  it("checks this browser's private deposits only, files nothing, and hands a screen what it found as codes", async () => {
    const { m } = await load();
    const given: Doors[] = [];
    st.check = async (doors) => {
      given.push(doors);
      return { deposit: { state: 'journalled-not-seen', until: 1234 }, unnamed: 2, toName: 1, alsoJournalled: [] };
    };
    const found: LastDepositChecked = await m.checkMyLastDeposit('u1', aViewOf('c1'), VAULT);
    expect(found).toMatchObject({
      of: m.CHECKED.checked,
      deposit: 'journalled-not-seen',
      until: 1234,
      unnamed: 2,
      toName: 1
    });
    expect(given).toHaveLength(1);
    expect('payments' in given[0]!).toBe(false);
    expect(given[0]).toMatchObject({
      me: MINE,
      records: HERE.records
    });
    /* RED WHEN: the check is handed a way to pay or to send, or what this browser keeps, which only the wallet holds. */
    for (const door of ['pay', 'handOver', 'inFlight', 'kept']) expect(door in given[0]!, door).toBe(false);
    expect(found.of === 'checked' ? found.forSupport : '').toMatch(/has not reached the vault yet/);
    st.check = async () => ({
      deposit: { state: 'journalled-not-seen', until: 5678 },
      unnamed: 0,
      toName: 0,
      alsoJournalled: [
        {
          state: 'journalled-not-seen',
          until: 4321,
          checked: { token: TDUST, value: 1_500_000n }
        }
      ]
    });
    const journalled = await m.checkMyLastDeposit('u1', aViewOf('c1'), VAULT, REG);
    /* RED WHEN: the newest deposit filed for the vault and not yet seen is handed on with no time after which it can no longer arrive. */
    expect(journalled).toMatchObject({ of: 'checked', deposit: 'journalled-not-seen', until: 5678 });
    /* RED WHEN: an earlier deposit filed for the vault that can still arrive is not handed on, with its time and what it was. */
    expect(
      journalled.of === 'checked'
        ? journalled.earlier.map((e) => [e.deposit, e.until, e.deposited?.symbol, e.unshown])
        : []
    ).toEqual([['journalled-not-seen', 4321, 'TDUST', null]]);
    st.check = async () => ({
      deposit: { state: 'landed-owed-its-record' },
      unnamed: 0,
      toName: 0,
      alsoJournalled: []
    });
    /* RED WHEN: a landed deposit owed its record is not handed on as such. */
    expect(await m.checkMyLastDeposit('u1', aViewOf('c1'), VAULT)).toMatchObject({
      of: 'checked',
      deposit: 'landed-owed-its-record'
    });
    st.check = async () => {
      throw new Error('the chain does not show this vault');
    };
    expect(await m.checkMyLastDeposit('u1', aViewOf('c1'), VAULT)).toEqual({
      of: 'refused',
      why: 'did-not-finish',
      reasons: ['the chain does not show this vault']
    });
    st.seat = async () => 'not-signed-in';
    expect(await m.checkMyLastDeposit('u1', aViewOf('c1'), VAULT)).toEqual({
      of: 'refused',
      why: 'not-signed-in',
      reasons: []
    });
  });

  it('says what the deposit it judged was, from what the check read, or why no amount is shown', async () => {
    const { m } = await load();
    const { visibilityOf, formatTokenAmount } = await import('vaults-ui/format/token-amount');
    const judged = (checked: unknown) => async () => ({
      deposit: { state: 'already-recorded' },
      unnamed: 0,
      toName: 0,
      alsoJournalled: [],
      checked
    });
    st.check = judged({ token: TDUST.toUpperCase(), value: 1_500_000n });
    const found = await m.checkMyLastDeposit('u1', aViewOf('c1'), VAULT, REG);
    if (found.of !== m.CHECKED.checked || found.deposited === null) throw new Error('it read a deposit with an amount');
    /* RED WHEN: the check says a deposit is in the record without saying what it was, or as another token, amount or side. */
    expect([
      visibilityOf(found.deposited),
      found.deposited.symbol,
      formatTokenAmount(found.deposited, 'en'),
      found.unshown
    ]).toEqual(['private', 'TDUST', '1.5', null]);
    /* RED WHEN: a deposit of a token the registry does not list is shown with a made-up amount, or with no reason. */
    st.check = judged({ token: 'ee'.repeat(32), value: 2n });
    expect(await m.checkMyLastDeposit('u1', aViewOf('c1'), VAULT, REG)).toMatchObject({
      deposited: null,
      unshown: m.AMOUNT_UNSHOWN.tokenNotListed
    });
    st.check = async () => ({ deposit: { state: 'none' }, unnamed: 0, toName: 0, alsoJournalled: [] });
    expect(await m.checkMyLastDeposit('u1', aViewOf('c1'), VAULT, REG)).toMatchObject({
      deposited: null,
      unshown: null
    });
  });

  it('asks the wallet to release the company key in a tab that holds none, so the check works in a fresh tab', async () => {
    const { m } = await load();
    st.companyKey = null;
    st.seat = async (_p, _c, release) => {
      if (st.companyKey === null && release !== undefined) await release();
      return st.companyKey === null ? 'no-keys-here' : HERE;
    };
    st.check = async () => ({ deposit: { state: 'none' }, unnamed: 0, toName: 0, alsoJournalled: [] });
    expect(await m.checkMyLastDeposit('u1', aViewOf('c1'), VAULT)).toMatchObject({ of: 'checked', deposit: 'none' });
    expect(st.released).toBe(1);
  });

  it('says a vault whose copy could not be gathered off the chain as unread, with why, and checks nothing for it', async () => {
    const { m } = await load();
    let checked = 0;
    st.check = async () => {
      checked += 1;
      return { deposit: { state: 'none' }, unnamed: 0, toName: 0, alsoJournalled: [] };
    };
    st.seat = async () => ({
      ...HERE,
      unread: new Map([[VAULT.toLowerCase(), new Error('the indexer did not answer')]])
    });
    /* RED WHEN: a vault whose copy was not gathered is checked as though it held nothing, or said without the read's failure. */
    expect(await m.checkMyLastDeposit('u1', aViewOf('c1'), VAULT)).toEqual({
      of: 'refused',
      why: 'did-not-finish',
      reasons: ['the indexer did not answer']
    });
    expect(checked).toBe(0);
  });
});
