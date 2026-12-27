// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { StaticAssetRegistry } from 'vaults-core/core/assets.js';
import { KitProvider, languagesFrom, privateAmount, publicAmount } from 'vaults-ui';
import type * as KeyringModule from 'vaults-web-shared/keyring.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as AccountBalancesModule from '../adapters/account-balances.js';
import { accountBalancesFrom } from '../adapters/account-balances.js';
import type * as CompanyRecordsModule from '../adapters/company-records.js';
import type { Company } from '../adapters/company-records.js';
import type * as CompanyVaultsReadModule from '../adapters/company-vaults-read.js';
import type * as CreationStandingModule from '../adapters/creation-standing.js';
import type * as DepositModule from '../adapters/deposit.js';
import type * as FilingJudgeModule from '../adapters/filing-judge.js';
import type * as HandoverStateModule from '../adapters/handover-state.js';
import type * as SessionModule from '../adapters/session.js';
import type * as VaultPrivateMoneyModule from '../adapters/vault-private-money.js';
import type * as VaultRowsModule from '../adapters/vault-rows.js';
import { ENGLISH } from '../english.test-support.js';
import { untilPageShown, untilShown } from '../page-shown.test-support.js';

/* THE VAULT PAGE'S DEPOSIT AND CHECK MY LAST DEPOSIT, drawn in the frame over a company's records. */
const state = vi.hoisted(() => ({
  company: null as unknown,
  publicReads: 0,
  companyReads: 0,
  privateReads: 0,
  priv: { of: 'nothing-yet' } as unknown,
  pub: { amounts: [], unrecognised: 0 } as unknown,
  /* Who is told when the person's wallet releases a company's key to this tab. */
  released: new Set<(accountId: string) => void>()
}));
/* The page's own view and judges, with only what follows stood in for. */

vi.mock('../adapters/filing-judge.js', async (real) => ({
  ...(await real<typeof FilingJudgeModule>())
}));
vi.mock('vaults-web-shared/keyring.js', async (real) => ({
  ...(await real<typeof KeyringModule>()),
  watchCompanyKeyReleased: (watch: (accountId: string) => void) => {
    state.released.add(watch);
    return () => {
      state.released.delete(watch);
    };
  }
}));
const dp = vi.hoisted(() => ({
  now: null as unknown,
  watchers: new Set<() => void>(),
  put: [] as unknown[][],
  checks: [] as unknown[][],
  checkGate: null as Promise<unknown> | null,
  checkAnswer: null as unknown,
  keyHeld: true,
  set(now: unknown) {
    this.now = now;
    for (const w of [...this.watchers]) w();
  }
}));
vi.mock('../adapters/creation-standing.js', async (real) => ({
  ...(await real<typeof CreationStandingModule>()),
  creationOf: async () => ({
    company: 'c-1',
    standing: null,
    awaitingSecondPress: false,
    kept: false,
    confirmedFinished: false,
    mark: null
  })
}));
vi.mock('../adapters/company-records.js', async (real) => ({
  ...(await real<typeof CompanyRecordsModule>()),
  readCompany: async () => {
    state.companyReads += 1;
    return state.company;
  }
}));
vi.mock('../adapters/company-vaults-read.js', async (real) => ({
  ...(await real<typeof CompanyVaultsReadModule>()),
  readVaultPublicMoney: async () => {
    state.publicReads += 1;
    return state.pub;
  },
  readVaultName: async () => null
}));
vi.mock('../adapters/handover-state.js', async (real) => ({
  ...(await real<typeof HandoverStateModule>()),
  readHandover: async () => ({ of: 'held' })
}));
vi.mock('../adapters/vault-private-money.js', async (real) => ({
  ...(await real<typeof VaultPrivateMoneyModule>()),
  readVaultPrivateMoney: async () => {
    state.privateReads += 1;
    return state.priv;
  }
}));
vi.mock('../adapters/vault-rows.js', async (real) => ({
  ...(await real<typeof VaultRowsModule>()),
  readVaultRows: async () => []
}));
vi.mock('../adapters/session.js', async (real) => ({
  ...(await real<typeof SessionModule>()),
  companyNamesFor: async () => new Map()
}));
vi.mock('../adapters/account-balances.js', async (real) => ({
  ...(await real<typeof AccountBalancesModule>()),
  askForAccountBalances: async () =>
    accountBalancesFrom(
      {
        addresses: { private: `mn_shield-addr_test1${'q'.repeat(60)}` },
        balances: [{ token: 'ab'.repeat(32), amount: '2500000', visibility: 'private' }],
        read: { private: Date.now(), public: Date.now() }
      },
      Date.now(),
      new StaticAssetRegistry([
        {
          code: 'ab'.repeat(32),
          symbol: 'PRV',
          name: 'Private token',
          decimals: 6,
          ledger: { shielded: 'ab'.repeat(32), unshielded: null },
          enabled: true,
          sortOrder: 60
        }
      ])
    )
}));
vi.mock('../adapters/deposit.js', async (real) => ({
  ...(await real<typeof DepositModule>()),
  putMoneyIn: (...args: unknown[]) => {
    dp.put.push(args);
    return { of: 'vault-refused', standing: args[7] };
  },
  depositNow: () => dp.now,
  watchDeposit: (_vault: string, watcher: () => void) => {
    dp.watchers.add(watcher);
    return () => {
      dp.watchers.delete(watcher);
    };
  },
  companyKeyHeldHere: () => dp.keyHeld,
  checkMyLastDeposit: async (...args: unknown[]) => {
    dp.checks.push(args);
    if (dp.checkGate !== null) await dp.checkGate;
    return dp.checkAnswer;
  }
}));

