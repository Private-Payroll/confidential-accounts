/** The company page's own worker, loaded as a browser loads it: it proves nothing and asks nobody for a file. */
import { Transaction } from '@midnightntwrk/ledger-v9';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadDeps } from './vault-worker-deps.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("THE COMPANY PAGE'S OWN WORKER", () => {
  it('refuses to prove, says who does, holds no key, and asks the service for nothing', async () => {
    const asked = vi.fn();
    vi.stubGlobal('fetch', asked);
    const { prove, zkConfig, accountZkConfig } = await loadDeps()();
    /* RED WHEN: the page can still be asked for a proof. */
    await expect(prove(Transaction.fromParts('undeployed'), 'deposit')).rejects.toThrow(
      /This page proves nothing.*nothing was sent/u
    );
    /* RED WHEN: a call built on the page is given a key or a circuit file. */
    for (const files of [zkConfig, accountZkConfig]) {
      await expect(files.getProverKey('payout')).rejects.toThrow(/only verifier keys are held here/u);
      await expect(files.getVerifierKey('payout')).rejects.toThrow(/no checked verifier key is held here/u);
    }
    expect(asked).not.toHaveBeenCalled();
  }, 60_000);
});
