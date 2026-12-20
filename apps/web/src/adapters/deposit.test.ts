// @vitest-environment jsdom
import type * as CheckWhatThisBrowserSent from 'vaults-web-shared/check-what-this-browser-sent.js';
import type * as InFlightInThisBrowser from 'vaults-web-shared/in-flight-in-this-browser.js';
import type * as Keyring from 'vaults-web-shared/keyring.js';
import type * as ServiceTransport from 'vaults-web-shared/service-transport.js';
import type * as VaultPrivateDeposit from 'vaults-web-shared/vault-private-deposit.js';
import type * as VaultPublicDeposit from 'vaults-web-shared/vault-public-deposit.js';
import type * as WalletAsks from 'vaults-web-shared/wallet-asks.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Asset, AssetRegistry } from '../../../../src/core/assets.js';
import type {
  AmountRefusal,
  AmountToPutIn,
  DepositKind,
  DepositMethod,
  DepositNow,
  DepositPick,
  DepositStep,
  LastDepositChecked,
  PutMoneyIn
} from './deposit.js';
import { aViewOf } from './page-view.test-support.js';

/* Putting money into a vault from a screen, through the adapter: the wallet, the service, this device's seat and the two
 * deposit steps are stood in for; the amount, each deposit's input, the holders ask and the tab's deposit are the adapter's. */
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
/** The hash the service answers with: never what the chain shows. */
const SERVICE_HASH = 'ff'.repeat(32);