const { PageView } = await import('../app.js');
const { Shell } = await import('../shell/shell.js');
const { SessionProvider } = await import('../session.js');
const { DEFAULT_PREFERENCES } = await import('../preferences.js');
const { addressOf } = await import('../router.js');
const { VIEWS } = await import('../pages.js');
const { DEPOSIT_STEP } = await import('../adapters/deposit.js');

(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {
    /* nothing to do in a test */
  }
  unobserve() {
    /* nothing to do in a test */
  }
  disconnect() {
    /* nothing to do in a test */
  }
};
Element.prototype.scrollIntoView ??= function scrollIntoView() {
  /* nothing to do in a test */
};
Element.prototype.hasPointerCapture ??= function hasPointerCapture() {
  return false;
};
const EN = ENGLISH;
const LANGUAGES = languagesFrom({ './locales/en.json': EN });
const VAULT = 'ab'.repeat(32);
const company = (): Company => ({
  of: 'open',
  id: 'c-1',
  name: 'Northwind',
  signers: [{ id: 's1', name: 'Priya' }],
  approvalsNeeded: { of: 'read', value: 1 },
  proposals: { of: 'read', value: [] },
  runs: { of: 'read', value: [] },
  people: { of: 'read', value: [] },
  vaults: {
    of: 'read',
    value: [{ vault: VAULT, recordedAt: '2026-09-01T00:00:00.000Z', standing: 'held-by-committee' }]
  },
  invitations: { of: 'read', value: [] }
});

async function draw() {
  window.history.replaceState(null, '', addressOf('vault', { vault: VAULT }));
  const session = {
    person: { id: 'u1', name: 'Priya' },
    companies: [{ id: 'c-1', createdAt: '2026-09-01T00:00:00.000Z', signers: 1 }],
    company: 'c-1',
    chooseCompany: vi.fn(),
    viewer: { signedIn: true, view: VIEWS.company, signs: true },
    chooseView: vi.fn(),
    preferences: DEFAULT_PREFERENCES,
    choose: vi.fn(),
    signOut: vi.fn(),
    mac: true,
    companiesChanged: vi.fn(async () => undefined)
  };
  const view = render(
    <KitProvider languages={LANGUAGES} pick="en">
      <SessionProvider session={session}>
        <Shell current="vault">
          <PageView id="vault" params={{ vault: VAULT }} />
        </Shell>
      </SessionProvider>
    </KitProvider>
  );
  await untilPageShown(view.container);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 5));
  });
  return view.container;
}
const q = (c: ParentNode, sel: string) => c.querySelector<HTMLElement>(sel);
const button = (c: ParentNode, action: string) =>
  c.querySelector<HTMLButtonElement>(`[data-screen=vault] [data-action=${action}]`)!;
