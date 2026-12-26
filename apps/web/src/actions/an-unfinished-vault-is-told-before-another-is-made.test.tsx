// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { KitProvider, languagesFrom } from 'vaults-ui';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as VaultCreation from '../adapters/create-vault.js';
import type * as CreationStanding from '../adapters/creation-standing.js';
import type * as HandoverState from '../adapters/handover-state.js';
import { ENGLISH } from '../english.test-support.js';
import { VIEWS } from '../pages.js';
import { DEFAULT_PREFERENCES } from '../preferences.js';
import type * as CompanyRecords from '../records/company-records.js';
import { CurrentPageProvider } from '../router.js';
import { type Session, SessionProvider } from '../session.js';
import { PanelProvider } from '../shell/right-panel.js';

/* A vault made earlier and not finished: the person is told, and chooses to finish it or to make the new one as well. */

const at = vi.hoisted(() => ({
  created: { of: 'start-owed', vault: 'v-1', stopped: 'earlier-vault', called: 'Payroll' } as Record<string, unknown>,
  acts: [] as unknown[]
}));
/* The panel is shown without the page's frame, so the view the frame would hand it is handed here. */
vi.mock('../records/company-records.js', async (real) => ({
  ...(await real<typeof CompanyRecords>()),
  useCompanyView: (await import('../adapters/page-view.test-support.js')).useTheViewOfTheTest
}));
vi.mock('../adapters/creation-standing.js', async (real) => ({
  ...(await real<typeof CreationStanding>()),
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
vi.mock('../adapters/handover-state.js', async (real) => ({
  ...(await real<typeof HandoverState>()),
  readHandover: async () => ({ of: 'held' })
}));
vi.mock('../adapters/create-vault.js', async (real) => ({
  ...(await real<typeof VaultCreation>()),
  readVaultReadiness: vi.fn(async () => ({ of: 'ready' })),
  createVault: vi.fn(async (_p: string, _c: unknown, _s: unknown, info: unknown, beside?: string) => {
    at.acts.push(['create', info, beside]);
    return at.created;
  }),
  finishStarting: vi.fn(async (_p: string, _c: unknown, vault: string, _s: unknown, info?: unknown) => {
    at.acts.push(['finish', vault, info]);
    return { of: 'done', vault, said: ['earlier-vault-carried-on', 'vault-not-listed'] };
  })
}));

const nothing = (): void => undefined;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe = nothing;
  unobserve = nothing;
  disconnect = nothing;
};
const { CreateVault } = await import('./create-vault.js');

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
const settle = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 5));
  });
};
const press = async (c: HTMLElement, sel: string) => {
  await act(async () => {
    fireEvent.click(q(c, sel)!);
  });
  await settle();
};
const CONFIRM = '[data-slot=confirm-in-your-account] button:last-of-type';

/** The page with a new vault asked for and the wallet's answer that an earlier one is not finished. */
async function askedForSavings() {
  const { container } = render(
    <KitProvider languages={LANGUAGES} pick="en">
      <SessionProvider session={session}>
        <PanelProvider>
          <CurrentPageProvider id="setup">
            <CreateVault leadTo={nothing} onChanged={nothing} />
          </CurrentPageProvider>
        </PanelProvider>
      </SessionProvider>
    </KitProvider>
  );
  await settle();
  await act(async () => {
    fireEvent.change(q(container, '[data-field=vault-name]')!, { target: { value: 'Savings' } });
  });
  await press(container, '[data-action=create-vault-now]');
  await press(container, CONFIRM);
  return container;
}

beforeEach(() => {
  at.acts.length = 0;
  at.created = { of: 'start-owed', vault: 'v-1', stopped: 'earlier-vault', called: 'Payroll' };
});
afterEach(cleanup);

