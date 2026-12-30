// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { KitProvider, languagesFrom } from 'vaults-ui';
import type * as keyringModule from 'vaults-web-shared/keyring.js';
import type * as serviceTransportModule from 'vaults-web-shared/service-transport.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as companyRecordsModule from '../adapters/company-records.js';
import type * as companyVaultsReadModule from '../adapters/company-vaults-read.js';
import type * as filingJudgeModule from '../adapters/filing-judge.js';
import type * as sessionModule from '../adapters/session.js';
import { ENGLISH } from '../english.test-support.js';
import { untilPageShown } from '../page-shown.test-support.js';
import { VIEWS } from '../pages.js';
import { DEFAULT_PREFERENCES } from '../preferences.js';

const LABEL = `co_${'c1'.repeat(32)}`;
/*
 * The panel the payroll page's New run opens: what it asks the wallet (a run to draw, naming no people and no total), what it shows of the wallet's
 * answer, and that the answer stays on screen while the company's records are read again.
 */

vi.hoisted(() => {
  vi.stubEnv('VITE_WALLET_ORIGIN', 'http://wallet.localhost:5180');
});
const kr = vi.hoisted(() => ({
  acts: [] as Record<string, string>[],
  ended: { of: 'done', steps: 1 } as unknown,
  steps: [] as { step: number; steps: number }[],
  hold: null as Promise<void> | null,
  company: null as unknown,
  names: {} as Record<string, string>,
  reads: 0,
  user: { id: 'u1' } as { id: string } | null
}));
/* The page's own judges and view, kept as one module across each load of the code under test, so a view a test opens is the one it reads. */
vi.mock('../adapters/filing-judge.js', async (real) => ({
  ...(await real<typeof filingJudgeModule>())
}));
vi.mock('vaults-web-shared/keyring.js', async (real) => ({
  ...(await real<typeof keyringModule>()),
  currentUser: () => kr.user,
  forgetLocally: () => undefined,
  resumeSession: async () => null,
  actOnACompanyInTheWallet: async (
    intent: Record<string, string>,
    _origin: string,
    opts?: { onStep?: (at: { step: number; steps: number }) => void }
  ) => {
    kr.acts.push(intent);
    for (const at of kr.steps) opts?.onStep?.(at);
    if (kr.hold !== null) await kr.hold;
    return kr.ended;
  }
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) =>
  (await import('../adapters/service-in-memory.test-support.js')).withTheView({
    ...(await real<typeof serviceTransportModule>()),
    api: async () => ({ companyLabel: LABEL, contractAddress: 'c0'.repeat(32) })
  })
);
vi.mock('../adapters/company-records.js', async (real) => ({
  ...(await real<typeof companyRecordsModule>()),
  readCompany: async () => {
    kr.reads += 1;
    return kr.company;
  }
}));
vi.mock('../adapters/company-vaults-read.js', async (real) => ({
  ...(await real<typeof companyVaultsReadModule>()),
  readVaultName: async (_person: string, _view: unknown, vault: string) => kr.names[vault] ?? null
}));
vi.mock('../adapters/session.js', async (real) => ({
  ...(await real<typeof sessionModule>()),
  companyNamesFor: async () => new Map()
}));

const { Payroll } = await import('../screens/payroll.js');
const { SessionProvider } = await import('../session.js');
const { PanelProvider, RightPanel } = await import('../shell/right-panel.js');
const { CompanyRecordsProvider } = await import('../records/company-records.js');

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
const EN = ENGLISH;
const LANGUAGES = languagesFrom({ './locales/en.json': EN });
const words = (key: string, values: Record<string, string | number> = {}): string =>
  Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), EN[key] ?? key);

