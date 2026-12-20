// @vitest-environment jsdom
import type * as KeyringModule from 'vaults-web-shared/keyring.js';
import type * as RecoveryWindowHereModule from 'vaults-web-shared/recovery-window-here.js';
import type * as ServiceTransportModule from 'vaults-web-shared/service-transport.js';
import type * as WalletAsksModule from 'vaults-web-shared/wallet-asks.js';
import { describe, expect, it, vi } from 'vitest';

import type { Hex } from '../../../../src/core/crypto.js';
import type * as FilingJudgeModule from './filing-judge.js';
import { aViewOf } from './page-view.test-support.js';
import type * as VaultPrivateMoneyModule from './vault-private-money.js';

const LABEL = `co_${'c1'.repeat(32)}`;
/* The recovery window's read on the page: the shared reader, which the wallet also calls, is handed the company's records
   through the opening's view and nothing else; the keyring, the seat and the reader are stood in for. */
const COMPANY = 'c-1';
const kr = vi.hoisted(() => ({
  named: { companyLabel: `co_${'c1'.repeat(32)}`, contractAddress: 'c0'.repeat(32) } as unknown,
  seat: null as unknown,
  reach: null as RecoveryWindowHereModule.WindowReach | null
}));
/* The page's own judges and view, kept as one module across each load of the code under test, so a view a test opens is the one it reads. */
vi.mock('./filing-judge.js', async (real) => ({
  ...(await real<typeof FilingJudgeModule>())
}));
vi.mock('vaults-web-shared/keyring.js', async (real) => ({
  ...(await real<typeof KeyringModule>()),
  currentUser: () => ({ id: 'u1' }),
  forgetLocally: () => undefined,
  resumeSession: async () => null
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) =>
  (await import('./service-in-memory.test-support.js')).withTheView({
    ...(await real<typeof ServiceTransportModule>()),
    api: async (path: string) => (path.endsWith('/directory') ? { filings: [] } : kr.named)
  })
);
/* Who holds the company, as the person's wallet reads it for the view's first read. */
vi.mock('vaults-web-shared/wallet-asks.js', async (real) => ({
  ...(await real<typeof WalletAsksModule>()),
  holdersFromTheWallet: async () => ({
    holders: {
      committee: [],
      threshold: 1,
      seats: [],
      approvals: 1,
      adoptedVaults: [],
      vaultThresholds: [],
      policyBar: null
    },
    indexer: null
  })
}));
vi.mock('./vault-private-money.js', async (real) => ({
  ...(await real<typeof VaultPrivateMoneyModule>()),
  seatAndRecordsHere: async () => kr.seat
}));
vi.mock('vaults-web-shared/recovery-window-here.js', async (real) => ({
  ...(await real<typeof RecoveryWindowHereModule>()),
  recoveryWindowHere: async (reach: RecoveryWindowHereModule.WindowReach) => {
    kr.reach = reach;
    return { inForce: { seconds: 600 }, waiting: null };
  }
}));

async function load() {
  vi.resetModules();
  vi.stubEnv('VITE_WALLET_ORIGIN', 'http://wallet.localhost:5180');
  return import('./recovery-window.js');
}

const key = (n: number): Hex => n.toString(16).padStart(64, '0') as Hex;
const HERE = {
  leaf: '01'.padEnd(64, '0'),
  company: LABEL,
  account: 'c0'.repeat(32),
  viewingKey: {},
  opened: { signers: [] },
  mine: { signerId: 'x', wrappingSecret: key(9) },
  directory: async () => ({ dir: { seats: [] } })
};

describe("the company's records the recovery window is read from", () => {
  /* RED WHEN: the shared reader the wallet also calls is handed a way to the company's records around the opening's view, so its read is not the one the check before a write compares. */
  it("are read through the opening's view, and the reader is handed no other way to the service", async () => {
    kr.seat = HERE;
    const { readRecoveryWindow, WINDOW_READ } = await load();
    const view = aViewOf(COMPANY);
    expect(await readRecoveryWindow('u1', view)).toEqual({ of: WINDOW_READ.read, inForce: 600, waiting: null });
    const reach = kr.reach!;
    expect(Object.keys(reach)).not.toContain('api');
    expect(Object.keys(reach)).not.toContain('send');
    const before = view.counts()['records'] ?? 0;
    await reach.records([{ kind: 'policy', id: 'recovery-window' }]);
    expect((view.counts()['records'] ?? 0) - before).toBe(1);
  });
});