describe('a vault asked for while an earlier one is not finished', () => {
  it('says which vault waits, by its name where it can be read, and never by its address', async () => {
    const says = (await askedForSavings()).querySelector('[data-result] [data-says]')!.textContent;
    /* RED WHEN: the person is not told which vault their wallet found. */
    expect(says).toBe(EN['createVault.stopped.earlierVaultNamed']!.replace('{name}', 'Payroll'));
    cleanup();
    at.created = { of: 'start-owed', vault: 'v-1', stopped: 'earlier-vault' };
    const unnamed = (await askedForSavings()).querySelector('[data-result] [data-says]')!.textContent;
    expect(unnamed).toBe(EN['createVault.stopped.earlierVault']);
    expect(unnamed).not.toContain('v-1');
  });

  it('says of a set-up that stopped that the account said why, and to wait where a step it sent is not shown yet', async () => {
    const says = async (over: Record<string, unknown>) => {
      cleanup();
      at.created = { of: 'start-owed', vault: 'v-1', ...over };
      return (await askedForSavings()).querySelector('[data-result] [data-says]')!.textContent;
    };
    /* RED WHEN: a vault that did not finish is said with no word of where the reason is, or of a step that may still land. */
    expect(await says({})).toBe(EN['createVault.startOwed']);
    expect(EN['createVault.startOwed']).toMatch(/your account said why in its window/u);
    expect(await says({ unseen: true })).toBe(EN['createVault.startOwed.unseen']);
    expect(EN['createVault.startOwed.unseen']).toMatch(/Wait a minute/u);
  });

  it('says how many wait when there are several', async () => {
    at.created = {
      of: 'start-owed',
      vault: 'ab'.repeat(32),
      stopped: 'earlier-vault',
      called: 'Payroll',
      unfinished: 3
    };
    const says = (await askedForSavings()).querySelector('[data-result] [data-says]')!.textContent;
    /* RED WHEN: only the first unfinished vault is told, and the others are found out by paying for a second one of each. */
    expect(says).toContain(
      EN['createVault.stopped.moreUnfinished']!.replace('{said} ', '')
        .replace('{count}', '3')
        .replace('{end}', 'ababab')
    );
  });

  it('finishes the earlier one without the name typed for the other, and says what the wallet did', async () => {
    const c = await askedForSavings();
    await press(c, '[data-action=finish-start]');
    await press(c, CONFIRM);
    /* RED WHEN: the earlier vault is handed the name typed for the new one. */
    expect(at.acts.at(-1)).toEqual(['finish', 'v-1', undefined]);
    expect([...c.querySelectorAll('[data-said-code]')].map((p) => p.textContent)).toEqual([
      EN['createVault.said.carriedOn'],
      EN['createVault.said.notListed']
    ]);
  });

  it("makes the new one as well only on the person's word, naming the one it is made beside", async () => {
    const c = await askedForSavings();
    /* RED WHEN: the first press is taken as the word to make a second vault. */
    expect(at.acts).toEqual([['create', { name: 'Savings', description: '' }, undefined]]);
    await press(c, '[data-action=make-as-well]');
    expect(at.acts).toHaveLength(1);
    await press(c, CONFIRM);
    expect(at.acts.at(-1)).toEqual(['create', { name: 'Savings', description: '' }, 'v-1']);
  });

  it('goes on past a look that could not be finished on their word, with no vault to finish offered', async () => {
    const account = 'ac'.repeat(32);
    at.created = { of: 'start-owed', vault: account, stopped: 'others-not-read' };
    const c = await askedForSavings();
    expect(c.querySelector('[data-result] [data-says]')!.textContent).toBe(EN['createVault.stopped.othersNotRead']);
    /* RED WHEN: the page offers to finish a vault nobody found. */
    expect(c.querySelector('[data-action=finish-start]')).toBeNull();
    await press(c, '[data-action=make-as-well]');
    await press(c, CONFIRM);
    /* RED WHEN: a read that failed leaves the person no way to make a vault. */
    expect(at.acts.at(-1)).toEqual(['create', { name: 'Savings', description: '' }, account]);
  });
});