const VAULT = 'ab'.repeat(32);
const records = () => ({
  of: 'open',
  id: 'c-1',
  name: 'Northwind',
  signers: [],
  approvalsNeeded: { of: 'read', value: 2 },
  proposals: { of: 'read', value: [] },
  runs: { of: 'read', value: [] },
  vaults: {
    of: 'read',
    value: [{ vault: VAULT, recordedAt: '2026-09-01T00:00:00Z', standing: 'ready', adopted: true, approvals: 2 }]
  }
});
const session = () => ({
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
const settle = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  });
};
const q = (s: string): HTMLElement | null => document.body.querySelector(s);
const button = (s: string): HTMLButtonElement | null => document.body.querySelector<HTMLButtonElement>(s);
const input = (s: string): HTMLInputElement | null => document.body.querySelector<HTMLInputElement>(s);
const press = async (selector: string) => {
  fireEvent.click(q(selector)!);
  await settle();
};
const opened = async () => {
  const view = render(
    <KitProvider languages={LANGUAGES} pick="en">
      <SessionProvider session={session()}>
        <PanelProvider>
          <CompanyRecordsProvider>
            <Payroll />
            <RightPanel />
          </CompanyRecordsProvider>
        </PanelProvider>
      </SessionProvider>
    </KitProvider>
  );
  await untilPageShown(view.container);
  await press('[data-action=new-run]');
};
/** The panel with the one thing chosen that it fills in for nobody. */
const openedInACurrency = async () => {
  await opened();
  await press('[data-panel] [data-token]');
};
const local = (ms: number): string => {
  const d = new Date(ms);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
};
const DAY = 86_400_000;
const give = async (opens: string, closes: string) => {
  fireEvent.change(q('[data-field=opens]')!, { target: { value: opens } });
  fireEvent.change(q('[data-field=closes]')!, { target: { value: closes } });
  await settle();
};
const goodWindow = () => give(local(Date.now() + 2 * DAY), local(Date.now() + 9 * DAY));
const stopped = (refused?: string, over: Record<string, unknown> = {}) => ({
  of: 'stopped',
  step: 2,
  steps: 4,
  unconfirmed: 0,
  why: refused === undefined ? 'declined' : 'check-failed',
  ...(refused === undefined ? {} : { refused }),
  ...over
});

beforeEach(() => {
  kr.acts = [];
  kr.names = {};
  kr.steps = [];
  kr.hold = null;
  kr.reads = 0;
  kr.user = { id: 'u1' };
  kr.company = records();
  kr.ended = {
    of: 'done',
    steps: 5,
    outcome: { state: 'raised', run: 'run_9', proposal: 'prop_9', approvals: 1, needed: 2 }
  };
});
afterEach(cleanup);