type Doors = Record<string, unknown> & {
  progress: (stage: string) => void;
  indexer: () => Promise<unknown>;
  onChain: (v: string) => Promise<unknown>;
  pay: (ask: unknown) => Promise<unknown>;
};
const st = vi.hoisted(() => ({
  signedIn: true,
  companyKey: null as string | null,
  released: 0,
  holdersAsked: 0,
  holdersFail: 0,
  paid: [] as unknown[],
  runs: [] as { kind: 'private' | 'public'; doors: Doors; vault: string; money: { token: string; value: bigint } }[],
  privateRun: null as
    null | ((doors: Doors, vault: string, money: { token: string; value: bigint }) => Promise<unknown>),
  publicRun: null as
    null | ((doors: Doors, vault: string, money: { token: string; value: bigint }) => Promise<unknown>),
  check: null as null | ((doors: Doors, vault: string) => Promise<unknown>),
  seat: null as null | ((personId: string, companyId: string, release?: () => Promise<unknown>) => Promise<unknown>),
  /* Every private deposit asked of the wallet, as the page names it, and how the wallet's action ends. */
  acts: [] as Record<string, unknown>[],
  act: null as
    null | ((ask: Record<string, unknown>, onStep: (at: { step: number; steps: number }) => void) => Promise<unknown>),
  checkedHow: [] as unknown[]
}));
vi.mock('vaults-web-shared/keyring.js', async (real) => ({
  ...(await real<typeof Keyring>()),
  companyKeyReleasedFor: () => st.companyKey,
  companyKeysForVaults: async () => {
    st.released += 1;
    st.companyKey = COMPANY_KEY;
    return { companyKey: COMPANY_KEY };
  },
  /* The person's wallet, running the private deposit whole: what it is asked, and how its action ends. */
  privateDepositInTheWallet: async (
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
    if (st.holdersFail > 0) {
      st.holdersFail -= 1;
      throw new Error('the wallet did not answer');
    }
    return { holders: HOLDERS, vault: null, indexer: INDEXER };
  },
  payIntoAVaultFromTheWallet: async (_origin: string, ask: unknown) => {
    st.paid.push(ask);
    return { transaction: 'cGFpZA==', leaves: [] };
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
vi.mock('vaults-web-shared/vault-private-deposit.js', async (real) => ({
  ...(await real<typeof VaultPrivateDeposit>()),
  depositIntoCompanyVault: (doors: Doors, vault: string, money: { token: string; value: bigint }) => {
    st.runs.push({ kind: 'private', doors, vault, money });
    return st.privateRun!(doors, vault, money);
  }
}));
vi.mock('vaults-web-shared/vault-public-deposit.js', async (real) => ({
  ...(await real<typeof VaultPublicDeposit>()),
  depositPubliclyIntoCompanyVault: (doors: Doors, vault: string, money: { token: string; value: bigint }) => {
    st.runs.push({ kind: 'public', doors, vault, money });
    return st.publicRun!(doors, vault, money);
  }
}));
vi.mock('vaults-web-shared/check-what-this-browser-sent.js', async (real) => ({
  ...(await real<typeof CheckWhatThisBrowserSent>()),
  checkWhatThisBrowserDeposited: (doors: Doors, vault: string, how?: unknown) => {
    st.checkedHow.push(how);
    return st.check!(doors, vault);
  },
  checkWhatThisBrowserSent: async () => {
    throw new Error('a payment this browser kept was read');
  }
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

/** The wallet's private deposit, ended done: its two steps told, one transaction relayed, and what it got to. */
const aWalletDeposit =
  (outcome: Record<string, string> = { vault: VAULT, state: 'recorded', created: HASH }) =>
  async (_ask: Record<string, unknown>, onStep: (at: { step: number; steps: number }) => void): Promise<unknown> => {
    onStep({ step: 1, steps: 2 });
    onStep({ step: 2, steps: 2 });
    return { of: 'done', steps: 2, relayed: 1, outcome };
  };
/** The wallet's private deposit, stopped at step `step` with `relayed` and `unconfirmed` counted and `outcome` told. */
const aStoppedDeposit =
  (why: string, step: number, relayed: number, unconfirmed: number, outcome?: Record<string, string>) =>
  async (): Promise<unknown> => ({
    of: 'stopped',
    step,
    steps: 2,
    relayed,
    unconfirmed,
    why,
    ...(outcome === undefined ? {} : { outcome })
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

/** A private deposit as the shared step runs one: each stage reported, the wallet's holders and indexer read at every read, the wallet paying. */
const aPrivateDeposit =
  (answer: Record<string, unknown> = { txRef: 'r1', transactionHash: SERVICE_HASH, note: { createdIn: HASH } }) =>
  async (doors: Doors, vault: string): Promise<unknown> => {
    for (const stage of ['checking the vault', 'choosing the coin', 'building the deposit', 'asking your wallet']) {
      doors.progress(stage);
      await doors.indexer();
      await doors.onChain(vault);
    }
    await doors.pay({ vault });
    doors.progress('sending the deposit');
    doors.progress('recording the deposit');
    await Promise.all(Array.from({ length: 5 }, () => doors.indexer()));
    doors.progress('done');
    return answer;
  };
const aPublicDeposit =
  () =>
  async (doors: Doors, vault: string, money: { token: string; value: bigint }): Promise<unknown> => {
    for (const stage of ['checking the vault', 'building the deposit', 'asking your wallet']) {
      doors.progress(stage);
      await doors.indexer();
      await doors.onChain(vault);
    }
    await doors.pay({ vault });
    doors.progress('sending the deposit');
    doors.progress('waiting for the chain');
    doors.progress('done');
    return { txRef: 'r2', transactionHash: HASH, token: money.token, value: money.value };
  };

/** A view of the company as the page under test opens it: from the modules each load reads afresh. */
let opened: (company: string) => ReturnType<typeof aViewOf> = aViewOf;

async function load() {
  vi.resetModules();
  opened = (await import('./page-view.test-support.js')).aViewOf;
  return {
    m: await import('./deposit.js'),
    op: {
      ...(await import('vaults-web-shared/vault-private-deposit.js')),
      ...(await import('vaults-web-shared/vault-public-deposit.js'))
    }
  };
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
  st.holdersFail = 0;
  st.paid = [];
  st.runs = [];
  st.privateRun = aPrivateDeposit();
  st.publicRun = aPublicDeposit();
  st.check = null;
  st.acts = [];
  st.act = aWalletDeposit();
  st.checkedHow = [];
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

describe("a private deposit is asked of the person's wallet by intent, and made there whole", () => {
  it('asks the wallet once, naming only the company, the vault, the token and the amount, and reads, builds and signs nothing here', async () => {
    const { m } = await load();
    st.companyKey = null;
    const r = m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1.5', 5_000_000n, REG);
    if (r.of !== m.PUT_IN.started) throw new Error('it starts');
    expect(await r.ended).toMatchObject({ of: 'done', kind: 'private', chainTransaction: HASH });
    /* RED WHEN: the page asks the wallet for anything but the deposit by intent, or names more than ids and the amount. */
    expect(st.acts).toEqual([
      { record: 'c1', company: LABEL, account: ACCOUNT, vault: VAULT, token: TDUST, units: 1_500_000n }
    ]);
    /* RED WHEN: a private deposit builds the deposit here, asks the balance window, opens the seat or records here, or reads the vault itself. */
    expect([st.runs, st.paid, st.holdersAsked]).toEqual([[], [], 0]);
    /* RED WHEN: a private deposit opens a second wallet window to release the company key (the prompt count rises). */
    expect(st.released).toBe(0);
  });

  it('asks the wallet again after a public ask that failed, and never keeps the failure', async () => {
    const { m } = await load();
    st.holdersFail = 1;
    st.publicRun = async (doors) => {
      await doors.indexer().catch(() => null);
      await doors.indexer();
      await doors.onChain(VAULT);
      return { txRef: 'r', transactionHash: HASH };
    };
    const r = m.putMoneyIn('u1', opened('c1'), VAULT, PUBLIC_PUB, '1', 500n, REG);
    if (r.of !== m.PUT_IN.started) throw new Error('it starts');
    /* RED WHEN: a failed answer from the wallet is kept, so the deposit fails every read after it; or a good answer is asked again. */
    expect(await r.ended).toMatchObject({ of: 'done' });
    expect(st.holdersAsked).toBe(2);
  });
});

describe('the way money goes in is the row the person picked', () => {
  it('never deposits a private pick publicly, and gives a public deposit only what a public deposit needs', async () => {
    const { m } = await load();
    /* RED WHEN: a private pick of a token with no private form is put in publicly, or anything at all is started. */
    expect(
      m.putMoneyIn('u1', opened('c1'), VAULT, { code: PUB, kind: m.DEPOSIT_KIND.private }, '1', 500n, REG)
    ).toEqual({ of: 'refused', why: m.AMOUNT_REFUSAL.noPrivateForm });
    expect([st.runs, st.paid, st.acts]).toEqual([[], [], []]);
    const priv = m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG);
    if (priv.of !== m.PUT_IN.started) throw new Error('it starts');
    await priv.ended;
    /* RED WHEN: a private pick is put in by the public deposit, or of another token or amount. */
    expect(st.runs).toEqual([]);
    expect(st.acts.map((x) => [x['token'], x['units']])).toEqual([[TDUST, 1_000_000n]]);
    m.putAwayEndedDeposit(VAULT);
    const pub = m.putMoneyIn('u1', opened('c1'), VAULT, PUBLIC_PUB, '2.5', 1_000n, REG);
    if (pub.of !== m.PUT_IN.started) throw new Error('it starts');
    expect(await pub.ended).toMatchObject({ of: 'done', kind: 'public', chainTransaction: HASH });
    /* RED WHEN: a public pick is put in privately, or of another token or amount. */
    expect(st.runs.map((x) => [x.kind, x.money])).toEqual([['public', { token: PUB, value: 250n }]]);
    expect(st.acts).toHaveLength(1);
    /* RED WHEN: the public deposit is handed this signer's seat, records or keeping as well as what a public deposit needs. */
    expect(Object.keys(st.runs[0]!.doors).sort()).toEqual([
      'account',
      'builder',
      'company',
      'indexer',
      'onChain',
      'pay',
      'progress',
      'service',
      'sleep'
    ]);
    /* RED WHEN: a public deposit's reads of the vault and of the indexer ask the wallet who holds the vault more than once. */
    expect(st.holdersAsked).toBe(1);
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
      return { of: 'done', steps: 2, relayed: 1, outcome: { vault: VAULT, state: 'recorded', created: HASH } };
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
      step: m.DEPOSIT_STEP.provingTheDeposit,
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
      return { of: 'done', steps: 2, relayed: 1, outcome: { vault: VAULT, state: 'recorded' } };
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
    expect([st.acts.length, st.runs.length]).toEqual([1, 0]);
    st.act = aWalletDeposit();
    expect(m.putMoneyIn('u1', opened('c1'), OTHER_VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG).of).toBe('started');
    expect(m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG).of).toBe('started');
    await flush();
  });
});

describe('the steps a deposit shows', () => {
  it('lists one step for each stage the deposit reports, in order, each with its usual time or none', async () => {
    const { m } = await load();
    /* RED WHEN: a private deposit's steps are not the two its wallet action runs through: the window, then the deposit made in the wallet. */
    expect(m.depositSteps('private', true)).toEqual(['paying-in-your-wallet', 'proving-the-deposit']);
    /* RED WHEN: a public deposit's steps are not the five it runs through, in order. */
    expect(m.depositSteps('public', true)).toEqual([
      'checking-the-vault',
      'proving-the-deposit',
      'paying-in-your-wallet',
      'sending',
      'waiting-for-the-chain'
    ]);
    /* RED WHEN: a private deposit in a tab with no company key names a second wallet window: the wallet opens the records itself. */
    expect(m.depositSteps('private', false)).toEqual(m.depositSteps('private', true));
    expect(m.depositSteps('public', false)).toEqual(m.depositSteps('public', true));
    for (const kind of ['private', 'public'] as const satisfies readonly DepositKind[]) {
      /* RED WHEN: a private deposit made whole in the wallet shows the page's old proving time, which was never measured for it. */
      for (const s of m.depositSteps(kind, false))
        expect(m.usualSecondsOf(kind, s), `${kind} ${s}`).toBe(
          s === 'proving-the-deposit' && kind === 'public' ? 2 : null
        );
    }
    expect(m.DEPOSIT_METHODS).toEqual([{ id: 'from-your-wallet', kinds: ['private', 'public'] }]);
    expect(m.DEPOSIT_METHODS.map((x): DepositMethod => x.id)).toEqual(['from-your-wallet']);
  });

  it('moves through the steps as the deposit reports them', async () => {
    const { m } = await load();
    for (const [pick, want] of [
      [
        PRIVATE_TDUST,
        [
          [1, 'paying-in-your-wallet'],
          [2, 'proving-the-deposit']
        ]
      ],
      [
        PUBLIC_PUB,
        [
          [1, 'checking-the-vault'],
          [2, 'proving-the-deposit'],
          [3, 'paying-in-your-wallet'],
          [4, 'sending'],
          [5, 'waiting-for-the-chain']
        ]
      ]
    ] as const) {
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
      expect(steps, pick.kind).toEqual(want);
    }
  });
});

describe('how a deposit ended, and whether anything may have been sent', () => {
  it('shows the transaction the wallet saw the chain make a private deposit in, and none while the chain cannot name it', async () => {
    const { m } = await load();
    const r = m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG);
    if (r.of !== m.PUT_IN.started) throw new Error('it starts');
    expect(await r.ended).toMatchObject({ of: 'done', chainTransaction: HASH, notYetSpendable: false });
    m.putAwayEndedDeposit(VAULT);
    st.act = aWalletDeposit({ vault: VAULT, state: 'not-yet-spendable' });
    const unnamed = m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG);
    if (unnamed.of !== m.PUT_IN.started) throw new Error('it starts');
    /* RED WHEN: a deposit whose note the chain holds and whose transaction it cannot name yet shows any transaction, or is said to be payable out. */
    expect(await unnamed.ended).toMatchObject({ of: 'done', chainTransaction: null, notYetSpendable: true });
  });

  it('names which refusal the wallet stopped a private deposit with, as the wallet really sends it, and prints no key or code', async () => {
    const { m } = await load();
    const stopped =
      (extra: Record<string, unknown>, unconfirmed: number, outcome?: Record<string, string>) =>
      async (): Promise<unknown> => ({
        of: 'stopped',
        step: 3,
        steps: 4,
        relayed: 0,
        unconfirmed,
        why: 'check-failed',
        ...(outcome === undefined ? {} : { outcome }),
        ...extra
      });
    const K = 'act.private-deposit.why.';
    /* A held refusal arrives after the wallet told state not-yet-seen, with the 422 deposit POST counted as handed over. */
    const held = { vault: VAULT, state: 'not-yet-seen' };
    const cases: [
      Record<string, unknown>,
      number,
      Record<string, string> | undefined,
      string | undefined,
      boolean,
      string
    ][] = [
      [
        { refused: `${K}not-made`, code: 'not-made' },
        0,
        undefined,
        'not-made',
        false,
        'a refused build step reaches the page as the same unexplained failure'
      ],
      [
        { refused: `${K}held.declined`, code: 'declined' },
        1,
        held,
        'declined',
        true,
        'a fee the person said no to is not told apart'
      ],
      [
        { refused: `${K}held.too-little-dust`, code: 'too-little-dust' },
        1,
        held,
        'too-little-dust',
        true,
        'too little DUST is not told apart'
      ],
      [
        { refused: `${K}held.not-paid`, code: 'not-paid' },
        1,
        held,
        'not-paid',
        true,
        'a fee not paid is not told apart'
      ],
      [
        { refused: `${K}held.network-refused`, code: 'network-refused' },
        1,
        held,
        'network-refused',
        true,
        'a network refusal is not told apart'
      ],
      [
        { refused: `${K}held.something-new`, code: 'something-new' },
        1,
        held,
        undefined,
        true,
        'a key the page has no words for is given words of its own'
      ],
      [{ refused: `${K}not-yet-seen` }, 1, held, undefined, true, 'another refusal is given the held words'],
      [{}, 0, undefined, undefined, false, 'a stop with no refusal is given a refusal kind']
    ];
    for (const [extra, unconfirmed, outcome, kind, maybe, redWhen] of cases) {
      st.act = stopped(extra, unconfirmed, outcome);
      const r = m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG);
      if (r.of !== m.PUT_IN.started) throw new Error('it starts');
      const end: DepositNow = await r.ended;
      if (end.of !== 'failed') throw new Error('it fails');
      /* RED WHEN: ${redWhen}. */
      expect(end.stopped, redWhen).toBe(kind);
      /* RED WHEN: naming the refusal changes whether the deposit may have been sent. */
      expect(end.mayHaveBeenSent, redWhen).toBe(maybe);
      /* RED WHEN: a key or a code of the wallet's is handed on as a reason, so the page prints it. */
      expect(end.reasons, redWhen).toEqual([]);
      expect(end.refusal).toBe('did-not-finish');
      m.putAwayEndedDeposit(VAULT);
    }
  });

  it('says a stop with no outcome may have sent the deposit when anything was handed over, and not when nothing was', async () => {
    const { m } = await load();
    const cases: [number, number, boolean][] = [
      [1, 0, true],
      [0, 1, true],
      [2, 1, true],
      [0, 0, false]
    ];
    for (const [relayed, unconfirmed, maybe] of cases) {
      st.act = async () => ({ of: 'stopped', step: 3, steps: 4, relayed, unconfirmed, why: 'went-quiet' });
      const r = m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG);
      if (r.of !== m.PUT_IN.started) throw new Error('it starts');
      const end: DepositNow = await r.ended;
      /* RED WHEN: a wallet window that ended with no answer, after the deposit was handed to the service, is said to have sent nothing. */
      expect(end.of === 'failed' ? end.mayHaveBeenSent : end.of, `relayed ${relayed}, unconfirmed ${unconfirmed}`).toBe(
        maybe
      );
      m.putAwayEndedDeposit(VAULT);
    }
  });

  it('says something may have been sent whenever the wallet relayed the deposit or could not tell, and never when nothing left', async () => {
    const { m, op } = await load();
    const { WalletClosed } = await import('vaults-web-shared/wallet-sign-in.js');
    const at = (stages: string[], e: unknown) => async (doors: Doors) => {
      for (const s of stages) doors.progress(s);
      throw e;
    };
    const SENDING = ['checking the vault', 'building the deposit', 'asking your wallet', 'sending the deposit'];
    const privateCases: [string, NonNullable<typeof st.act>, boolean, string, string][] = [
      [
        'declined in the window',
        async () => {
          throw new WalletClosed({ of: 'declined' }, 'declined');
        },
        false,
        'declined',
        'a deposit declined in the wallet is said to have sent money'
      ],
      [
        'refused before the send',
        aStoppedDeposit('check-failed', 2, 0, 0),
        false,
        'did-not-finish',
        'a refusal before anything was relayed sends the person to check a deposit that never left'
      ],
      [
        'relayed, not yet seen',
        aStoppedDeposit('check-failed', 3, 1, 0, { vault: VAULT, state: 'not-yet-seen' }),
        true,
        'did-not-finish',
        'a deposit relayed and not yet seen lets the person try again'
      ],
      [
        'refused relay',
        aStoppedDeposit('check-failed', 3, 0, 1, { vault: VAULT }),
        true,
        'did-not-finish',
        'a deposit the page said it did not send is believed: the page may hold it'
      ],
      [
        'relayed in the deposit step',
        aStoppedDeposit('no-relay-answer', 3, 1, 0, { vault: VAULT }),
        true,
        'did-not-finish',
        'a deposit relayed with no answer after is said to have sent nothing'
      ],
      [
        'an anchor first, unconfirmed',
        aStoppedDeposit('check-failed', 2, 0, 1, { upkeep: 'partial' }),
        false,
        'did-not-finish',
        "a send the action made before the deposit's own step, the anchor of the company's records, is taken for the deposit, and the person waits out a deposit that was never built"
      ],
      [
        'window gone',
        aStoppedDeposit('stopped', 2, 0, 0, { vault: VAULT, state: 'landed-not-recorded' }),
        true,
        'did-not-finish',
        'a deposit the wallet saw land and not yet recorded is said to have sent nothing'
      ]
    ];
    for (const [name, act, maybe, refusal, redWhen] of privateCases) {
      st.act = act;
      const r = m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG);
      if (r.of !== m.PUT_IN.started) throw new Error('it starts');
      const end: DepositNow = await r.ended;
      expect(
        end.of === 'failed' ? [end.mayHaveBeenSent, end.refusal] : end.of,
        `RED WHEN: ${redWhen} (${name})`
      ).toEqual([maybe, refusal]);
      expect(end, name).not.toHaveProperty('until');
      m.putAwayEndedDeposit(VAULT);
    }
    for (const [state, why] of [
      ['recorded', 'check-failed'],
      ['not-yet-spendable', 'out-of-time']
    ] as const) {
      st.act = aStoppedDeposit(why, 4, 2, 1, { vault: VAULT, state, created: HASH });
      const r = m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG);
      if (r.of !== m.PUT_IN.started) throw new Error('it starts');
      /* RED WHEN: a deposit the wallet recorded, whose action stopped afterwards in its upkeep, is said to have failed, so the person puts the money in again. */
      expect(await r.ended, state).toMatchObject({
        of: 'done',
        kind: 'private',
        chainTransaction: HASH,
        notYetSpendable: state === 'not-yet-spendable'
      });
      m.putAwayEndedDeposit(VAULT);
    }
    const publicCases: [string, (doors: Doors) => Promise<unknown>, boolean, string][] = [
      [
        'public not yet seen, its stage unsaid',
        at([], new op.PublicDepositNotYetSeen(VAULT, 1)),
        true,
        'a public deposit that may still arrive is said to have sent nothing because its stage was not reported'
      ],
      [
        'public not yet seen',
        at(SENDING, new op.PublicDepositNotYetSeen(VAULT, 1, new Error('the indexer did not answer'))),
        true,
        'a public deposit that may still arrive lets the person try again'
      ],
      [
        'public refused before the send',
        at(['checking the vault'], new Error('this vault is not adopted')),
        false,
        'a public refusal before the send is said to have sent money'
      ]
    ];
    for (const [name, run, maybe, redWhen] of publicCases) {
      st.publicRun = run;
      const r = m.putMoneyIn('u1', opened('c1'), VAULT, PUBLIC_PUB, '1', 5_000_000n, REG);
      if (r.of !== m.PUT_IN.started) throw new Error('it starts');
      const end: DepositNow = await r.ended;
      expect(end.of === 'failed' ? end.mayHaveBeenSent : end.of, `RED WHEN: ${redWhen} (${name})`).toBe(maybe);
      m.putAwayEndedDeposit(VAULT);
    }
  });

  it("hands on the shared code's own reasons, causes and all, and a code for a screen to word", async () => {
    const { m, op } = await load();
    st.publicRun = async (doors) => {
      doors.progress('sending the deposit');
      throw new op.PublicDepositNotYetSeen(VAULT, 1, new Error('the indexer did not answer'));
    };
    const r = m.putMoneyIn('u1', opened('c1'), VAULT, PUBLIC_PUB, '1', 500n, REG);
    if (r.of !== m.PUT_IN.started) throw new Error('it starts');
    const end = await r.ended;
    if (end.of !== 'failed') throw new Error('it fails');
    expect(end.reasons).toEqual([
      expect.stringMatching(/^the public deposit may have been sent/),
      'the indexer did not answer'
    ]);
    expect(end.refusal).toBe('did-not-finish');
    /* RED WHEN: Try again and the time the person is told not to put the money in again before leave out the margin for a device clock ahead of the chain's, which the page waits out before it says a deposit never landed. */
    expect(end.until).toBe(1 + op.DEPOSIT_CLOCKS_MAY_DIFFER_MS);
    expect(end.until).toBe(op.publicDepositCannotLandAfter(1));
    m.putAwayEndedDeposit(VAULT);
    st.publicRun = async (doors) => {
      doors.progress('sending the deposit');
      throw new op.PublicDepositSignedNotSent(VAULT, 7, new Error('not exactly this'));
    };
    const signed = m.putMoneyIn('u1', opened('c1'), VAULT, PUBLIC_PUB, '1', 500n, REG);
    if (signed.of !== m.PUT_IN.started) throw new Error('it starts');
    const signedEnd = await signed.ended;
    if (signedEnd.of !== 'failed') throw new Error('it fails');
    /* RED WHEN: a deposit the wallet signed and the service did not send reads as nothing sent, or with another time than the one it can still be sent until. */
    expect(signedEnd.mayHaveBeenSent).toBe(true);
    expect(signedEnd.until).toBe(op.publicDepositCannotLandAfter(7));
    /* RED WHEN: a deposit the wallet signed and this page did not send is not told apart from one that may have been sent without the page being told. */
    expect(signedEnd.signedNotSent).toBe(true);
    expect(end).not.toHaveProperty('signedNotSent');
    m.putAwayEndedDeposit(VAULT);
    st.publicRun = async (doors) => {
      doors.progress('sending the deposit');
      throw new Error('the connection closed');
    };
    const lost = m.putMoneyIn('u1', opened('c1'), VAULT, PUBLIC_PUB, '1', 500n, REG);
    if (lost.of !== m.PUT_IN.started) throw new Error('it starts');
    const lostEnd = await lost.ended;
    if (lostEnd.of !== 'failed') throw new Error('it fails');
    /* RED WHEN: a public deposit whose time to live was never read is given one the page made up from its own clock. */
    expect(lostEnd.mayHaveBeenSent).toBe(true);
    expect(lostEnd).not.toHaveProperty('until');
    m.putAwayEndedDeposit(VAULT);
    for (const [why, e, said, until] of [
      ['the chain refused it', new op.PublicDepositRefused(VAULT, 'c4'.repeat(32)), m.CHAIN_SAID.refused, undefined],
      ['it never landed', new op.PublicDepositNeverLanded(VAULT, 9), m.CHAIN_SAID.neverLanded, 9]
    ] as const) {
      st.publicRun = async (doors) => {
        doors.progress('sending the deposit');
        throw e;
      };
      const ended = m.putMoneyIn('u1', opened('c1'), VAULT, PUBLIC_PUB, '1', 500n, REG);
      if (ended.of !== m.PUT_IN.started) throw new Error('it starts');
      const end2 = await ended.ended;
      if (end2.of !== 'failed') throw new Error('it fails');
      /* RED WHEN: a public deposit the chain answered for, with nothing in the vault, is held back as one that may still arrive, or loses what the chain said. */
      expect([end2.mayHaveBeenSent, end2.chainSaid, end2.until], why).toEqual([false, said, until]);
      m.putAwayEndedDeposit(VAULT);
    }
    /* RED WHEN: a private deposit starts for somebody not signed in, or asks the wallet. */
    st.signedIn = false;
    const s = m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG);
    if (s.of !== m.PUT_IN.started) throw new Error('it starts');
    expect(await s.ended).toMatchObject({
      of: 'failed',
      mayHaveBeenSent: false,
      refusal: 'not-signed-in',
      reasons: []
    });
    expect(st.acts).toEqual([]);
    m.putAwayEndedDeposit(VAULT);
    const p = m.putMoneyIn('u1', opened('c1'), VAULT, PUBLIC_PUB, '1', 500n, REG);
    if (p.of !== m.PUT_IN.started) throw new Error('it starts');
    expect(await p.ended).toMatchObject({ of: 'failed', mayHaveBeenSent: false, refusal: 'not-signed-in' });
    expect(st.runs.filter((x) => x.kind === 'public')).toHaveLength(5);
  });
});

describe('check my last deposit', () => {
  it("checks this browser's private deposits only, files nothing, and hands a screen what it found as codes", async () => {
    const { m } = await load();
    const given: Doors[] = [];
    st.check = async (doors) => {
      given.push(doors);
      return { deposit: { state: 'still-on-its-way', until: 1234 }, named: 0, unnamed: 2, toName: 1 };
    };
    const found: LastDepositChecked = await m.checkMyLastDeposit('u1', aViewOf('c1'), VAULT);
    expect(found).toMatchObject({
      of: m.CHECKED.checked,
      deposit: 'still-on-its-way',
      until: 1234,
      notYetSpendable: false,
      named: 0,
      unnamed: 2,
      toName: 1
    });
    expect(given).toHaveLength(1);
    expect('payments' in given[0]!).toBe(false);
    /* RED WHEN: the page's check files what it finds, signing on the page, instead of leaving it to a signer's wallet. */
    expect(st.checkedHow).toEqual([{ files: false }]);
    /* RED WHEN: the check is handed a way to pay or a seat's secret. */
    expect(given[0]).toMatchObject({
      me: MINE,
      records: HERE.records,
      inFlight: { isDepositsInFlight: true, opener: MINE }
    });
    await expect((given[0]!.pay as (a: unknown) => Promise<unknown>)({})).rejects.toThrow(/web-12-deposit-check-pays/);
    expect(found.of === 'checked' ? found.forSupport : '').toMatch(/has not reached the vault yet/);
    st.check = async () => ({
      deposit: { state: 'journalled-not-seen', until: 5678 },
      named: 0,
      unnamed: 0,
      toName: 0,
      alsoJournalled: [
        {
          state: 'journalled-not-seen',
          until: 4321,
          checked: { from: 'the-vaults-journal', token: TDUST, value: 1_500_000n }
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
    st.check = async () => ({ deposit: { state: 'landed-owed-its-record' }, named: 0, unnamed: 0, toName: 0 });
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
      named: 0,
      unnamed: 0,
      toName: 0,
      checked
    });
    st.check = judged({ from: 'the-vaults-journal', token: TDUST.toUpperCase(), value: 1_500_000n });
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
    st.check = judged({ from: 'the-vaults-journal', token: 'ee'.repeat(32), value: 2n });
    expect(await m.checkMyLastDeposit('u1', aViewOf('c1'), VAULT, REG)).toMatchObject({
      deposited: null,
      unshown: m.AMOUNT_UNSHOWN.tokenNotListed
    });
    st.check = async () => ({ deposit: { state: 'none' }, named: 0, unnamed: 0, toName: 0 });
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
    st.check = async () => ({ deposit: { state: 'none' }, named: 0, unnamed: 0, toName: 0 });
    expect(await m.checkMyLastDeposit('u1', aViewOf('c1'), VAULT)).toMatchObject({ of: 'checked', deposit: 'none' });
    expect(st.released).toBe(1);
  });

  it('says a vault whose copy could not be gathered off the chain as unread, with why, and checks nothing for it', async () => {
    const { m } = await load();
    let checked = 0;
    st.check = async () => {
      checked += 1;
      return { deposit: { state: 'none' }, named: 0, unnamed: 0, toName: 0 };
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

describe('a vault the service says it refuses stops the deposit before the wallet is asked', () => {
  const REFUSED = [
    'start-owed',
    'not-on-chain-yet',
    'not-fundable',
    'account-not-handed-over',
    'account-not-fundable',
    'held-by-other-keys'
  ] as const;
  const nothingAsked = () => [st.acts, st.runs, st.paid, st.holdersAsked, st.released];

  /* RED WHEN: a vault whose standing says the service refuses it still asks the wallet, builds a deposit, holds the company key or starts a deposit, private or public. */
  it.each(REFUSED)(
    'stops a private and a public deposit into a vault that stands %s, with nothing built, claimed or sent',
    async (standing) => {
      const { m } = await load();
      st.companyKey = null;
      expect(m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG, standing)).toEqual({
        of: 'vault-refused',
        standing
      });
      expect(m.putMoneyIn('u1', opened('c1'), VAULT, PUBLIC_PUB, '1', 500n, REG, standing)).toEqual({
        of: 'vault-refused',
        standing
      });
      await flush();
      expect(nothingAsked()).toEqual([[], [], [], 0, 0]);
      expect(m.depositNow(VAULT)).toBeNull();
    }
  );

  /* RED WHEN: any standing the vaults can be reported in, other than the one the service funds and an unreadable answer, is not refused by the page, so a standing added later slips past it. */
  it('refuses every standing a vault can have except the funded one and unknown', async () => {
    const { m } = await load();
    const { VAULT: STANDS } = await import('vaults-web-shared/vault-standing.js');
    const standings = Object.values(STANDS);
    expect(standings).toHaveLength(8);
    for (const standing of standings) {
      const lets = standing === STANDS.held || standing === STANDS.unknown;
      expect(
        m.serviceRefusesVault(standing),
        `RED WHEN: the page's answer for ${standing} differs from the service's`
      ).toBe(!lets);
    }
    expect(m.serviceRefusesVault(undefined)).toBe(false);
  });

  /* RED WHEN: a vault the service funds, or one with no answer or an unreadable one, is stopped, so the deposit no longer goes on to the checks that follow. */
  it.each(['held-by-committee', 'unknown', undefined] as const)(
    'lets a deposit into a vault with the answer %s go on as before',
    async (standing) => {
      const { m } = await load();
      const r = m.putMoneyIn('u1', opened('c1'), VAULT, PRIVATE_TDUST, '1', 5_000_000n, REG, standing);
      if (r.of !== m.PUT_IN.started) throw new Error('it starts');
      expect(await r.ended).toMatchObject({ of: 'done', kind: 'private' });
      expect(st.acts).toHaveLength(1);
    }
  );
});
