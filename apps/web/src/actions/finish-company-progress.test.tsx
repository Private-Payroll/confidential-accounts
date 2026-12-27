// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { KitProvider, languagesFrom } from 'vaults-ui';
import type * as CompanyCreationModule from 'vaults-web-shared/company-creation.js';
import type * as KeyringModule from 'vaults-web-shared/keyring.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as FilingJudgeModule from '../adapters/filing-judge.js';
import type * as FinishCompanyModule from '../adapters/finish-company.js';
import { ENGLISH } from '../english.test-support.js';
import { VIEWS } from '../pages.js';
import { DEFAULT_PREFERENCES } from '../preferences.js';
import { type Session, SessionProvider } from '../session.js';

/*
 * THE FINISHING STEP SAYS WHAT IS HAPPENING during its long waits: the stage in plain words, how long that stage has run, and how long it usually takes.
 */

vi.hoisted(() => {
  vi.stubEnv('VITE_WALLET_ORIGIN', 'http://wallet.localhost:5180');
});
/* The page's own judges and view, kept as one module across each load of the code under test, so a view a test opens is the one it reads. */
vi.mock('../adapters/filing-judge.js', async (real) => ({
  ...(await real<typeof FilingJudgeModule>())
}));
vi.mock('vaults-web-shared/keyring.js', async (real) => {
  const keyring = await real<typeof KeyringModule>();
  return {
    ...keyring,
    currentUser: () => ({ id: 'u1' }),
    resumeSession: async () => ({ id: 'u1' }),
    canOpenCompanies: () => true
  };
});
vi.mock('vaults-web-shared/company-creation.js', async (real) => ({
  ...(await real<typeof CompanyCreationModule>()),
  companyBeingCreated: () => null,
  companyBeingCreatedLabel: () => null,
  companyAwaitingItsSecondPress: () => null,
  companyCreationStanding: async () => ({ account: null, state: 'deploy-sent' })
}));
vi.mock('../adapters/vault-builder.js', () => ({ theCreationBuilder: async () => null }));
/* The step drawn while the wallet's action runs: each look says it waits on the account's deploy. */
vi.mock('../adapters/finish-company.js', async (real) => ({
  ...(await real<typeof FinishCompanyModule>()),
  carryOn: async () => ({ of: 'waiting', companyId: 'c-1', stage: 'deploy' })
}));

const { FinishCompany } = await import('./finish-company.js');
const { lane } = await import('../adapters/sends.js');
const { COMPANY_PHASE } = await import('../adapters/usual-times.js');

const EN = ENGLISH;
const LANGUAGES = languagesFrom({ './locales/en.json': EN });

const session: Session = standIn<Session>({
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
const draw = () =>
  render(
    <KitProvider languages={LANGUAGES} pick="en">
      <SessionProvider session={session}>
        <FinishCompany leadTo={() => undefined} onChanged={() => undefined} />
      </SessionProvider>
    </KitProvider>
  );
const settle = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
/* One second at a time: the clock and the phase are read on each tick, so a change between ticks is seen at the tick after it. */
const everySecond = async (n: number): Promise<void> => {
  if (n > 0) {
    await settle(1000);
    await everySecond(n - 1);
  }
};
const clockOf = (c: HTMLElement) => c.querySelector('[data-stage-clock]');

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  lane.sending = false;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  lane.sending = false;
});

describe('the finishing step during its long waits', () => {
  /* RED WHEN: a stage of the run that has ended leaves no line in the development console with its stage and phase, its measured seconds and the usual figure the screen showed, or leaves one for a stage still running. */
  it('writes one console record per phase when it ends: its measured seconds and the usual figure shown', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const view = draw();
    lane.sending = true;
    await everySecond(2);
    expect(warn).not.toHaveBeenCalled();
    lane.sending = false;
    await everySecond(4);
    const lines = warn.mock.calls.map((c) => c[0]);
    expect(lines).toEqual([
      {
        stageTime: [expect.stringMatching(/^[a-z]+$/), 'sending'],
        measuredSeconds: expect.any(Number),
        usualShownSeconds: 30
      }
    ]);
    expect(lines[0].measuredSeconds).toBeGreaterThanOrEqual(1);
    view.unmount();
    expect(warn.mock.calls.map((c) => c[0]).at(-1)).toEqual({
      stageTime: [expect.stringMatching(/^[a-z]+$/), 'waiting'],
      measuredSeconds: expect.any(Number),
      usualShownSeconds: 60
    });
    expect(warn).toHaveBeenCalledTimes(2);
  });

  /* RED WHEN: sending the account is not told from waiting for the network, or neither shows a running time and a usual duration. */
  it('says it is sending the account while a send is going out, and waiting for the network after', async () => {
    const view = draw();
    lane.sending = true;
    await everySecond(2);
    expect(clockOf(view.container)?.getAttribute('data-stage-clock')).toBe(COMPANY_PHASE.sending);
    expect(view.container.querySelector('[data-phase-words]')?.textContent).toBe(
      EN['setup.finishCompany.phase.sending']
    );
    expect(view.container.querySelector('[data-usual]')?.textContent).toBe('This usually takes about 30 seconds.');
    lane.sending = false;
    await everySecond(4);
    expect(clockOf(view.container)?.getAttribute('data-stage-clock')).toBe(COMPANY_PHASE.waiting);
    expect(view.container.querySelector('[data-phase-words]')?.textContent).toBe(
      EN['setup.finishCompany.phase.waiting']
    );
    expect(view.container.querySelector('[data-elapsed]')?.textContent).toBe('Running for 0:03.');
    expect(view.container.querySelector('[data-usual]')?.textContent).toBe('This usually takes about a minute.');
    await everySecond(5);
    expect(view.container.querySelector('[data-elapsed]')?.textContent).toBe('Running for 0:08.');
  });
});
