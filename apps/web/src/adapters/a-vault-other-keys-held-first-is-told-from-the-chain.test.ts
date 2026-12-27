import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as FilingJudge from './filing-judge.js';

/* Whether keys other than the company's held a vault first, as this person's own wallet's indexer shows its deploy. */

const ACCOUNT = 'c0'.repeat(32);
const VAULT = 'de'.repeat(32);
const INDEXER = { indexerUri: 'https://i.example', indexerWsUri: 'wss://i.example' };
const at = vi.hoisted(() => ({
  indexer: null as unknown,
  onChain: true,
  refusal: null as string | null,
  asked: [] as unknown[],
  fails: false
}));
vi.mock('./filing-judge.js', async (real) => ({
  ...(await real<typeof FilingJudge>()),
  sealedIn: async () => ({ contractAddress: ACCOUNT }),
  walletIndexerIn: async () => at.indexer,
  vaultOnChainIn: async () => ({ onChain: at.onChain })
}));
vi.mock('./vault-builder.js', () => ({
  theVaultBuilder: async () => ({
    vaultAsDeployed: async (asked: unknown) => {
      at.asked.push(asked);
      if (at.fails) throw new Error('the indexer did not answer');
      return { refusal: at.refusal };
    }
  })
}));
const { firstHeldByOthers } = await import('./company-vaults-read.js');

/* The page's view as this read uses it: a layer that builds what it is asked. */
const theView: FilingJudge.PageView = standIn<FilingJudge.PageView>({ layer: async (_name, build) => build(theView) });

afterEach(() => {
  Object.assign(at, { indexer: null, onChain: true, refusal: null, asked: [], fails: false });
});

describe('A VAULT OTHER KEYS HELD FIRST IS TOLD FROM THE CHAIN, NEVER BY OUR SERVICE', () => {
  it('is one whose deploy the chain shows was not held by the super admins of its time', async () => {
    at.indexer = INDEXER;
    at.refusal = 'this is not a vault this company can use';
    expect(await firstHeldByOthers(theView, VAULT.toUpperCase())).toBe(true);
    /* RED WHEN: a vault older than a change of super admins is judged by those the company has now. */
    expect(at.asked).toEqual([{ vault: VAULT, account: ACCOUNT, holders: 'at-its-deploy', indexer: INDEXER }]);
    at.refusal = null;
    expect(await firstHeldByOthers(theView, VAULT)).toBe(false);
  });

  it('is never one that is not on the chain yet, or whose deploy was not read', async () => {
    at.refusal = 'this is not a vault this company can use yet';
    expect(await firstHeldByOthers(theView, VAULT)).toBe(false);
    at.indexer = INDEXER;
    at.onChain = false;
    /* RED WHEN: an indexer a block behind makes a new vault read as one the company can never use. */
    expect(await firstHeldByOthers(theView, VAULT)).toBe(false);
    at.onChain = true;
    at.fails = true;
    /* RED WHEN: a read that failed takes a vault's Finish away. */
    expect(await firstHeldByOthers(theView, VAULT)).toBe(false);
  });
});
