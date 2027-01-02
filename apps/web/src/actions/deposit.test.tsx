// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type { AddressesAndBalancesShown } from 'midnight-identity/profile/addresses-and-balances';
import { type Asset, NIGHT, StaticAssetRegistry } from 'vaults-core/core/assets.js';
import { KitProvider, languagesFrom, privateAmount, publicAmount } from 'vaults-ui';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as AccountBalancesModule from '../adapters/account-balances.js';
import type * as DepositModule from '../adapters/deposit.js';
import { DEPOSIT_STEP, type DepositNow, type LastDepositChecked } from '../adapters/deposit.js';
import { ACT_REFUSAL } from '../adapters/refusals.js';
import { ENGLISH } from '../english.test-support.js';
import { VIEWS } from '../pages.js';
import { DEFAULT_PREFERENCES } from '../preferences.js';
import type * as CompanyRecordsModule from '../records/company-records.js';
import { type Session, SessionProvider } from '../session.js';
import { PanelProvider, RightPanel, usePanel } from '../shell/right-panel.js';

/* The deposit panel, drawn with its real parts: the account's tokens, the adapter's amount check and its steps. */
const dp = vi.hoisted(() => ({
  now: null as unknown,
  watchers: new Set<() => void>(),
  put: [] as unknown[][],
  started: 0,
  running(): boolean {
    return typeof this.now === 'object' && this.now !== null && 'of' in this.now && this.now.of === 'running';
  },
  away: 0,
  checks: [] as unknown[][],
  checkAnswer: null as unknown,
  keyHeld: true,
  set(now: unknown) {
    this.now = now;
    for (const w of [...this.watchers]) w();
  }
}));
const kr = vi.hoisted(() => ({ asked: [] as unknown[][], next: null as Promise<unknown> | null }));
/* The panel is shown without the page's frame, so the view the frame would hand it is handed here. */
vi.mock('../records/company-records.js', async (real) => ({
  ...(await real<typeof CompanyRecordsModule>()),
  useCompanyView: (await import('../adapters/page-view.test-support.js')).useTheViewOfTheTest
}));
vi.mock('../adapters/account-balances.js', async (real) => ({
  ...(await real<typeof AccountBalancesModule>()),
  askForAccountBalances: async (...args: unknown[]) => {
    kr.asked.push(args);
    return kr.next;
  }
}));
const PRIVATE_TOKEN = 'ab'.repeat(32);
const UNNAMED = 'cd'.repeat(32);
const ROWS: Asset[] = [
  {
    code: NIGHT,
    symbol: 'NIGHT',
    name: 'Night',
    decimals: 6,
    ledger: { shielded: null, unshielded: NIGHT },
    enabled: true,
    sortOrder: 50
  },
  {
    code: PRIVATE_TOKEN,
    symbol: 'PRV',
    name: 'Private token',
    decimals: 6,
    ledger: { shielded: PRIVATE_TOKEN, unshielded: null },
    enabled: true,
    sortOrder: 60
  }
];
const registry = new StaticAssetRegistry(ROWS);
vi.mock('../adapters/deposit.js', async (real) => {
  const r = await real<typeof DepositModule>();
  return {
    ...r,
    depositNow: () => dp.now,
    watchDeposit: (_vault: string, watcher: () => void) => {
      dp.watchers.add(watcher);
      return () => {
        dp.watchers.delete(watcher);
      };
    },
    companyKeyHeldHere: () => dp.keyHeld,
    putMoneyIn: (...args: Parameters<typeof r.putMoneyIn>) => {
      dp.put.push(args);
      const [, , , pick, entry, held] = args;
      const checked = r.amountToPutIn(entry, pick, held, registry);
      if (checked.of === 'refused') return checked;
      if (dp.running()) return { of: 'already-running' };
      dp.started += 1;
      const steps = Object.values(r.DEPOSIT_STEP);
      dp.set({
        of: 'running',
        kind: pick.kind,
        amount: checked.amount,
        steps,
        step: steps[0],
        n: 1,
        since: Date.now()
      });
      return { of: 'started', ended: new Promise(() => undefined) };
    },
    putAwayEndedDeposit: () => {
      dp.away += 1;
      dp.set(null);
    },
    checkMyLastDeposit: async (...args: unknown[]) => {
      dp.checks.push(args);
      return dp.checkAnswer;
    }
  };
});

const { Deposit } = await import('./deposit.js');
const { accountBalancesFrom } = await import('../adapters/account-balances.js');

const EN = ENGLISH;
const LANGUAGES = languagesFrom({ './locales/en.json': EN });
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

const VAULT = 'ab'.repeat(32);
const PRIVATE_ADDRESS = `mn_shield-addr_test1${'q'.repeat(60)}`;
const HASH_ON_CHAIN = 'ee'.repeat(32);
const MINUTES_AGO = (n: number): number => Date.now() - n * 60_000;
const shown = (): AddressesAndBalancesShown => ({
  addresses: { private: PRIVATE_ADDRESS },
  balances: [
    { token: PRIVATE_TOKEN, amount: '2500000', visibility: 'private' },
    { token: UNNAMED, amount: '5', visibility: 'private' },
    { token: NIGHT, amount: '12000000', visibility: 'public' }
  ],
  read: { private: MINUTES_AGO(2), public: MINUTES_AGO(1) }
});
const session = standIn<Session>({
  person: { id: 'u1', name: 'Priya' },
  companies: [],
  company: 'c-1',
  chooseCompany: vi.fn(),
  viewer: { signedIn: true, view: VIEWS.company, signs: true },
  chooseView: vi.fn(),
  preferences: DEFAULT_PREFERENCES,
  choose: vi.fn(),
  signOut: vi.fn(),
  mac: true,
  companiesChanged: vi.fn(async () => undefined)
});

