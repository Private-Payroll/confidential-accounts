// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { KitProvider, languagesFrom } from 'vaults-ui';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as CreateVaultModule from '../adapters/create-vault.js';
import type * as CreationStandingModule from '../adapters/creation-standing.js';
import { ENGLISH } from '../english.test-support.js';
import { VIEWS } from '../pages.js';
import { DEFAULT_PREFERENCES } from '../preferences.js';
import type * as CompanyRecordsModule from '../records/company-records.js';
import { CurrentPageProvider } from '../router.js';
import { type Session, SessionProvider } from '../session.js';
import { PanelProvider } from '../shell/right-panel.js';

/*
 * THE VAULT STEP SAYS WHAT IS HAPPENING while the vault is built and set up: each stage in plain words, how long it has
 * run, and how long it usually takes.
 */

const stages = vi.hoisted(() => ({ show: null as ((s: string) => void) | null }));
/* The panel is shown without the page's frame, so the view the frame would hand it is handed here. */
vi.mock('../records/company-records.js', async (real) => ({
  ...(await real<typeof CompanyRecordsModule>()),
  useCompanyView: (await import('../adapters/page-view.test-support.js')).useTheViewOfTheTest
}));
vi.mock('../adapters/creation-standing.js', async (real) => ({
  ...(await real<typeof CreationStandingModule>()),
  creationOf: vi.fn(async (company: string | null) => ({
    company,
    standing: 'finished',
    awaitingSecondPress: false,
    kept: false,
    confirmedFinished: true,
    mark: null
  })),
  creationHere: vi.fn((company: string | null) => ({
    company,
    standing: null,
    awaitingSecondPress: false,
    kept: false,
    confirmedFinished: false,
    mark: null
  }))
}));
vi.mock('../adapters/create-vault.js', async (real) => ({
  ...(await real<typeof CreateVaultModule>()),
  readVaultReadiness: vi.fn(async () => ({ of: 'ready' })),
  createVault: vi.fn((_p: string, _c: string, onStage: (s: string) => void) => {
    stages.show = onStage;
    onStage('checking');
    return new Promise<never>(() => undefined);
  })
}));

(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {
    /* nothing to do */
  }
  unobserve() {
    /* nothing to do */
  }
  disconnect() {
    /* nothing to do */
  }
};
const { CreateVault } = await import('./create-vault.js');
const { CREATING } = await import('../adapters/create-vault.js');

const EN = ENGLISH;
const LANGUAGES = languagesFrom({ './locales/en.json': EN });
const session = standIn<Session>({
  person: { id: 'u1', name: 'Priya' },
  companies: [],
  company: 'c-1',
  chooseCompany: vi.fn(),
  viewer: { signedIn: true, view: VIEWS.employee, signs: false },
  chooseView: vi.fn(),
  preferences: DEFAULT_PREFERENCES,
  choose: vi.fn(),
  signOut: vi.fn(),
  mac: true,
  companiesChanged: vi.fn(async () => undefined)
});
const q = (c: HTMLElement, sel: string) => c.querySelector(sel) as HTMLElement | null;
const settle = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

async function startCreating() {
  const view = render(
    <KitProvider languages={LANGUAGES} pick="en">
      <SessionProvider session={session}>
        <PanelProvider>
          <CurrentPageProvider id="setup">
            <CreateVault leadTo={() => undefined} onChanged={() => undefined} />
          </CurrentPageProvider>
        </PanelProvider>
      </SessionProvider>
    </KitProvider>
  );
  await settle();
  await act(async () => {
    fireEvent.change(q(view.container, '[data-field=vault-name]')!, { target: { value: 'Payroll UK' } });
  });
  await act(async () => {
    fireEvent.click(q(view.container, '[data-action=create-vault-now]')!);
  });
  await act(async () => {
    fireEvent.click(q(view.container, '[data-slot=confirm-in-your-account] button:last-of-type')!);
  });
  await settle();
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  stages.show = null;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the vault step while the vault is made', () => {
  /* RED WHEN: a stage shows no running time, the time does not tick, or its usual duration is not stated where one is known, or is stated for the stage whose time was never measured. */
  it('shows the stage words, the time the stage has run as it ticks, and how long it usually takes', async () => {
    const view = await startCreating();
    expect(q(view.container, '[data-stage]')?.textContent).toBe(EN['createVault.stage.checking']);
    expect(q(view.container, '[data-elapsed]')?.textContent).toBe('Running for 0:00.');
    expect(q(view.container, '[data-usual]')?.textContent).toBe(EN['stageProgress.noUsual']);
    await settle(3000);
    expect(q(view.container, '[data-elapsed]')?.textContent).toBe('Running for 0:03.');
    await act(async () => {
      stages.show!(CREATING.building);
    });
    await settle(2000);
    expect(q(view.container, '[data-stage]')?.textContent).toBe(EN['createVault.stage.building']);
    expect(q(view.container, '[data-elapsed]')?.textContent).toBe('Running for 0:02.');
    expect(q(view.container, '[data-usual]')?.textContent).toBe('This usually takes about 2 minutes.');
    await settle(10_000);
    expect(q(view.container, '[data-elapsed]')?.textContent).toBe('Running for 0:12.');
  });

  /* RED WHEN: a stage of the vault that has ended leaves no record in the development console with its name, measured seconds and the usual figure shown, one is written for the stage still running, or the stage running when the screen goes away is left unwritten. */
  it('writes one console record per stage when it ends, none for the stage that runs, and the last one when the screen goes', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const view = await startCreating();
    await settle(3000);
    expect(warn).not.toHaveBeenCalled();
    await act(async () => {
      stages.show!(CREATING.building);
    });
    await settle(2000);
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      { stageTime: ['checking'], measuredSeconds: expect.closeTo(3, 0), usualShownSeconds: null }
    ]);
    view.unmount();
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      { stageTime: ['checking'], measuredSeconds: expect.closeTo(3, 0), usualShownSeconds: null },
      { stageTime: ['building'], measuredSeconds: expect.closeTo(2, 0), usualShownSeconds: 120 }
    ]);
  });

  /* RED WHEN: the finished vault is timed as a stage of its own. */
  it('writes no record for done', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const view = await startCreating();
    await settle(3000);
    await act(async () => {
      stages.show!(CREATING.done);
    });
    await settle(1000);
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      { stageTime: ['checking'], measuredSeconds: expect.closeTo(3, 0), usualShownSeconds: null }
    ]);
    view.unmount();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