const settle = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 5));
  });
};
const running = (n: number) => {
  const steps = Object.values(DEPOSIT_STEP);
  return {
    of: 'running',
    kind: 'private',
    amount: privateAmount(1_250_000n, 6, 'PRV'),
    steps,
    step: steps[n - 1],
    n,
    since: Date.now()
  };
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  state.company = company();
  state.publicReads = 0;
  state.companyReads = 0;
  state.privateReads = 0;
  state.priv = { of: 'nothing-yet' };
  state.pub = { amounts: [], unrecognised: 0 };
  dp.now = null;
  dp.watchers.clear();
  dp.put = [];
  dp.checks = [];
  dp.checkGate = null;
  dp.keyHeld = true;
  dp.checkAnswer = {
    of: 'checked',
    deposit: 'none',
    until: null,
    unnamed: 0,
    toName: 0,
    forSupport: '',
    deposited: null,
    unshown: null,
    earlier: []
  };
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the vault page's deposit", () => {
  /* RED WHEN: Deposit or Check my last deposit is still shown as not built, cannot be pressed, or Deposit does not open the right-hand panel on the ways to put money in. */
  it('shows Deposit and Check my last deposit ready to press, and Deposit opens the panel on the ways to put money in', async () => {
    const c = await draw();
    for (const action of ['deposit', 'check-last-deposit']) {
      expect(button(c, action).disabled, action).toBe(false);
      expect(button(c, action).hasAttribute('data-soon'), action).toBe(false);
    }
    expect(button(c, 'deposit').textContent).toBe('Deposit');
    expect(document.querySelector('[data-panel]')).toBeNull();
    await act(async () => {
      fireEvent.click(button(c, 'deposit'));
    });
    await untilShown(() => document.querySelector('[data-panel] [data-deposit-methods]'), 'the ways to put money in');
    expect(document.querySelector('[data-panel]')!.textContent).toContain('Deposit');
    expect(dp.checks).toHaveLength(0);
  });

  /* RED WHEN: the page stops a deposit for where the vault is said to stand; only the person's wallet, reading the chain, may. */
  it('puts money into a vault whatever the page says of it, leaving the wallet to judge', async () => {
    state.company = {
      ...company(),
      vaults: { of: 'read', value: [{ vault: VAULT, recordedAt: '2026-09-01T00:00:00.000Z', standing: 'unknown' }] }
    };
    const c = await draw();
    await act(async () => {
      fireEvent.click(button(c, 'deposit'));
    });
    await untilShown(() => document.querySelector('[data-panel] [data-deposit-methods]'), 'the ways to put money in');
    const panel = (): HTMLElement => document.querySelector<HTMLElement>('[data-panel]')!;
    await act(async () => {
      fireEvent.click(panel().querySelector('[data-action=choose-method]')!);
    });
    await act(async () => {
      fireEvent.click(panel().querySelector('[data-action=show-account-tokens]')!);
      await new Promise((r) => setTimeout(r, 5));
    });
    await act(async () => {
      fireEvent.click(panel().querySelector('[data-token-side=private] [data-token-choice]')!);
    });
    await act(async () => {
      fireEvent.change(panel().querySelector('[data-field=deposit-amount]')!, { target: { value: '1' } });
    });
    await act(async () => {
      fireEvent.click(panel().querySelector('[data-action=put-money-in]')!);
    });
    expect(dp.put).toHaveLength(1);
  });

  /* RED WHEN: Check my last deposit does not show at once that it was taken, a second press runs a second check, or its answer is not opened in the panel with the words that only private deposits are checked there. */
  it('checks the last deposit once, shows the press as taken, and opens the panel on what was found', async () => {
    let answer!: (v: unknown) => void;
    dp.checkGate = new Promise((r) => {
      answer = r;
    });
    const c = await draw();
    await act(async () => {
      button(c, 'check-last-deposit').click();
      button(c, 'check-last-deposit').click();
      await Promise.resolve();
    });
    expect(dp.checks).toEqual([['u1', expect.objectContaining({ company: 'c-1' }), VAULT]]);
    expect(button(c, 'check-last-deposit').disabled).toBe(true);
    expect(
      q(c, `[data-action=check-last-deposit] [data-slot=spinner][aria-label="${EN['deposit.check.waiting']}"]`)
    ).not.toBeNull();
    expect(document.querySelector('[data-panel]')).toBeNull();
    await act(async () => {
      answer(undefined);
    });
    await untilShown(() => document.querySelector('[data-panel] [data-deposit=checked]'), 'the answer of the check');
    expect(document.querySelector('[data-panel] [data-check-says]')!.textContent).toBe(
      EN['deposit.check.nothingWaiting']
    );
    expect(document.querySelector('[data-panel] [data-private-only]')!.textContent).toContain(
      'Your wallet tells you of any deposit it made from this device'
    );
    expect(button(c, 'check-last-deposit').disabled).toBe(false);
    expect(dp.checks).toHaveLength(1);
  });

  /* RED WHEN: in a tab that holds no company key, Check my last deposit opens the person's wallet on the page's first press without naming that window first, the naming is not in the panel it opens, or the check does not run on the press that follows. */
  it('names the wallet window before Check my last deposit opens it, in a tab that holds no company key, and checks only on the next press', async () => {
    dp.keyHeld = false;
    const c = await draw();
    await act(async () => {
      button(c, 'check-last-deposit').click();
      await Promise.resolve();
    });
    expect(dp.checks).toHaveLength(0);
    await untilShown(
      () => document.querySelector('[data-panel] [data-wallet-window-named]'),
      'the naming of the wallet window'
    );
    expect(document.querySelector('[data-panel] [data-wallet-window-named]')!.textContent).toBe(
      "Your wallet opens first, to open your company's records on this device. Nothing is paid. In your wallet, press Sign my records key."
    );
    await act(async () => {
      fireEvent.click(document.querySelector('[data-panel] [data-action=check-last-deposit]')!);
      await Promise.resolve();
    });
    await untilShown(() => document.querySelector('[data-panel] [data-deposit=checked]'), 'the answer of the check');
    expect(dp.checks).toEqual([['u1', expect.objectContaining({ company: 'c-1' }), VAULT]]);
  });

  /* RED WHEN: a deposit running for this vault is not shown on the page with its step, there is no way back to the panel from it, Check my last deposit stays pressable while it runs, or the line stays after the deposit is put away. */
  it('shows a deposit that runs with its step and a way back to the panel, and holds Check my last deposit meanwhile', async () => {
    const c = await draw();
    expect(q(c, '[data-deposit-strip]')).toBeNull();
    await act(async () => {
      dp.set(running(1));
    });
    expect(q(c, '[data-deposit-strip=running]')!.textContent).toContain('Putting money in: step 1 of 2.');
    expect(q(c, '[data-check-waits]')!.textContent).toBe('Check my last deposit opens once this deposit has ended.');
    expect(button(c, 'check-last-deposit').disabled).toBe(true);
    await act(async () => {
      dp.set(running(2));
    });
    expect(q(c, '[data-deposit-strip]')!.textContent).toContain('step 2 of 2');
    await act(async () => {
      fireEvent.click(q(c, '[data-action=open-deposit]')!);
    });
    await untilShown(
      () => document.querySelector('[data-panel] [data-deposit=running]'),
      'the running deposit in the panel'
    );
    expect(document.querySelector('[data-panel] [data-step-of]')!.textContent).toBe('Step 2 of 2');
    await act(async () => {
      dp.set(null);
    });
    expect(q(c, '[data-deposit-strip]')).toBeNull();
    expect(button(c, 'check-last-deposit').disabled).toBe(false);
  });

  /* RED WHEN: a deposit that ends while the panel is closed leaves the vault's money as it was read, reads it again for a deposit it has already read it for, or loses the ended deposit from the page before it is read. */
  it("reads the vault's money again when a deposit finishes, and keeps the ended deposit on the page", async () => {
    const c = await draw();
    const before = state.publicReads;
    await act(async () => {
      dp.set(running(2));
    });
    expect(state.publicReads).toBe(before);
    const done = {
      of: 'done',
      kind: 'private',
      amount: privateAmount(1_250_000n, 6, 'PRV'),
      chainTransaction: 'ee'.repeat(32),
      notYetSpendable: false
    };
    await act(async () => {
      dp.set(done);
    });
    await settle();
    expect(state.publicReads).toBe(before + 1);
    expect(q(c, '[data-deposit-strip=done]')!.textContent).toContain('A deposit has finished.');
    await act(async () => {
      dp.set(done);
    });
    await settle();
    expect(state.publicReads).toBe(before + 1);
    await act(async () => {
      dp.set({
        of: 'failed',
        kind: 'private',
        amount: privateAmount(1n, 6, 'PRV'),
        mayHaveBeenSent: true,
        refusal: 'did-not-finish',
        reasons: ['x']
      });
    });
    expect(q(c, '[data-deposit-strip=failed]')!.textContent).toContain('A deposit did not finish.');
  });
});

