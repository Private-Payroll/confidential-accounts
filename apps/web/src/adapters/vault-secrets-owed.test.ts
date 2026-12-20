// @vitest-environment jsdom
/* The signers page's read on load of which vaults owe a new secret and why, the keyring, the wallet and the vault
 * worker stood in for; a vault whose read failed is named unread, never counted as owing nothing. */
import type * as keyringModule from 'vaults-web-shared/keyring.js';
import type * as serviceTransportModule from 'vaults-web-shared/service-transport.js';
import type * as walletAsksModule from 'vaults-web-shared/wallet-asks.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { toHex } from '../../../../src/core/crypto.js';
import { sealingKeyPairOf } from '../../../../src/midnight/on-chain-seal.js';
import type * as filingJudgeModule from './filing-judge.js';
import { aViewOf } from './page-view.test-support.js';

const LABEL = `co_${'c1'.repeat(32)}`;
const A = 'a1'.repeat(32);
const B = 'b2'.repeat(32);
const ADA = 'ad'.repeat(32);
const CY = 'c1'.repeat(32);
const KEY_OF = (n: number) => toHex(sealingKeyPairOf(new Uint8Array(32).fill(n)).publicKey);
const SET = 'e5'.repeat(32);
const kr = vi.hoisted(() => ({
  user: { id: 'u1' } as { id: string } | null,
  named: { companyLabel: `co_${'c1'.repeat(32)}`, contractAddress: 'c0'.repeat(32) } as unknown,
  adopted: [] as string[],
  wallet: null as Error | null,
  indexer: 'http://indexer-1' as string | null,
  /** Each vault's secret commitment on the network, the account's removal count, and the count when each secret was set. */
  commitment: {} as Record<string, string>,
  removals: 0,
  setAt: {} as Record<string, number>,
  unreadable: new Set<string>(),
  historyAsked: 0,
  resume: null as Error | null,
  offChain: new Set<string>(),
  vaultAsks: 0,
  vaultsFail: false,
  /** Vaults whose state the indexer cannot give: any ask naming one fails. */
  stateUnreadable: new Set<string>(),
  /** The seats the account holds, each seat's published sealing key, and the seats each vault holds a copy for. */
  seats: [] as string[],
  keys: {} as Record<string, string | null>,
  copied: {} as Record<string, readonly string[]>,
  copyUnreadable: new Set<string>(),
  noCopyReader: false
}));
/* The page's own judges and view, kept as one module across each load of the code under test, so a view a test opens is the one it reads. */
vi.mock('./filing-judge.js', async (real) => ({
  ...(await real<typeof filingJudgeModule>())
}));
vi.mock('vaults-web-shared/keyring.js', async (real) => ({
  ...(await real<typeof keyringModule>()),
  currentUser: () => kr.user,
  forgetLocally: () => undefined,
  resumeSession: async () => {
    if (kr.resume !== null) throw kr.resume;
    return null;
  }
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) =>
  (await import('./service-in-memory.test-support.js')).withTheView({
    ...(await real<typeof serviceTransportModule>()),
    api: async (path: string) => (path.endsWith('/directory') ? { filings: [] } : kr.named)
  })
);
vi.mock('vaults-web-shared/wallet-asks.js', async (real) => ({
  ...(await real<typeof walletAsksModule>()),
  holdersFromTheWallet: async () => {
    if (kr.wallet !== null) throw kr.wallet;
    return {
      holders: {
        adoptedVaults: kr.adopted,
        committee: [],
        threshold: 1,
        seats: kr.seats,
        approvals: 1,
        vaultThresholds: [],
        policyBar: null
      },
      indexer: kr.indexer === null ? null : { indexerUri: kr.indexer, indexerWsUri: `${kr.indexer}/ws` }
    };
  }
}));
vi.mock('./vault-builder.js', () => ({
  theVaultBuilder: async () => ({
    vaultsOnChain: async ({ vaults }: { vaults: readonly string[] }) => {
      kr.vaultAsks += 1;
      if (kr.vaultsFail) throw new Error('the indexer did not answer');
      if (vaults.some((v) => kr.stateUnreadable.has(v))) throw new Error("a vault's state could not be read");
      return vaults.map((vault) => ({
        onChain: !kr.offChain.has(vault),
        state: 'st',
        notesFromThisBuild: true,
        everCreated: [],
        nonceCommitment: kr.commitment[vault]
      }));
    },
    chainAtOneBlock: async ({ vault }: { vault: string }) => {
      if (kr.unreadable.has(vault)) throw new Error('the indexer did not answer');
      return { blockHash: 'h', accountState: 'as', vaultState: 'vs', zswapState: 'zs', parameters: 'p' };
    },
    startStanding: async () => ({ standing: { removals: kr.removals } }),
    sealingKeys: async (_state: string, seats: readonly string[]) => seats.map((s) => kr.keys[s] ?? null),
    ...(kr.noCopyReader
      ? {}
      : {
          ownChainCopy: async ({ vault, reader }: { vault: string; reader: string }) => {
            if (kr.copyUnreadable.has(vault)) throw new Error('the indexer did not answer');
            return { commitment: SET, parts: (kr.copied[vault] ?? []).includes(reader) ? ['sealed'] : null };
          }
        }),
    secretSetAt: async ({ vault }: { vault: string }) => {
      kr.historyAsked += 1;
      return kr.setAt[vault]!;
    }
  })
}));

const { vaultSecretsOwed } = await import('./vault-secrets-owed.js');

let indexers = 0;
beforeEach(() => {
  kr.user = { id: 'u1' };
  kr.named = { companyLabel: LABEL, contractAddress: 'c0'.repeat(32) };
  kr.wallet = null;
  /* Each test reads at its own indexer: when a secret was set never changes, so a device keeps it per indexer. */
  indexers += 1;
  kr.indexer = `http://indexer-${indexers}`;
  kr.adopted = [A, B];
  kr.commitment = { [A]: SET, [B]: SET };
  kr.removals = 1;
  kr.setAt = { [A]: 0, [B]: 1 };
  kr.unreadable = new Set();
  kr.historyAsked = 0;
  kr.resume = null;
  kr.offChain = new Set();
  kr.vaultAsks = 0;
  kr.vaultsFail = false;
  kr.stateUnreadable = new Set();
  kr.seats = [];
  kr.keys = {};
  kr.copied = {};
  kr.copyUnreadable = new Set();
  kr.noCopyReader = false;
});

describe('which vaults owe a new secret, as the signers page reads it on load', () => {
  it("names a vault whose secret was set before a signer's removal, and not one set after it", async () => {
    expect(
      await vaultSecretsOwed('u1', aViewOf('c-1')),
      'RED WHEN: after a reload the page does not name a vault a signer who left can still open'
    ).toEqual({ of: 'read', owed: [{ vault: A, why: 'removed-since-it-was-set' }], unread: [] });
    expect(kr.vaultAsks, 'RED WHEN: each vault is read from the network in an ask of its own').toBe(1);
  });

  it('names every vault unread, never owing nothing, when the one read of the vaults fails', async () => {
    kr.vaultsFail = true;
    expect(
      await vaultSecretsOwed('u1', aViewOf('c-1')),
      'RED WHEN: a failed read of the vaults is taken as no vault owing a secret'
    ).toEqual({ of: 'read', owed: [], unread: [A, B] });
  });

  it("reads every other vault when one vault's state cannot be read, and names only that one unread", async () => {
    kr.stateUnreadable = new Set([B]);
    expect(
      await vaultSecretsOwed('u1', aViewOf('c-1')),
      'RED WHEN: one vault that cannot be read leaves every vault unread, so a vault owing a secret goes unnamed'
    ).toEqual({ of: 'read', owed: [{ vault: A, why: 'removed-since-it-was-set' }], unread: [B] });
    expect(kr.vaultAsks, 'RED WHEN: the vaults are read one by one when their one ask answers').toBe(3);
  });

  it('names a vault the network could not be read for as unread, never as owing nothing', async () => {
    kr.unreadable = new Set([A]);
    expect(
      await vaultSecretsOwed('u1', aViewOf('c-1')),
      'RED WHEN: a vault whose read failed is counted as owing nothing'
    ).toEqual({ of: 'read', owed: [], unread: [A] });
  });

  it('says the whole read failed when the wallet does not say which vaults the company holds, or names no indexer', async () => {
    kr.wallet = new Error('the wallet did not answer');
    expect(
      await vaultSecretsOwed('u1', aViewOf('c-1')),
      'RED WHEN: a wallet that did not answer reads as no vault owing anything'
    ).toEqual({ of: 'unread' });
    kr.wallet = null;
    kr.indexer = null;
    expect(await vaultSecretsOwed('u1', aViewOf('c-1'))).toEqual({ of: 'read', owed: [], unread: [A, B] });
  });

  it('says the whole read failed, and never rejects, when the service cannot be asked who is signed in', async () => {
    kr.user = null;
    kr.resume = new TypeError('Failed to parse URL from /api/me');
    expect(
      await vaultSecretsOwed('u1', aViewOf('c-1')),
      "RED WHEN: the page's read on load rejects, unhandled, where the service could not be reached"
    ).toEqual({ of: 'unread' });
  });

  it('names a vault the network does not show yet as unread, never as owing nothing', async () => {
    kr.offChain = new Set([A]);
    expect(
      await vaultSecretsOwed('u1', aViewOf('c-1')),
      'RED WHEN: a vault the chain does not show yet is counted as owing nothing'
    ).toEqual({ of: 'read', owed: [], unread: [A] });
  });

  it('owes nothing for a vault whose secret is not started, and reads no history where the company removed nobody', async () => {
    kr.commitment = { [A]: '00'.repeat(32), [B]: SET };
    kr.removals = 0;
    expect(await vaultSecretsOwed('u1', aViewOf('c-1'))).toEqual({ of: 'read', owed: [], unread: [] });
    expect(
      kr.historyAsked,
      "RED WHEN: every page load reads the network's history of every vault though no signer was ever removed"
    ).toBe(0);
  });

  it('reads nothing for a person who is not signed in, or a company with no account yet', async () => {
    kr.user = null;
    expect(await vaultSecretsOwed('u1', aViewOf('c-1'))).toBeNull();
    kr.user = { id: 'u1' };
    kr.named = { companyLabel: null, contractAddress: null };
    expect(await vaultSecretsOwed('u1', aViewOf('c-1'))).toBeNull();
  });
});

describe('a vault owed a new secret because a signer holds no copy of it on the network', () => {
  beforeEach(() => {
    kr.removals = 0;
    kr.seats = [ADA, CY];
    kr.keys = { [ADA]: KEY_OF(0x0a), [CY]: KEY_OF(0x0c) };
    kr.copied = { [A]: [ADA], [B]: [ADA, CY] };
  });

  it('names a vault where a signer who published a sealing key holds no copy of its secret on the network', async () => {
    expect(
      await vaultSecretsOwed('u1', aViewOf('c-1')),
      'RED WHEN: the page names only vaults owed after a removal, so a signer with no copy on the network goes unnamed'
    ).toEqual({ of: 'read', owed: [{ vault: A, why: 'a-seat-holds-no-copy' }], unread: [] });
  });

  it('passes over a seat that published no sealing key the seal can use', async () => {
    kr.keys = { [ADA]: KEY_OF(0x0a), [CY]: null };
    expect(
      await vaultSecretsOwed('u1', aViewOf('c-1')),
      'RED WHEN: a seat with no usable sealing key makes a vault owe a run that can never seal to it'
    ).toEqual({ of: 'read', owed: [], unread: [] });
  });

  it('names a vault unread, never owing nothing, when its copies on the network cannot be read', async () => {
    kr.copyUnreadable = new Set([A]);
    expect(
      await vaultSecretsOwed('u1', aViewOf('c-1')),
      'RED WHEN: a vault whose copies could not be read is counted as owing nothing'
    ).toEqual({ of: 'read', owed: [], unread: [A] });
    kr.copyUnreadable = new Set();
    kr.noCopyReader = true;
    expect(
      await vaultSecretsOwed('u1', aViewOf('c-1')),
      'RED WHEN: a page that cannot read the copies on the network counts every vault as owing nothing'
    ).toEqual({ of: 'read', owed: [], unread: [A, B] });
  });

  it('names the removal where a signer was removed after the secret was set, even when a signer also holds no copy', async () => {
    kr.removals = 1;
    expect(
      await vaultSecretsOwed('u1', aViewOf('c-1')),
      'RED WHEN: the page names another cause than the removal the wallet answers first'
    ).toEqual({ of: 'read', owed: [{ vault: A, why: 'removed-since-it-was-set' }], unread: [] });
  });
});
