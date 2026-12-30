// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import type * as keyringModule from 'vaults-web-shared/keyring.js';
import type * as serviceTransportModule from 'vaults-web-shared/service-transport.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as companyRecordsModule from './adapters/company-records.js';
import type { RunRow } from './adapters/company-rows.js';
import type * as creationStandingModule from './adapters/creation-standing.js';
import type * as filingJudgeModule from './adapters/filing-judge.js';
import type { PageView } from './adapters/filing-judge.js';
import { unreadRunRow } from './adapters/records-as-rows.js';
import type * as sessionModule from './adapters/session.js';
import { ENGLISH } from './english.test-support.js';
import { untilPageShown } from './page-shown.test-support.js';
import { Root } from './root.js';
import { addressOf } from './router.js';

/* What the pages say of a payroll run this device could not read: that there is one, before a person raises or pays another. The
 * application is drawn from its root; the records, the wallet and the service are stood in for. */
vi.hoisted(() => {
  vi.stubEnv('VITE_WALLET_ORIGIN', 'http://wallet.localhost:5180');
});
const kr = vi.hoisted(() => ({
  runs: [] as RunRow[]
}));
const LABEL = vi.hoisted(() => `co_${'c1'.repeat(32)}`);
vi.mock('./adapters/session.js', async (real) => ({
  ...(await real<typeof sessionModule>()),
  whoIsSignedIn: async () => ({
    of: 'signed-in',
    person: { id: 'u1', name: 'Priya' },
    companies: [{ id: 'c-1', createdAt: '2026-09-01T00:00:00.000Z', signers: 2 }]
  }),
  companyNamesFor: async () => Object.assign(new Map([['c-1', 'Northwind']]), { whyNot: new Map() }),
  approvalsNeededFor: async () => new Map()
}));
vi.mock('./adapters/filing-judge.js', async (real) => ({ ...(await real<typeof filingJudgeModule>()) }));
vi.mock('./adapters/approvers-on-page.js', () => ({ seatThresholdRefusedOnThePage: async () => null }));
vi.mock('vaults-web-shared/keyring.js', async (real) => ({
  ...(await real<typeof keyringModule>()),
  currentUser: () => ({ id: 'u1' }),
  companiesWithASeatHere: () => null,
  forgetLocally: () => undefined,
  resumeSession: async () => null
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) =>
  (await import('./adapters/service-in-memory.test-support.js')).withTheView({
    ...(await real<typeof serviceTransportModule>()),
    api: async () => ({ companyLabel: LABEL, contractAddress: 'c0'.repeat(32) })
  })
);
const VAULT = 'ab'.repeat(32);
const nothing = { of: 'read', value: [] } as const;
vi.mock('./adapters/company-records.js', async (real) => ({
  ...(await real<typeof companyRecordsModule>()),
  readCompany: async (_person: string, view: PageView) => ({
    of: 'open',
    id: view.company,
    name: 'Northwind',
    signers: [],
    approvalsNeeded: { of: 'read', value: 2 },
    approvalsForSigners: {
      of: 'read',
      value: { count: 2, raisedAboveTheAccount: false, vaultsAtThatNumber: [], seated: 2 }
    },
    proposals: nothing,
    runs: { of: 'read', value: kr.runs },
    people: nothing,
    vaults: {
      of: 'read',
      value: [{ vault: VAULT, recordedAt: '2026-09-01T00:00:00Z', standing: 'held-by-committee', adopted: true }]
    },
    invitations: nothing,
    vendorsBelief: { of: 'read', value: { vendors: [], notBelieved: [], notPayable: [], rows: [] } }
  })
}));
vi.mock('./adapters/creation-standing.js', async (real) => ({
  ...(await real<typeof creationStandingModule>()),
  creationOf: async (id: string | null) => ({
    company: id,
    standing: null,
    awaitingSecondPress: false,
    kept: false,
    confirmedFinished: false,
    mark: null
  })
}));

/* The pages the tests open load on demand; loaded here, once, so no test waits on that load. */
await Promise.all([
  import('./screens/home.js'),
  import('./screens/payroll.js'),
  import('./screens/run.js'),
  import('./screens/vault.js')
]);

(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {
    return undefined;
  }
  unobserve() {
    return undefined;
  }
  disconnect() {
    return undefined;
  }
};
Element.prototype.scrollIntoView ??= function scrollIntoView() {
  return undefined;
};
Element.prototype.hasPointerCapture ??= function hasPointerCapture() {
  return false;
};

const q = (s: string): HTMLElement | null => document.body.querySelector<HTMLElement>(s);
const settle = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
};
async function open(at: string) {
  window.history.replaceState(null, '', at);
  const view = render(<Root />);
  await untilPageShown(view.container);
  await settle();
  return view;
}

