// @vitest-environment jsdom
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromWords } from 'midnight-identity';
import { OF_THE_BROWSER, WalletKinds } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { useContext } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NETWORK } from '../config.js';
import { renderHook } from '../testing/render.js';
import { aFreshBrowser, loadedAgain } from '../testing/wallets-here.js';
import { liveDoors, SendContext } from './send-context.js';
import { loadTermsSeen, recordTermsSeen } from './terms.js';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

let browser: TestBrowser;
beforeEach(async () => {
  browser = await aFreshBrowser();
});

describe('the terms this browser has shown', () => {
  it('are kept for the network and found again after a reload', async () => {
    expect(loadTermsSeen()).toBeNull();
    await recordTermsSeen({ hash: 'cafe'.repeat(16), url: 'https://terms.example/t' });
    await loadedAgain(browser);
    expect(loadTermsSeen()).toEqual({
      hash: 'cafe'.repeat(16),
      url: 'https://terms.example/t',
      seenAt: expect.any(Number)
    });
    // RED WHEN: the row does not name its network, so one network's terms stand in for another's.
    const row = { kind: WalletKinds.terms, sub: [NETWORK] };
    const [found] = await walletStore().of(OF_THE_BROWSER).read([row]);
    expect(found).toHaveLength(1);
  });

  it('are shown again when the record is damaged, or is of another network', async () => {
    const put = (sub: string, value: unknown) => {
      const row = { kind: WalletKinds.terms, sub: [sub] };
      return walletStore()
        .of(OF_THE_BROWSER)
        .change([row], () => ({ put: [{ ...row, value }], answer: undefined }));
    };
    await put('another', { hash: 'h', url: 'u', seenAt: 1 });
    expect(loadTermsSeen()).toBeNull();
    await put(NETWORK, { hash: 7 });
    expect(loadTermsSeen()).toBeNull();
  });
});

describe('the live doors', () => {
  const ours = identityFromWords(TEST_MNEMONIC);

  it('the wiring a screen gets by default is the live one', () => {
    const wiring = renderHook(() => useContext(SendContext)).result.current;
    expect(wiring.live).not.toBeNull();
    expect(typeof wiring.live?.doorsFor).toBe('function');
    expect(typeof wiring.live?.fetchTerms).toBe('function');
    expect(typeof wiring.rehearsalDoorsFor).toBe('function');
  });

  it('nothing is started for a screen that is only looked at', () => {
    const worker = vi.fn();
    vi.stubGlobal('Worker', worker);
    const way = liveDoors(ours, 2);
    expect(way.account).toBe(2);
    /* RED WHEN: opening the send screen starts the wallet, before anything is pressed. */
    expect(worker).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
