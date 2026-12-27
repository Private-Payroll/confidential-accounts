// @vitest-environment jsdom
/* A vault the network shows as the company's and the service sent no record of, as the Vaults page draws it. */
import { act, cleanup, render } from '@testing-library/react';
import { KitProvider, languagesFrom } from 'vaults-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type VaultRow } from '../adapters/company-rows.js';
import type * as CompanyVaultsRead from '../adapters/company-vaults-read.js';
import type * as RetiredVaultOnChain from '../adapters/retired-vault-on-chain.js';
import type * as VaultPrivateMoney from '../adapters/vault-private-money.js';
import { ENGLISH } from '../english.test-support.js';
import { DEFAULT_PREFERENCES } from '../preferences.js';
import { CurrentPageProvider } from '../router.js';
import type * as Session from '../session.js';
import { PanelProvider } from '../shell/right-panel.js';
import type * as CompanyRecords from './company-records.js';

const at = vi.hoisted(() => ({ view: null as unknown, firstHeldByOthers: [] as string[] }));
vi.mock('../session.js', async (real) => ({
  ...(await real<typeof Session>()),
  useSession: () => ({ person: { id: 'u1' }, company: 'c1', preferences: DEFAULT_PREFERENCES })
}));
vi.mock('../adapters/company-vaults-read.js', async (real) => ({
  ...(await real<typeof CompanyVaultsRead>()),
  readVaultPublicMoney: async () => null,
  firstHeldByOthers: async (_v: unknown, vault: string) => at.firstHeldByOthers.includes(vault),
  readVaultName: async (_p: string, _v: unknown, vault: string) => (vault.startsWith('ab') ? 'Treasury' : null)
}));
vi.mock('../adapters/vault-private-money.js', async (real) => ({
  ...(await real<typeof VaultPrivateMoney>()),
  readVaultPrivateMoney: async () => ({ of: 'nothing-yet' })
}));
vi.mock('../adapters/retired-vault-on-chain.js', async (real) => ({
  ...(await real<typeof RetiredVaultOnChain>()),
  readRetiredVaultOnChain: async () => ({ notes: 'unread', public: 'unread' })
}));
vi.mock('./company-records.js', async (real) => ({
  ...(await real<typeof CompanyRecords>()),
  useCompanyView: () => at.view,
  useCompanyRecords: () => ({ reload: () => undefined })
}));

const { openViewOf } = await import('../adapters/filing-judge.js');
at.view = openViewOf('c1');
const { VaultTiles } = await import('./parts.js');
const { VaultsPending } = await import('./vault-pending.js');

const ADOPTED = 'ab'.repeat(32);
const HIDDEN = 'cd'.repeat(32);
const RETIRED = 'ef'.repeat(32);
const ROWS: readonly VaultRow[] = [
  { vault: ADOPTED, recordedAt: null, standing: 'no-record', adopted: true, approvals: 1 },
  { vault: HIDDEN, recordedAt: null, standing: 'no-record', adopted: true, approvals: 1 },
  { vault: RETIRED, recordedAt: null, standing: 'no-record', retired: true }
];

const drawn = async () => {
  const { container } = render(
    <KitProvider languages={languagesFrom({ './locales/en.json': ENGLISH })} pick="en">
      <PanelProvider>
        <CurrentPageProvider id="vaults">
          <VaultTiles company="c1" rows={ROWS} />
          <VaultsPending rows={ROWS} />
        </CurrentPageProvider>
      </PanelProvider>
    </KitProvider>
  );
  await act(async () => {
    await new Promise((r) => {
      setTimeout(r, 5);
    });
  });
  return container;
};

afterEach(() => {
  at.firstHeldByOthers = [];
  cleanup();
});

describe('a vault the service sent no record of', () => {
  it('is listed by its name or its number, never by its address, with no date made up for it', async () => {
    const c = await drawn();
    const titles = [...c.querySelectorAll('[data-slot=stat-tile-title]')].map((e) => e.textContent);
    /* RED WHEN: a vault the service hides is left out, or named by the address only the chain gave. */
    expect(titles).toEqual([`Treasury${ENGLISH['vaults.pending']}`, `Vault 2${ENGLISH['vaults.pending']}`, 'Vault 3']);
    for (const vault of [ADOPTED, HIDDEN, RETIRED]) expect(c.textContent).not.toContain(vault.slice(0, 8));
    /* RED WHEN: a vault with no date is given one. */
    expect(c.textContent).not.toMatch(/Invalid|1970|Created/u);
  });

  it('is finished from its row where the company holds it, and a retired one only says what it is', async () => {
    const c = await drawn();
    const rows = [...c.querySelectorAll('[data-pending-vault]')];
    expect(rows.map((r) => r.getAttribute('data-pending-vault'))).toEqual([ADOPTED, HIDDEN]);
    /* RED WHEN: the row does not say why, or offers no way to have the vault recorded. */
    expect(rows.every((r) => r.textContent?.includes(ENGLISH['vaults.standing.noRecord'] ?? 'missing'))).toBe(true);
    expect(rows.every((r) => r.querySelector('[data-action=finish-start]') !== null)).toBe(true);
    /* RED WHEN: a retired vault, which may still hold money, is dropped, or offered to be set up again. */
    const tile = c.querySelector(`[data-slot=stat-tile][data-vault="${RETIRED}"]`)!;
    expect(tile.querySelector('[data-pending]')).toBeNull();
    /* RED WHEN: a retired vault is said to take money in or pay it out, or is told by our records rather than as retired. */
    expect(tile.querySelector('[data-standing]')!.textContent).toBe(ENGLISH['vaults.standing.retired']);
    expect(tile.querySelector('[data-retired-may-hold]')).not.toBeNull();
  });

  it('one other keys held first is listed as one the company cannot use, with nothing to finish', async () => {
    at.firstHeldByOthers = [HIDDEN];
    const c = await drawn();
    const row = c.querySelector(`[data-pending-vault="${HIDDEN}"]`)!;
    /* RED WHEN: a vault the wallet always refuses to set up is offered to be finished. */
    expect(row.querySelector('[data-action=finish-start]')).toBeNull();
    expect(row.textContent).toContain(ENGLISH['vaults.standing.notTheCompanys']);
    expect(c.querySelector(`[data-vault="${HIDDEN}"] [data-pending]`)?.getAttribute('data-does')).toBe('explain');
    expect(c.querySelector(`[data-pending-vault="${ADOPTED}"] [data-action=finish-start]`)).not.toBeNull();
  });
});