describe('a public deposit that may still arrive', () => {
  /* RED WHEN: the vault page's panel leaves out until when it may still arrive, or offers another before then. */
  it('is said on the vault page with the time it may still arrive until, and no Try again', async () => {
    const c = await draw();
    await act(async () => {
      dp.set({
        of: 'failed',
        kind: 'public',
        amount: publicAmount(4_000_000n, 6, 'NIGHT'),
        mayHaveBeenSent: true,
        refusal: 'did-not-finish',
        reasons: [],
        until: Date.now() + 3_600_000
      });
    });
    await act(async () => {
      fireEvent.click(q(c, '[data-action=open-deposit]')!);
    });
    const words = await untilShown(
      () => document.querySelector('[data-panel] [data-deposit=failed] [data-failed-words]'),
      'the failed deposit in the panel'
    );
    expect(words!.textContent).toMatch(/^This public deposit may still arrive until /u);
    expect(document.querySelector('[data-panel] [data-action=try-again]')).toBeNull();
  });
});

describe('the page is told once that a deposit finished', () => {
  const done = {
    of: 'done',
    kind: 'private',
    amount: privateAmount(1_250_000n, 6, 'PRV'),
    chainTransaction: 'ee'.repeat(32),
    notYetSpendable: false
  };

  /* RED WHEN: a finished deposit is told to the page again when the vault page is drawn again, so the vault's money is read one more time for a deposit it was already read for. */
  it("does not read the vault's money again when the page is drawn again with the same finished deposit", async () => {
    const first = await draw();
    const mount = state.publicReads;
    await act(async () => {
      dp.set(done);
    });
    await settle();
    expect(state.publicReads).toBe(mount + 1);
    expect(q(first, '[data-deposit-strip=done]')).not.toBeNull();
    cleanup();
    state.publicReads = 0;
    await draw();
    await settle();
    expect(state.publicReads).toBe(mount);
  });

  /* RED WHEN: one deposit that finishes while the panel is open reads the company's records again as well as the vault's money. */
  it("reads the vault's money once, and not the company's records, for a deposit that finishes with the panel open", async () => {
    const c = await draw();
    await act(async () => {
      dp.set(running(2));
    });
    await act(async () => {
      fireEvent.click(q(c, '[data-action=open-deposit]')!);
    });
    await untilShown(
      () => document.querySelector('[data-panel] [data-deposit=running]'),
      'the running deposit in the panel'
    );
    const money = state.publicReads;
    const records = state.companyReads;
    await act(async () => {
      dp.set({ ...done });
    });
    await settle();
    await untilShown(
      () => document.querySelector('[data-panel] [data-deposit=done]'),
      'the finished deposit in the panel'
    );
    expect(state.publicReads).toBe(money + 1);
    expect(state.companyReads).toBe(records);
  });
});