const changed = vi.fn();
const lead = vi.fn();
const panel = (checked: LastDepositChecked | null = null) => (
  <KitProvider languages={LANGUAGES} pick="en">
    <SessionProvider session={session}>
      <Deposit company="c-1" vault={VAULT} leadTo={lead} onChanged={changed} checked={checked} />
    </SessionProvider>
  </KitProvider>
);
const draw = (checked: LastDepositChecked | null = null) => render(panel(checked));
const q = (c: ParentNode, sel: string) => c.querySelector<HTMLElement>(sel);
const all = (c: ParentNode, sel: string) => [...c.querySelectorAll<HTMLElement>(sel)];
const click = async (el: HTMLElement | null) => {
  await act(async () => {
    fireEvent.click(el!);
    await Promise.resolve();
    await Promise.resolve();
  });
};
const settle = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

/** The panel at the amount: the way from the wallet chosen, the tokens shown, and a row picked. */
async function atTheAmount(row: 'private' | 'public' = 'private') {
  const view = draw(null);
  await click(q(view.container, '[data-action=choose-method]'));
  await click(q(view.container, '[data-action=show-account-tokens]'));
  await settle();
  const code = row === 'private' ? PRIVATE_TOKEN : NIGHT;
  await click(q(view.container, `[data-token-row="${code}"][data-token-side=${row}] [data-token-choice]`));
  return view;
}
const type = async (c: HTMLElement, value: string) => {
  await act(async () => {
    fireEvent.change(q(c, '[data-field=deposit-amount]')!, { target: { value } });
  });
};
const putButton = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('[data-action=put-money-in]')!;

const privateAmountOf = (units: bigint) => privateAmount(units, 6, 'PRV');
const running = (n: number, kind: 'private' | 'public' = 'private'): DepositNow => {
  const steps = Object.values(DEPOSIT_STEP);
  return {
    of: 'running',
    kind,
    amount: kind === 'private' ? privateAmountOf(1_250_000n) : publicAmount(4_000_000n, 6, 'NIGHT'),
    steps,
    step: steps[n - 1]!,
    n,
    since: Date.now()
  };
};
const failed = (over: Partial<Extract<DepositNow, { of: 'failed' }>>): DepositNow => ({
  of: 'failed',
  kind: 'private',
  amount: privateAmountOf(1_250_000n),
  mayHaveBeenSent: false,
  refusal: ACT_REFUSAL.didNotFinish,
  reasons: [],
  ...over
});

beforeEach(() => {
  dp.now = null;
  dp.watchers.clear();
  dp.put = [];
  dp.started = 0;
  dp.away = 0;
  dp.checks = [];
  dp.checkAnswer = null;
  dp.keyHeld = true;
  kr.asked = [];
  kr.next = Promise.resolve(accountBalancesFrom(shown(), Date.now(), registry));
  changed.mockClear();
  lead.mockClear();
});
afterEach(cleanup);

describe('the ways to put money in', () => {
  /* RED WHEN: the panel does not open on a list of ways to put money in, From your wallet is not an entry of it, there is no way back to the list from that way, or choosing it asks the wallet. */
  it("opens on a list of ways, whose entry from the wallet shows the account's tokens, and goes back to the list", async () => {
    const view = draw();
    const entries = all(view.container, '[data-deposit-methods] [data-method]');
    expect(entries.map((e) => e.dataset.method)).toEqual(['from-your-wallet']);
    expect(entries[0]!.textContent).toContain('From your wallet');
    expect(q(view.container, '[data-account-tokens]')).toBeNull();
    await click(q(view.container, '[data-action=choose-method]'));
    expect(q(view.container, '[data-account-tokens=not-asked]')).not.toBeNull();
    expect(kr.asked).toHaveLength(0);
    await click(q(view.container, '[data-action=deposit-methods]'));
    expect(q(view.container, '[data-deposit-methods]')).not.toBeNull();
    expect(q(view.container, '[data-account-tokens]')).toBeNull();
  });

  /* RED WHEN: the description of a way is cut short by an ellipsis, or the button that chooses it reads as anything but a sentence of its own, or no longer names the way it chooses to a screen reader. */
  it('shows the whole description of a way, and a button that reads as a sentence and is named for its way', () => {
    const view = draw();
    const entry = q(view.container, '[data-method=from-your-wallet]')!;
    const description = q(entry, '[data-slot=item-description]')!;
    expect(description.textContent).toBe(EN['deposit.method.fromYourWallet.line']);
    expect(description.className).not.toMatch(/(^|\s)line-clamp-[1-9]/u);
    expect(description.className).not.toMatch(/(^|\s)truncate(\s|$)/u);
    const choose = q(entry, '[data-action=choose-method]')!;
    expect(choose.textContent).toBe('Choose this way');
    expect(choose.textContent).not.toContain('From your wallet');
    const named = document.getElementById(choose.getAttribute('aria-describedby')!)!;
    expect(named.textContent).toBe('From your wallet');
  });

  /* RED WHEN: choosing a token asks the wallet, starts a deposit or puts money in before the button "Put money in" is pressed; or the wallet is asked for the account's tokens without its own button. */
  it('asks and sends nothing until Put money in is pressed', async () => {
    const view = draw();
    await click(q(view.container, '[data-action=choose-method]'));
    expect(kr.asked).toHaveLength(0);
    await click(q(view.container, '[data-action=show-account-tokens]'));
    await settle();
    expect(kr.asked).toHaveLength(1);
    await click(q(view.container, `[data-token-row="${PRIVATE_TOKEN}"] [data-token-choice]`));
    await type(view.container, '1');
    expect(dp.put).toHaveLength(0);
    expect(dp.started).toBe(0);
    expect(kr.asked).toHaveLength(1);
    await click(putButton(view.container));
    expect(dp.started).toBe(1);
  });

  /* RED WHEN: the tokens shown again after a refresh keep the earlier pick, so Max or the held amount belongs to a balance the wallet no longer shows. */
  it("drops the token picked when the account's tokens are read again", async () => {
    const view = await atTheAmount();
    expect(q(view.container, '[data-deposit-amount]')).not.toBeNull();
    await click(q(view.container, '[data-action=refresh-account-tokens]'));
    await settle();
    expect(q(view.container, '[data-deposit-amount]')).toBeNull();
  });
});