beforeEach(() => {
  window.sessionStorage.clear();
});
afterEach(cleanup);

const read = (id: string, period: string): RunRow => ({
  id,
  period,
  payees: [],
  currencies: [],
  legs: [],
  unrecognised: 0
});
const HIDDEN = unreadRunRow('run_0000000000r2', null);
const NOT_OPENED = unreadRunRow('run_0000000000r3', '2026-11');
const OCTOBER = read('run_0000000000r1', '2026-10');
const said = (count: number): string => ENGLISH['payroll.someNotRead_other']!.replace('{count}', String(count));

describe('a payroll run this device could not read', () => {
  /* RED WHEN: a run that carries no run's name takes the page down, or is given a page to open. */
  it('is said and opens no page when it carries no name', async () => {
    kr.runs = [unreadRunRow('', null), OCTOBER];
    await open(addressOf('payroll'));
    expect(q('[data-runs-not-read]')?.textContent).toBe(ENGLISH['payroll.someNotRead_one']!.replace('{count}', '1'));
    expect(document.body.querySelectorAll('[data-screen=payroll] table a')).toHaveLength(1);
  });

  /* RED WHEN: the list leaves it out, shows it as a run of no people that was not paid, or does not say it before a run is raised. */
  it('is listed on Payroll as not read, by its month where that is known, and said above the list', async () => {
    kr.runs = [HIDDEN, NOT_OPENED, OCTOBER];
    await open(addressOf('payroll'));
    expect(q('[data-runs-not-read]')?.textContent).toBe(said(2));
    const row = (id: string): string[] =>
      [...document.body.querySelectorAll(`tr[data-row="${id}"] td`)].map((cell) => cell.textContent ?? '');
    /* On a phone each cell starts with its column's name. */
    const [month, people, total, status] = ['month', 'people', 'total', 'status'].map(
      (c) => ENGLISH[`payroll.column.${c}`]!
    );
    const unread = `${status}${ENGLISH['proposals.status.unreadable']}`;
    expect(row(HIDDEN.id)).toEqual([`${month}${ENGLISH['payroll.monthNotRead']}`, people, total, unread]);
    expect(row(NOT_OPENED.id).slice(1)).toEqual([people, total, unread]);
    expect(row(NOT_OPENED.id)[0]).toContain('November');
    expect(row(OCTOBER.id)[1]).toBe(`${people}${ENGLISH['payroll.people_other']!.replace('{count}', '0')}`);
  });

  /* RED WHEN: Home shows it as the latest run, or shows a run or none at all with no word of it. */
  it('is said on Home beside the latest run that was read, and where none was', async () => {
    kr.runs = [HIDDEN, NOT_OPENED, OCTOBER];
    await open(addressOf('home'));
    expect(q('[data-part=next-run] [data-run]')?.dataset['run']).toBe(OCTOBER.id);
    expect(q('[data-part=next-run] [data-runs-not-read]')?.textContent).toBe(said(2));
    cleanup();
    kr.runs = [HIDDEN, NOT_OPENED];
    await open(addressOf('home'));
    expect(q('[data-part=next-run] [data-runs-not-read]')).not.toBeNull();
    expect(q('[data-part=next-run]')?.textContent).not.toContain(ENGLISH['home.nextRun.none']);
  });

  /* RED WHEN: a vault's page says nothing is paid out of it while a run was not read. */
  it("is said beside a vault's payouts, which are never said to be none", async () => {
    kr.runs = [HIDDEN];
    await open(addressOf('vault', { vault: VAULT }));
    expect(q('[data-part=payouts] [data-runs-not-read="1"]')).not.toBeNull();
    expect(q('[data-part=payouts]')?.textContent).not.toContain(ENGLISH['vault.payouts.none']);
  });

  /* RED WHEN: its own page shows a run of no month and nobody, or says there is no such run. */
  it('is said on its own page, which shows nothing else of it', async () => {
    kr.runs = [HIDDEN];
    await open(addressOf('run', { run: HIDDEN.id }));
    expect(q('[data-screen=run]')?.textContent).toContain(ENGLISH['run.notRead']);
    expect(q('[data-part=payees]')).toBeNull();
  });
});