describe('the money held, and its tabs', () => {
  const tabs = (c: ParentNode) =>
    Object.fromEntries(
      [...c.querySelectorAll<HTMLElement>('[data-part=money] [data-slot=tabs-list] [data-filter]')].map((t) => [
        t.dataset.filter,
        t.querySelector('[data-slot=count-pill]')?.textContent ?? null
      ])
    );

  /* RED WHEN: the private side stays unread for want of the company's key after the wallet released that key (by Check my last deposit), or a release for another company reads this vault again. */
  it("reads what the vault holds privately again once the wallet releases the company's key to this tab", async () => {
    state.priv = { of: 'unreadable', why: 'no-keys' };
    const c = await draw();
    expect(q(c, '[data-unreadable=private]')).not.toBeNull();
    const before = state.privateReads;
    await act(async () => {
      for (const w of [...state.released]) w('c-2');
    });
    await settle();
    expect(state.privateReads).toBe(before);
    state.priv = { of: 'held', amounts: [privateAmount(1_500_000n, 6, 'PRV')], unrecognised: 0 };
    await act(async () => {
      for (const w of [...state.released]) w('c-1');
    });
    await settle();
    expect(state.privateReads).toBe(before + 1);
    expect(q(c, '[data-unreadable=private]')).toBeNull();
    expect(tabs(c)).toEqual({ all: '1', private: '1', public: '0' });
  });

  /* RED WHEN: a vault that holds nothing privately yet (which it truly does) shows no 0 on its tabs, or a side that was read and holds something is not counted. */
  it('counts the sides that were read, 0 for a vault that holds nothing yet', async () => {
    expect(tabs(await draw())).toEqual({ all: '0', private: '0', public: '0' });
    cleanup();
    state.priv = { of: 'held', amounts: [privateAmount(5n, 6, 'PRV')], unrecognised: 0 };
    expect(tabs(await draw())).toEqual({ all: '1', private: '1', public: '0' });
  });

  /* RED WHEN: a private side that was not believed or could not be read shows 0 on its tab or counts in All as if it held nothing, or the public side loses its count for it. */
  it('shows no count for a private side that was not believed or could not be read, and counts the public side', async () => {
    for (const priv of [{ of: 'not-believed' }, { of: 'unreadable', why: 'chain' }]) {
      state.priv = priv;
      expect(tabs(await draw()), JSON.stringify(priv)).toEqual({ all: null, private: null, public: '0' });
      cleanup();
    }
  });

  /* RED WHEN: a public side that could not be read shows 0 on its tab or counts in All as if it held nothing, or the private side loses its count for it. */
  it('shows no count for a public side that could not be read, and counts the private side', async () => {
    state.pub = null;
    expect(tabs(await draw())).toEqual({ all: null, private: '0', public: null });
  });
});