describe('the amount', () => {
  /* RED WHEN: in the right-hand panel, the Put money in press or a refusal of the amount is in the panel's scrolling body instead of its footer (which stays in view), the refusal is below the press, or outside a panel they are not still drawn together, the refusal first. */
  it("puts the press and a refusal in the panel's footer, the refusal above the press, and keeps them together outside a panel", async () => {
    const alone = await atTheAmount();
    expect(q(alone.container, '[data-deposit-footer] [data-action=put-money-in]')).not.toBeNull();
    cleanup();
    function Opener() {
      const { open } = usePanel();
      return (
        <button
          type="button"
          data-open-panel
          onClick={() =>
            open({
              title: 'Deposit',
              body: <Deposit company="c-1" vault={VAULT} leadTo={lead} onChanged={changed} checked={null} />
            })
          }
        />
      );
    }
    render(
      <KitProvider languages={LANGUAGES} pick="en">
        <SessionProvider session={session}>
          <PanelProvider>
            <Opener />
            <RightPanel />
          </PanelProvider>
        </SessionProvider>
      </KitProvider>
    );
    await click(q(document.body, '[data-open-panel]'));
    await settle();
    await click(q(document.body, '[data-action=choose-method]'));
    await click(q(document.body, '[data-action=show-account-tokens]'));
    await settle();
    await click(q(document.body, `[data-token-row="${PRIVATE_TOKEN}"][data-token-side=private] [data-token-choice]`));
    const footer = q(document.body, '[data-panel] [data-slot=sheet-footer]')!;
    const body = q(document.body, '[data-panel] .overflow-auto')!;
    expect(q(footer, '[data-action=put-money-in]')).toBe(putButton(document.body));
    expect(body.contains(putButton(document.body))).toBe(false);
    expect(q(document.body, '[data-amount-refused]')).toBeNull();
    await type(document.body, '3');
    await click(putButton(document.body));
    const refusal = q(footer, '[data-amount-refused]')!;
    expect(refusal).not.toBeNull();
    expect(body.contains(refusal)).toBe(false);
    expect(refusal.compareDocumentPosition(putButton(document.body)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(q(body, '[data-deposit-amount]')).not.toBeNull();
  });

  /* RED WHEN: an amount above what is held, nothing, nothing typed, or something that is not an amount reaches the wallet, or is refused without its next step on the panel. */
  it('refuses an amount above what is held, nothing, and no amount, on the panel, with the next step, before the wallet is asked', async () => {
    const view = await atTheAmount();
    for (const [typed, why, says] of [
      ['3', 'above-held', EN['deposit.refused.aboveHeld']],
      ['0', 'zero', EN['deposit.refused.zero']],
      ['', 'empty', EN['deposit.refused.nothingTyped']],
      ['twelve', 'not-a-number', EN['deposit.refused.notANumber']]
    ] as const) {
      await type(view.container, typed);
      await click(putButton(view.container));
      const refusal = q(view.container, '[data-amount-refused]')!;
      expect(refusal.dataset.amountRefused, typed).toBe(why);
      expect(refusal.textContent, typed).toContain(says);
      expect(refusal.textContent, typed).toContain(EN['deposit.refused.notAsked']);
      expect(dp.started, typed).toBe(0);
      expect(putButton(view.container).disabled, typed).toBe(false);
    }
    expect(q(view.container, '[data-deposit="running"]')).toBeNull();
  });

  /* RED WHEN: the refusal stays on the panel after the amount is changed, or an amount equal to what is held is refused. */
  it('clears a refusal when the amount changes, and takes exactly what is held', async () => {
    const view = await atTheAmount();
    await type(view.container, '3');
    await click(putButton(view.container));
    expect(q(view.container, '[data-amount-refused]')).not.toBeNull();
    await type(view.container, '2.5');
    expect(q(view.container, '[data-amount-refused]')).toBeNull();
    await click(putButton(view.container));
    expect(dp.started).toBe(1);
  });

  /* RED WHEN: Max puts in anything but the amount the wallet said is held, or does not show what it will put in. */
  it('puts in exactly what is held when Max is pressed, and says how much that is', async () => {
    const view = await atTheAmount();
    await click(q(view.container, '[data-action=deposit-max]'));
    expect(q(view.container, '[data-max-all]')!.textContent).toContain('2.5');
    expect(q(view.container, '[data-max-all]')!.textContent).toContain('PRV');
    await click(putButton(view.container));
    expect(dp.put).toHaveLength(1);
    expect(dp.put[0]!.slice(3, 6)).toEqual([{ code: PRIVATE_TOKEN, kind: 'private' }, expect.any(Symbol), 2_500_000n]);
    expect(dp.started).toBe(1);
  });

  /* RED WHEN: a typed amount is not handed to the adapter as typed, with the pick's side and the held amount, or a public row is put in as a private one. */
  it('hands the adapter what was typed, with the row picked and what the wallet said it holds', async () => {
    const view = await atTheAmount('public');
    await type(view.container, '1.25');
    await click(putButton(view.container));
    expect(dp.put[0]!.slice(1, 6)).toEqual([
      expect.objectContaining({ company: 'c-1' }),
      VAULT,
      { code: NIGHT, kind: 'public' },
      '1.25',
      12_000_000n
    ]);
  });
});

describe('what the panel says before the press', () => {
  /* RED WHEN: the privacy line of a private deposit says more or less than the sentence the product states, or a public deposit does not say the design's line. */
  it('says exactly the private line for a private deposit, and the public line for a public one', async () => {
    const priv = await atTheAmount('private');
    expect(q(priv.container, '[data-privacy=private]')!.textContent).toBe(
      'The amount and the currency are not shown on the network. That money went into this vault, and when, is public.'
    );
    expect(q(priv.container, '[data-privacy=public]')).toBeNull();
    expect(q(priv.container, '[data-paid-from-public]')).toBeNull();
    cleanup();
    const pub = await atTheAmount('public');
    expect(q(pub.container, '[data-privacy=public]')!.textContent).toBe(
      "Anyone can look up the token, the amount, your wallet's public address and the vault it goes into. Money put in publicly is paid out publicly, and this page cannot make it private later."
    );
    expect(q(pub.container, '[data-privacy=private]')).toBeNull();
    /* RED WHEN: a public pick does not say that it is paid from the account's public address, which the page does not show, or a private pick says it. */
    expect(q(pub.container, '[data-paid-from-public]')!.textContent).toBe(
      "A public token is paid from this account's public address, which this page does not show."
    );
  });

  /* RED WHEN: the one window a deposit opens is not named before the press, or a second window is named for it in a tab that holds no company key. */
  it('names the one wallet window before it opens, whether or not this tab holds the company key', async () => {
    const PRIVATE_WINDOW =
      "Your wallet opens to make this deposit from this account: it lists the vault's records it signs for it, and what it asks before it pays. In your wallet, press Approve.";
    const PUBLIC_WINDOW =
      'Your wallet opens to make this deposit from this account, and says what it asks before it pays. In your wallet, press Approve.';
    for (const keyHeld of [false, true])
      for (const [side, words] of [
        ['private', PRIVATE_WINDOW],
        ['public', PUBLIC_WINDOW]
      ] as const) {
        dp.keyHeld = keyHeld;
        const view = await atTheAmount(side);
        const named = all(view.container, '[data-deposit-amount] [data-wallet-window-named]');
        expect(
          named.map((n) => n.textContent),
          `${side} ${keyHeld}`
        ).toEqual([words]);
        cleanup();
      }
    expect(dp.put).toHaveLength(0);
  });

  /* RED WHEN: a press is not shown as taken at once (the button busy and disabled), or a second press sends a second deposit. */
  it('shows the press as taken at once, and a second press sends nothing', async () => {
    const view = await atTheAmount();
    await type(view.container, '1');
    await act(async () => {
      putButton(view.container).click();
      putButton(view.container).click();
      await Promise.resolve();
    });
    expect(dp.put).toHaveLength(1);
    expect(putButton(view.container).disabled).toBe(true);
    expect(q(view.container, `[data-slot=spinner][aria-label="${EN['deposit.putting']}"]`)).not.toBeNull();
    fireEvent.click(putButton(view.container));
    await settle();
    expect(dp.put).toHaveLength(1);
    expect(dp.started).toBe(1);
  });
});

describe('the steps', () => {
  /* RED WHEN: "step n of m" does not follow the stage the deposit is on, counts a different number of steps than the kind has, or the step is not named. */
  it('says which step of how many runs, following the deposit through its stages', async () => {
    dp.now = running(1);
    const view = draw();
    const at = () => [
      q(view.container, '[data-step-of]')!.textContent,
      q(view.container, '[data-step-name]')!.textContent
    ];
    const marks = () => all(view.container, '[data-slot=progress-mark]').map((m) => m.dataset.filled);
    for (const kind of ['private', 'public'] as const) {
      await act(async () => {
        dp.set(running(1, kind));
      });
      expect(at(), kind).toEqual(['Step 1 of 2', 'Approving in your wallet']);
      expect(marks(), kind).toEqual(['false', 'false']);
      await act(async () => {
        dp.set(running(2, kind));
      });
      expect(at(), kind).toEqual(['Step 2 of 2', 'Your wallet is making the deposit']);
      expect(marks(), kind).toEqual(['true', 'false']);
    }
  });

  /* RED WHEN: a step says how long it usually takes, which was never measured for the wallet, or the running time is missing. */
  it('shows the running time of every step, and no usual time', async () => {
    dp.now = running(1);
    const view = draw();
    for (const n of [1, 2]) {
      await act(async () => {
        dp.set(running(n));
      });
      expect(q(view.container, '[data-elapsed]')!.textContent).toBe('Running for 0:00.');
      expect(q(view.container, '[data-usual]')).toBeNull();
      expect(view.container.textContent).not.toContain(EN['stageProgress.noUsual']);
    }
  });

  /* RED WHEN: the panel does not say what to press while the wallet is open, or what the wallet does once it was approved. */
  it('says what to press while the wallet is open, then what the wallet is doing', async () => {
    for (const [kind, makes] of [
      ['private', 'deposit.walletMakes'],
      ['public', 'deposit.walletMakesPublic']
    ] as const) {
      dp.now = running(1, kind);
      const view = draw();
      expect(q(view.container, '[data-wallet-open]')!.textContent).toBe(
        'Your wallet is open. Press Approve there to pay.'
      );
      await act(async () => {
        dp.set(running(2, kind));
      });
      expect(q(view.container, '[data-wallet-open]')).toBeNull();
      expect(q(view.container, '[data-wallet-makes]')!.textContent).toBe(EN[makes]);
      cleanup();
    }
  });

  /* RED WHEN: closing the panel and opening it again does not show the deposit that is running, or loses where it is up to, or shows the form while one runs. */
  it('shows the same deposit after the panel is closed and opened again', async () => {
    dp.now = running(1);
    const first = draw();
    expect(q(first.container, '[data-step-of]')!.textContent).toBe('Step 1 of 2');
    first.unmount();
    expect(dp.watchers.size).toBe(0);
    await act(async () => {
      dp.set(running(2));
    });
    const second = draw();
    expect(q(second.container, '[data-step-of]')!.textContent).toBe('Step 2 of 2');
    expect(q(second.container, '[data-deposit-methods]')).toBeNull();
    expect(putButton(second.container).disabled).toBe(true);
    expect(dp.started).toBe(0);
  });
});

describe('how it ended', () => {
  /* RED WHEN: a finished deposit shows anything but the transaction the chain shows, or invents a hash when the chain has not named one. */
  it('shows the transaction the chain shows, and says so when the chain has not named one', async () => {
    dp.now = {
      of: 'done',
      kind: 'private',
      amount: privateAmountOf(1_250_000n),
      chainTransaction: HASH_ON_CHAIN,
      notYetSpendable: false
    };
    const view = draw();
    expect(q(view.container, '[data-chain-transaction]')!.textContent).toBe(HASH_ON_CHAIN);
    await act(async () => {
      dp.set({
        of: 'done',
        kind: 'private',
        amount: privateAmountOf(1_250_000n),
        chainTransaction: null,
        notYetSpendable: true
      });
    });
    expect(q(view.container, '[data-chain-transaction]')).toBeNull();
    expect(q(view.container, '[data-chain-transaction-none]')!.textContent).toBe(
      'The deposit is in the vault. This page has not yet matched it to its transaction.'
    );
    expect(q(view.container, '[data-not-spendable]')!.textContent).toBe(
      'It cannot be used for a payment yet. Check the vault again in a minute.'
    );
    expect(view.container.textContent).not.toMatch(/[0-9a-f]{64}/u);
  });

  /* RED WHEN: the vault's balances are not read again when a deposit finishes, or are read again at every redraw. */
  /* RED WHEN: the panel, as well as the vault page's line about the deposit, tells the page that the deposit finished, so the company's records and the vault's balances are both read again for one deposit. */
  it("leaves telling the page that the deposit finished to the vault page's own line, so one deposit is read for once", async () => {
    dp.now = running(2);
    draw();
    const done: DepositNow = {
      of: 'done',
      kind: 'private',
      amount: privateAmountOf(1n),
      chainTransaction: HASH_ON_CHAIN,
      notYetSpendable: false
    };
    await act(async () => {
      dp.set(done);
    });
    expect(changed).not.toHaveBeenCalled();
  });

  /* RED WHEN: putting more money in after a deposit ends does not put the ended deposit away, or offers the earlier tokens without the account's own refresh press. */
  /* RED WHEN: after a deposit has ended, Put more money in or Try again brings back the way, the token or the amount held that were picked for the deposit before, so an amount is checked, or Max takes, what the account held then. */
  it.each([
    [
      'done',
      {
        of: 'done',
        kind: 'private',
        amount: privateAmountOf(1_000_000n),
        chainTransaction: HASH_ON_CHAIN,
        notYetSpendable: false
      },
      'put-more-in'
    ],
    ['failed', failed({ mayHaveBeenSent: false, reasons: ['declined'], refusal: ACT_REFUSAL.declined }), 'try-again']
  ] as const)(
    'forgets the way and the token picked once a deposit has %s, and asks the wallet again before an amount can be checked',
    async (_ended, ended, again) => {
      const view = await atTheAmount();
      await type(view.container, '1');
      await click(putButton(view.container));
      expect(dp.started).toBe(1);
      expect(kr.asked).toHaveLength(1);
      await act(async () => {
        dp.set(ended);
      });
      await click(q(view.container, `[data-action=${again}]`));
      expect(q(view.container, '[data-deposit-amount]')).toBeNull();
      expect(q(view.container, '[data-deposit-methods]')).not.toBeNull();
      await click(q(view.container, '[data-action=choose-method]'));
      expect(q(view.container, '[data-account-tokens=not-asked]')).not.toBeNull();
      expect(q(view.container, '[data-deposit-amount]')).toBeNull();
      expect(q(view.container, '[data-action=deposit-max]')).toBeNull();
      expect(kr.asked).toHaveLength(1);
    }
  );

  it("offers the account's tokens again only through their own press after a deposit", async () => {
    dp.now = {
      of: 'done',
      kind: 'private',
      amount: privateAmountOf(1_250_000n),
      chainTransaction: HASH_ON_CHAIN,
      notYetSpendable: false
    };
    const view = draw();
    await click(q(view.container, '[data-action=put-more-in]'));
    expect(dp.away).toBe(1);
    await click(q(view.container, '[data-action=choose-method]'));
    expect(q(view.container, '[data-account-tokens=not-asked]')).not.toBeNull();
    expect(kr.asked).toHaveLength(0);
  });

  /* RED WHEN: the failure of a deposit that may have reached the network does not say, word for word, to press Check my last deposit first, with each reason joined by "; "; or those words appear when nothing was sent. */
  it('says the failure words exactly when something may have been sent, and only then', async () => {
    dp.now = failed({
      mayHaveBeenSent: true,
      reasons: ['the wallet closed', 'the service did not answer'],
      refusal: ACT_REFUSAL.didNotFinish
    });
    const view = draw();
    expect(q(view.container, '[data-failed-words]')!.textContent).toBe(
      'Putting money in did not finish. Before you try again, press Check my last deposit to see whether anything reached the vault. Details for support: the wallet closed; the service did not answer.'
    );
    expect(q(view.container, '[data-nothing-sent]')).toBeNull();
    await act(async () => {
      dp.set(failed({ mayHaveBeenSent: false, reasons: ['no'], refusal: ACT_REFUSAL.declined }));
    });
    expect(q(view.container, '[data-failed-words]')).toBeNull();
    expect(view.container.textContent).not.toContain('Before you try again, press Check my last deposit');
    expect(q(view.container, '[data-refusal=declined]')!.textContent).toContain(EN['act.refused.declined']);
    expect(q(view.container, '[data-nothing-sent]')!.textContent).toBe(
      'Nothing was sent to the network, so no money moved.'
    );
    expect(q(view.container, '[data-action=check-last-deposit]')).toBeNull();
  });

  const publicly = { kind: 'public', amount: publicAmount(4_000_000n, 6, 'NIGHT') } as const;

  /* RED WHEN: a stop after a fee payer was asked says nothing was sent, leaves out that the deposit may still arrive, or shows a key or a code of the wallet's. */
  it('words each stop of a deposit that may still arrive, for either kind, and prints no key or code', () => {
    const sentences = [
      ['declined', 'You said no to the network fee in your wallet, so your wallet did not send the deposit.'],
      [
        'too-little-dust',
        'Your wallet does not hold enough DUST to pay the network fee, so it did not send the deposit. If your NIGHT already makes DUST, wait a moment and try again; if not, open your wallet and press "Turn NIGHT into DUST".'
      ],
      [
        'just-used',
        "Your wallet's DUST was just used for another fee, so the network did not take the deposit from it."
      ],
      ['not-paid', 'The network fee could not be paid, so your wallet did not send the deposit.']
    ] as const;
    for (const over of [{}, publicly])
      for (const [stopped, words] of sentences) {
        dp.now = failed({ mayHaveBeenSent: true, stopped, until: Date.now() + 3_600_000, ...over });
        const view = draw();
        const said = q(view.container, `[data-stopped=${stopped}]`)!.textContent!;
        expect(said, stopped).toContain(words);
        expect(said, stopped).toMatch(
          /may still arrive until .*20\d\d.*, so do not put the same money in again before/u
        );
        expect(view.container.textContent, stopped).not.toMatch(/nothing was sent|no money moved/iu);
        expect(view.container.textContent, stopped).not.toMatch(/act\.|too-little-dust|just-used|not-paid|held\./u);
        cleanup();
      }
  });

  /* RED WHEN: a deposit that was never sent does not say so with its own reason, or a person whose coins are each too small is not told how to make one coin. */
  it('says a deposit the wallet could not make was not sent, and why', () => {
    for (const [stopped, says] of [
      ['not-made', /^This deposit could not be made\./u],
      ['not-enough', /holds too little of this token for the deposit\./u],
      ['no-one-coin', /send that much of this token to the same account's own public address first/u]
    ] as const) {
      dp.now = failed({ mayHaveBeenSent: false, stopped });
      const view = draw();
      const said = q(view.container, `[data-stopped=${stopped}] [data-failed-words]`)!.textContent!;
      expect(said, stopped).toMatch(says);
      expect(said, stopped).toContain('Nothing was sent to the network, so no money moved.');
      expect(q(view.container, '[data-action=try-again]'), stopped).not.toBeNull();
      expect(q(view.container, '[data-action=check-last-deposit]'), stopped).toBeNull();
      cleanup();
    }
  });

  /* RED WHEN: a deposit that may still arrive offers Try again before it no longer can, leaves out that time, or a public one offers Check my last deposit, which finds only private ones. */
  it.each([
    ['private', {}, true],
    ['public', publicly, false]
  ] as const)(
    'leads a %s deposit that may have been sent with the time, and holds Try again until then',
    async (_kind, over, checks) => {
      const sent = (more: Partial<Extract<DepositNow, { of: 'failed' }>>) =>
        failed({ mayHaveBeenSent: true, ...over, ...more });
      dp.now = sent({ until: Date.now() + 250 });
      const view = draw();
      expect(q(view.container, '[data-failed-words]')!.textContent).toMatch(
        /may still arrive until .*20\d\d.*, so do not put the same money in again before then\. If it has not arrived by then, it never will\./u
      );
      expect(q(view.container, '[data-action=check-last-deposit]') !== null).toBe(checks);
      expect(q(view.container, '[data-action=try-again]')).toBeNull();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 400));
      });
      expect(q(view.container, '[data-action=try-again]')).not.toBeNull();
      await act(async () => {
        dp.set(sent({ until: Date.now() + 3_600_000 }));
      });
      expect(q(view.container, '[data-action=try-again]')).toBeNull();
    }
  );

  it('tells a public deposit cut off with no time not to be put in again, and that the wallet looks for it first', () => {
    dp.now = failed({ mayHaveBeenSent: true, reasons: ['the wallet went away'], ...publicly });
    const view = draw();
    const words = q(view.container, '[data-failed-words]')!.textContent!;
    expect(words).toMatch(
      /^This public deposit may have been sent, and may still arrive, so do not put the same money/u
    );
    expect(words).toContain('your wallet looks for it on the network first and tells you if it may still arrive');
    expect(words).toContain('"Check my last deposit" finds only private deposits');
  });

  /* RED WHEN: a deposit the chain refused says nothing was sent, offers the setup steps or Check my last deposit, or invites another into a vault not known to take one. */
  it('says a deposit the chain refused put nothing in, and invites another only where the vault takes one', () => {
    const base = EN['deposit.failed.chainRefused'];
    for (const [chainRefused, words, again] of [
      ['refused-takes-deposits', `${base} ${EN['deposit.failed.chainRefusedAgain']}`, true],
      ['refused-retired', `${base} ${EN['vault.retire.again']}`, false],
      ['refused-not-known', base, true]
    ] as const) {
      dp.now = failed({ mayHaveBeenSent: false, chainRefused, ...(again ? {} : publicly) });
      const view = draw();
      expect(q(view.container, '[data-refusal=chain] [data-failed-words]')!.textContent).toBe(words);
      for (const absent of ['[data-nothing-sent]', '[data-lead-to]', '[data-action=check-last-deposit]'])
        expect(q(view.container, absent), absent).toBeNull();
      expect(q(view.container, '[data-action=try-again]') !== null).toBe(again);
      cleanup();
    }
  });

  /* RED WHEN: in a tab that holds no company key, Check my last deposit opens the person's wallet on the first press without saying so first, or does not check on the press that follows the naming. */
  it('names the wallet window before Check my last deposit opens it, in a tab that holds no company key, and checks on the next press', async () => {
    dp.keyHeld = false;
    dp.now = failed({ mayHaveBeenSent: true, reasons: ['x'] });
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
    } satisfies LastDepositChecked;
    const view = draw();
    await click(q(view.container, '[data-action=check-last-deposit]'));
    expect(dp.checks).toHaveLength(0);
    expect(q(view.container, '[data-wallet-window-named]')!.textContent).toBe(
      "Your wallet opens first, to open your company's records on this device. Nothing is paid. In your wallet, press Sign my records key."
    );
    await click(q(view.container, '[data-action=check-last-deposit]'));
    expect(dp.checks).toEqual([['u1', expect.objectContaining({ company: 'c-1' }), VAULT]]);
    expect(q(view.container, '[data-check-says]')).not.toBeNull();
    await click(q(view.container, '[data-action=back-to-deposit]'));
    expect(q(view.container, '[data-wallet-window-named]')).toBeNull();
    cleanup();
    dp.now = null;
    const named = render(
      <KitProvider languages={LANGUAGES} pick="en">
        <SessionProvider session={session}>
          <Deposit company="c-1" vault={VAULT} leadTo={lead} onChanged={changed} naming />
        </SessionProvider>
      </KitProvider>
    );
    expect(dp.checks).toHaveLength(1);
    expect(q(named.container, '[data-wallet-window-named]')).not.toBeNull();
    await click(q(named.container, '[data-action=check-last-deposit]'));
    expect(dp.checks).toHaveLength(2);
  });

  it('leads to the setup steps only for a refusal they can mend', async () => {
    dp.now = failed({ refusal: ACT_REFUSAL.vaultNotTheCompanys, reasons: ['not adopted'] });
    const view = draw();
    await click(q(view.container, '[data-lead-to=vault]'));
    expect(lead).toHaveBeenCalledWith('vault');
    await act(async () => {
      dp.set(failed({ refusal: ACT_REFUSAL.declined }));
    });
    expect(q(view.container, '[data-lead-to]')).toBeNull();
  });

  /* RED WHEN: the failure of a deposit that may have been sent has no Check my last deposit, a second press runs a second check, or the answer is not shown on the panel. */
  it('checks the last deposit from a failed one, once for two presses, and shows the answer', async () => {
    dp.now = failed({ mayHaveBeenSent: true, reasons: ['x'] });
    dp.checkAnswer = {
      of: 'checked',
      deposit: 'journalled-not-seen',
      until: Date.UTC(2026, 9, 23, 12, 0),
      unnamed: 0,
      toName: 0,
      forSupport: 'for support',
      deposited: null,
      unshown: null,
      earlier: []
    } satisfies LastDepositChecked;
    const view = draw();
    await act(async () => {
      const b = q(view.container, '[data-action=check-last-deposit]')!;
      b.click();
      b.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dp.checks).toEqual([['u1', expect.objectContaining({ company: 'c-1' }), VAULT]]);
    expect(q(view.container, '[data-check-says]')!.textContent).toContain('has not reached the vault yet');
    expect(q(view.container, '[data-check-says]')!.textContent).toContain('Do not put the same money in again.');
  });
});