describe('New run on the payroll page', () => {
  /* RED WHEN: New run stays disabled or opens nothing, or the panel asks the wallet anything before the person presses. */
  it('opens the panel from the page, and asks the wallet nothing until the person presses', async () => {
    await opened();
    expect(button('[data-action=new-run]')!.disabled).toBe(false);
    expect(q('[data-panel] [data-action=raise-run-panel]')).not.toBeNull();
    expect(q('[data-raise-run-note]')!.textContent).toBe(EN['raiseRun.walletNote']);
    expect(kr.acts).toEqual([]);
  });

  it('offers only the vaults that can pay, each by the name its own page shows, and fills in none of several', async () => {
    const row = { recordedAt: '2026-09-01T00:00:00Z', standing: 'held-by-committee', adopted: true };
    const [unfinished, retired, third, fourth] = ['c1', 'c2', 'c3', 'c4'].map((b) => b.repeat(32));
    kr.names = { [third!]: 'Payroll' };
    kr.company = {
      ...records(),
      vaults: {
        of: 'read',
        value: [
          { ...row, vault: unfinished, standing: 'start-owed' },
          { ...row, vault: retired, retired: true },
          { ...row, vault: third },
          { ...row, vault: fourth }
        ]
      }
    };
    await opened();
    const offered = Array.from(document.body.querySelectorAll('[data-field=vault] [data-vault]'));
    /* RED WHEN: a vault not set up, or a retired one, is offered to draw a run from, or one of several is chosen before the person chooses. */
    expect(offered.map((o) => o.getAttribute('data-vault'))).toEqual([third, fourth]);
    expect(offered.map((o) => o.getAttribute('aria-checked'))).toEqual(['false', 'false']);
    /* RED WHEN: a vault is called by a number where its own page shows a name. */
    expect(q('[data-field=vault]')!.textContent).toBe(`Payroll${words('vaults.tile.name', { number: 4 })}`);
  });

  /* RED WHEN: the wallet is asked for a run with a total, people, a run's name or a proposal (the wallet draws and shows those), more than once, or with a field the person did not choose. */
  it('asks the wallet once to draw the run, with the fields that name it and no people and no total, and keeps Draw off while it works', async () => {
    kr.steps = [{ step: 2, steps: 5 }];
    let release = (): void => undefined;
    kr.hold = new Promise<void>((r) => {
      release = r;
    });
    await openedInACurrency();
    fireEvent.change(q('[data-field=month]')!, { target: { value: '2026-11' } });
    const opens = local(Date.now() + 2 * DAY);
    const closes = local(Date.now() + 9 * DAY);
    await give(opens, closes);
    await press('[data-list=vendors]');
    await press('[data-form=unshielded]');
    await press('[data-panel] [data-action=raise-run]');
    await press('[data-panel] [data-action=raise-run]');
    expect(kr.acts).toHaveLength(1);
    const asked = kr.acts[0]!;
    expect(asked).toMatchObject({
      name: 'raise-run',
      record: 'c-1',
      company: LABEL,
      account: 'c0'.repeat(32),
      period: '2026-11',
      list: 'vendors',
      vault: VAULT,
      form: 'public'
    });
    expect(asked['token']).toMatch(/^[0-9a-f]{64}$/u);
    expect([asked['opensAt'], asked['closesAt']]).toEqual([
      String(new Date(opens).getTime() / 1000),
      String(new Date(closes).getTime() / 1000)
    ]);
    for (const named of ['run', 'payees', 'total', 'indices', 'proposal'])
      expect(asked, named).not.toHaveProperty(named);
    expect(q('[data-working]')!.textContent).toBe(words('signers.working.step', { step: 2, steps: 5 }));
    expect(button('[data-action=raise-run]')!.disabled).toBe(true);
    release();
    await settle();
    expect(kr.acts).toHaveLength(1);
  });

  /* RED WHEN: the result shows a count the wallet did not give, or is lost when the company's records are read again. */
  it("shows the wallet's answer and keeps it while the records are read again", async () => {
    await openedInACurrency();
    await goodWindow();
    await press('[data-panel] [data-action=raise-run]');
    expect(q('[data-panel] [data-raise-state=raised]')!.textContent).toBe(
      words('raiseRun.done.counted', { approvals: 1, needed: 2 })
    );
    expect(kr.reads).toBe(2);
    expect(button('[data-action=raise-run]')!.disabled).toBe(true);
    cleanup();
    kr.ended = { of: 'done', steps: 5, outcome: { state: 'raised' } };
    await openedInACurrency();
    await goodWindow();
    await press('[data-panel] [data-action=raise-run]');
    expect(q('[data-panel] [data-raise-state=raised]')!.textContent).toBe(EN['raiseRun.done']);
  });

  /* RED WHEN: a stop of the wallet is shown in another stop's words, or a refusal before the wallet opened is not shown. */
  it('shows each refusal in its own words, and nothing raised where nothing was', async () => {
    for (const [code, why] of [
      ['no-seat', 'seat'],
      ['not-a-run', 'not-a-run'],
      ['no-window', 'window'],
      ['not-as-shown', 'not-as-shown'],
      ['not-raised', 'not-raised'],
      ['raise-may-be-sent', 'may-be-sent'],
      ['nobody-knows', 'other']
    ] as const) {
      kr.ended = stopped(`act.raise-run.why.${code}`);
      cleanup();
      await openedInACurrency();
      await goodWindow();
      await press('[data-panel] [data-action=raise-run]');
      expect(q(`[data-raise-stopped=${why}]`)!.textContent, code).toContain(EN[`raiseRun.why.${why}`]);
      /* RED WHEN: after a run that may be on its way, the form still has a press to raise it. */
      const again = button('[data-action=raise-run]');
      expect(again === null ? 'no press' : again.disabled, code).toBe(why === 'may-be-sent' ? 'no press' : false);
    }
    kr.ended = stopped();
    cleanup();
    await openedInACurrency();
    await goodWindow();
    await press('[data-panel] [data-action=raise-run]');
    expect(q('[data-raise-stopped=stopped]')!.textContent).toContain(EN['signers.why.stopped']);
    kr.user = null;
    kr.acts = [];
    cleanup();
    await openedInACurrency();
    await goodWindow();
    await press('[data-panel] [data-action=raise-run]');
    expect(kr.acts).toEqual([]);
    expect(document.body.querySelector('[role=alert], [data-slot=alert]')).not.toBeNull();
  });

  /* RED WHEN: the window does not start as tomorrow at this hour until three days later, by the person's own clock, the day a clock changes too, or changes by itself. */
  it('starts with a window that opens tomorrow at the same hour and closes three days later', async () => {
    vi.stubEnv('TZ', 'America/New_York');
    vi.useFakeTimers({ now: new Date('2026-10-31T14:37:00-04:00'), toFake: ['Date'] });
    try {
      await openedInACurrency();
      const filledIn = () => [input('[data-field=opens]')!.value, input('[data-field=closes]')!.value];
      expect(filledIn()).toEqual(['2026-11-01T14:00', '2026-11-04T14:00']);
      expect(q('[data-window-means]')!.textContent).toBe(EN['raiseRun.window.means']);
      expect(q('[data-window-problem]')).toBeNull();
      expect(button('[data-action=raise-run]')!.disabled).toBe(false);
      vi.setSystemTime(new Date('2026-10-31T16:05:00-04:00'));
      await settle();
      expect(filledIn()).toEqual(['2026-11-01T14:00', '2026-11-04T14:00']);
      await press('[data-panel] [data-action=raise-run]');
      expect(kr.acts.map((a) => [a['opensAt'], a['closesAt']])).toEqual([
        ['2026-11-01T14:00:00-05:00', '2026-11-04T14:00:00-05:00'].map((at) => String(Date.parse(at) / 1000))
      ]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  /* RED WHEN: a run cannot be opened later today, or its window is held to a least time nobody asked for. */
  it('takes a window the person changes, to later today too', async () => {
    await openedInACurrency();
    const opens = local(Date.now() + 5 * 60_000);
    const closes = local(Date.now() + 65 * 60_000);
    await give(opens, closes);
    await press('[data-panel] [data-action=raise-run]');
    expect(kr.acts.map((a) => [a['opensAt'], a['closesAt']])).toEqual([
      [String(new Date(opens).getTime() / 1000), String(new Date(closes).getTime() / 1000)]
    ]);
  });

  /* RED WHEN: the panel can be pressed with either end empty, in the past or out of order, asks the wallet anything then, or does not say why. */
  it('refuses a missing, past or backwards window on the page with its words', async () => {
    await openedInACurrency();
    await give('', '');
    expect(button('[data-action=raise-run]')!.disabled).toBe(true);
    expect(q('[data-window-problem=missing]')!.textContent).toBe(EN['raiseRun.window.missing']);
    await give(local(Date.now() + 2 * DAY), '');
    expect(q('[data-window-problem=missing]')).not.toBeNull();
    await give(local(Date.now() - 2 * DAY), local(Date.now() + 2 * DAY));
    expect(q('[data-window-problem=past]')!.textContent).toBe(EN['raiseRun.window.past']);
    await give(local(Date.now() + 2 * DAY), local(Date.now() + 1 * DAY));
    expect(q('[data-window-problem=order]')!.textContent).toBe(EN['raiseRun.window.order']);
    expect(button('[data-action=raise-run]')!.disabled).toBe(true);
    await press('[data-panel] [data-action=raise-run]');
    fireEvent.submit(q('[data-action=raise-run-panel]')!);
    await settle();
    expect(kr.acts).toEqual([]);
    await goodWindow();
    expect(q('[data-window-problem]')).toBeNull();
    expect(button('[data-action=raise-run]')!.disabled).toBe(false);
  });

  /* RED WHEN: one of several currencies is taken for the person, or the press is off with no word of what it waits for. */
  it('fills in no currency of several, and says what is still to choose', async () => {
    await opened();
    expect(q('[data-token][aria-checked=true]')).toBeNull();
    fireEvent.submit(q('[data-action=raise-run-panel]')!);
    await settle();
    expect(kr.acts).toEqual([]);
    expect(q('[data-why-off]')!.textContent).toBe(EN['oneOff.problem.no-asset']);
    await press('[data-panel] [data-token]');
    expect(button('[data-action=raise-run]')!.disabled).toBe(false);
    fireEvent.change(q('[data-field=month]')!, { target: { value: '' } });
    await settle();
    expect(button('[data-action=raise-run]')!.disabled).toBe(true);
    expect(q('[data-why-off]')!.textContent).toBe(EN['raiseRun.problem.no-month']);
  });

  /* RED WHEN: a company whose vaults could not be read is told it has none, or is given nothing to press to read them again. */
  it('says the vaults could not be read, never that there are none, and reads them again when asked', async () => {
    kr.company = { ...records(), vaults: { of: 'refused', why: 'other' } };
    await openedInACurrency();
    expect(q('[data-raise-run-no-vault]')).toBeNull();
    expect(q('[data-problem=vault]')!.textContent).toBe(EN['chosen.vault.unread']);
    expect(button('[data-action=raise-run]')!.disabled).toBe(true);
    kr.company = records();
    await press('[data-panel] [data-action=read-again]');
    expect(q('[data-problem=vault]')).toBeNull();
    expect(button('[data-action=raise-run]')!.disabled).toBe(false);
  });

  /* RED WHEN: a company with no vault can ask the wallet for a run. */
  it('cannot be pressed for a company with no vault to pay from', async () => {
    kr.company = { ...records(), vaults: { of: 'read', value: [] } };
    await openedInACurrency();
    expect(q('[data-raise-run-no-vault]')).not.toBeNull();
    expect(button('[data-action=raise-run]')!.disabled).toBe(true);
    await press('[data-panel] [data-action=raise-run]');
    expect(kr.acts).toEqual([]);
  });
});