describe('Check my last deposit, as the panel says it', () => {
  const checked = (over: Partial<Extract<LastDepositChecked, { of: 'checked' }>>): LastDepositChecked => ({
    of: 'checked',
    deposit: 'none',
    until: null,
    unnamed: 0,
    toName: 0,
    forSupport: '',
    deposited: null,
    unshown: null,
    earlier: [],
    ...over
  });

  /* RED WHEN: the panel does not say what the check reads (the private deposits filed for the vault) and where a deposit made from this device is told. */
  it('says that the wallet tells of the deposits it made from this device', () => {
    const view = draw(checked({}));
    expect(q(view.container, '[data-private-only]')!.textContent).toBe(
      'This checks the private deposits filed for this vault. Your wallet tells you of any deposit it made from this device, private or public, when you next put money in.'
    );
  });

  /* RED WHEN: any answer of the check is said as another, or an answer with money not yet usable, or deposits not yet matched, leaves that out. */
  it.each([
    ['none', 'No private deposit filed for this vault is waiting to be seen.'],
    ['already-recorded', "The deposit checked is already in the vault's record."],
    [
      'landed-owed-its-record',
      "The deposit is in the vault, and not yet in its record. The vault's deposit journal names it, so it is not lost; a check here files nothing. Do not put the same money in again."
    ],
    [
      'journalled-never-landed',
      'The newest deposit filed for this vault never reached the vault, and now it never will. No money moved.'
    ],
    [
      'journalled-not-recorded',
      'The newest deposit filed for this vault is in the vault, and not yet in its record. Check again in a minute. Do not put the same money in again.'
    ],
    ['landed-and-since-spent', 'The deposit reached the vault, and the vault has since paid it out or combined it.']
  ] as const)('says %s', (state, words) => {
    const view = draw(checked({ deposit: state }));
    expect(q(view.container, '[data-check-says]')!.textContent).toBe(words);
  });

  /* RED WHEN: a deposit on its way does not say when to stop waiting, or an answer hides how many deposits are unmatched, or what support needs. */
  it('says what is left to say: when to stop waiting, unmatched deposits, and the details for support', () => {
    const view = draw(checked({ deposit: 'already-recorded', unnamed: 2, forSupport: 'Everything the check read.' }));
    expect(q(view.container, '[data-unnamed]')!.textContent).toBe(
      '2 deposits in the vault are not yet matched to their transactions.'
    );
    expect(q(view.container, '[data-details]')!.textContent).toBe('Details for support: Everything the check read.');
    /* RED WHEN: an amount this check, which files nothing, could name and left for a signer's wallet is not said. */
    expect(q(view.container, '[data-to-name]')).toBeNull();
    cleanup();
    const owed = draw(checked({ deposit: 'none', toName: 1 }));
    expect(q(owed.container, '[data-to-name]')!.textContent).toBe(
      "1 deposit in the vault can be used for payments once a signer's wallet next files this vault's records."
    );
  });

  it('a deposit filed for the vault and not yet seen says until when it can still arrive, and so does every earlier one', () => {
    const view = draw(
      checked({
        deposit: 'journalled-not-seen',
        until: Date.UTC(2026, 10, 4, 18, 0),
        earlier: [
          {
            deposit: 'journalled-not-seen',
            until: Date.UTC(2026, 10, 4, 17, 0),
            deposited: privateAmountOf(1_500_000n),
            unshown: null
          },
          { deposit: 'landed-owed-its-record', until: Date.UTC(2026, 10, 4, 17, 30), deposited: null, unshown: null }
        ]
      })
    );
    /* RED WHEN: the newest deposit filed for the vault and not yet seen is said as one that may still arrive, with no time after which it never will. */
    expect(q(view.container, '[data-check-says]')!.textContent).toMatch(
      /^The newest deposit filed for this vault has not reached the vault yet\. If it was sent, it can still arrive until .*2026.*\. If it has not arrived by then, it never will and no money moved\. Do not put the same money in again\.$/u
    );
    const earlier = [...view.container.querySelectorAll('[data-earlier-deposit]')];
    /* RED WHEN: an earlier deposit filed for the vault that can still land, or one in the vault and not yet in its record, is not said. */
    expect(earlier.map((e) => e.getAttribute('data-earlier-deposit'))).toEqual([
      'journalled-not-seen',
      'landed-owed-its-record'
    ]);
    expect(earlier[0]!.textContent).toMatch(
      /^An earlier deposit filed for this vault has not reached the vault yet\. If it was sent, it can still arrive until .*2026.*\. If it has not arrived by then, it never will and no money moved\.1\.5\s*PRV/u
    );
    expect(earlier[1]!.textContent).toBe(
      'An earlier deposit filed for this vault is in the vault, and not yet in its record. It is not lost. Do not put the same money in again.'
    );
  });

  /* RED WHEN: a deposit the check judged is said without what it was, or a token the page does not list is shown with no reason. */
  it('says what the deposit it checked was, or why its amount is not shown', () => {
    const view = draw(checked({ deposit: 'already-recorded', deposited: privateAmountOf(1_500_000n) }));
    expect(q(view.container, '[data-checked-amount]')!.textContent).toMatch(/^1\.5\s*PRV/u);
    expect(q(view.container, '[data-checked-amount] [data-slot=amount][data-visibility=private]')).not.toBeNull();
    cleanup();
    const unlisted = draw(checked({ deposit: 'already-recorded', unshown: 'token-not-listed' }));
    expect(q(unlisted.container, '[data-checked-amount]')).toBeNull();
    expect(q(unlisted.container, '[data-checked-unshown]')!.textContent).toBe(
      '1 amount is in a token this app does not know, so it is not shown.'
    );
  });

  /* RED WHEN: a check the wallet or device refused is shown as a finding, without the refusal's words, or without a way back to the deposit. */
  it("shows a refused check with the refusal's words, and goes back to the deposit", async () => {
    const view = draw({ of: 'refused', why: ACT_REFUSAL.notSignedIn, reasons: ['no session'] });
    expect(q(view.container, '[data-refusal=not-signed-in]')!.textContent).toContain(EN['act.refused.notSignedIn']);
    expect(q(view.container, '[data-details]')!.textContent).toBe('Details for support: no session.');
    await click(q(view.container, '[data-action=back-to-deposit]'));
    expect(q(view.container, '[data-deposit-methods]')).not.toBeNull();
  });
});
