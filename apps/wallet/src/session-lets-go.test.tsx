// @vitest-environment jsdom
/** Leaving an open wallet, however it is left: its root goes from this window and from the store together. */
import type * as Identity from 'midnight-identity';
import { verifyAssertion } from 'midnight-identity';
import { usePasskey } from 'midnight-identity/browser';
import { newSecret } from 'midnight-identity/keys/derivation';
import { WalletKinds } from 'midnight-identity/store';
import { type TestBrowser, testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openWalletId } from './accounts/wallets-held.js';
import { openTheWalletsWorker, theLastHasStopped } from './chain/the-wallets-worker.js';
import { act, cleanup, fireEvent, screen, waitFor } from './testing/render.js';
import { assertionFixture, mountTheSession, shown } from './testing/session-probe.js';
import { aFreshBrowser, anotherTab, aWalletHere, rowEdited } from './testing/wallets-here.js';

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));
vi.mock('midnight-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof Identity>();
  return { ...actual, verifyAssertion: vi.fn() };
});

const letGo = vi.hoisted(() => vi.fn());
vi.mock('./chain/the-wallets-worker.js', () => ({
  openTheWalletsWorker: vi.fn(() => letGo),
  theLastHasStopped: vi.fn(async () => undefined),
  theWalletsWorker: vi.fn()
}));

const reaches = (phase: string): Promise<void> =>
  waitFor(() => {
    expect(shown('phase')).toBe(phase);
  });
/** Whether the store holds the wallet open: only then does it hand over what is sealed. */
const isOpenInTheStore = (id: string): boolean => walletStore().of(id).drawn(WalletKinds.marks) !== null;

let browser: TestBrowser;
beforeEach(async () => {
  cleanup();
  letGo.mockClear();
  browser = await aFreshBrowser();
  vi.mocked(usePasskey).mockResolvedValue(assertionFixture('cred-1'));
  vi.mocked(verifyAssertion).mockImplementation((_a, passkey) =>
    Promise.resolve({ personHandle: 'p', signCount: 1, userVerified: true, backedUpNow: false, passkey })
  );
});

const unlocked = async (secret = newSecret()): Promise<string> => {
  const id = await aWalletHere({ secret });
  mountTheSession();
  fireEvent.click(screen.getByText('unlock'));
  await reaches('unlocked');
  expect(isOpenInTheStore(id)).toBe(true);
  return id;
};

describe('an open wallet that is left', () => {
  it('is closed in the store by a lock', async () => {
    const id = await unlocked();
    fireEvent.click(screen.getByText('lock'));
    await reaches('locked');
    await waitFor(() => expect(isOpenInTheStore(id)).toBe(false));
  });

  it('is let go by its worker with the same press, and closed in the store once that has stopped', async () => {
    const id = await unlocked();
    expect(openTheWalletsWorker).toHaveBeenLastCalledWith(expect.anything(), id);
    let stopped = (): void => undefined;
    vi.mocked(theLastHasStopped).mockReturnValueOnce(
      new Promise((resolve) => {
        stopped = resolve;
      })
    );
    fireEvent.click(screen.getByText('lock'));
    /* RED WHEN: a locked wallet still says yes to a payment, or its worker keeps the money keys. */
    expect(letGo).toHaveBeenCalledOnce();
    await reaches('locked');
    /* RED WHEN: the record of a payment stopped by the lock can no longer be taken back, and stands as on its way. */
    expect(isOpenInTheStore(id)).toBe(true);
    stopped();
    await waitFor(() => expect(isOpenInTheStore(id)).toBe(false));
  });

  it('is open after an unlock that came before its worker had stopped', async () => {
    const id = await unlocked();
    let stopped = (): void => undefined;
    vi.mocked(theLastHasStopped).mockReturnValueOnce(
      new Promise((resolve) => {
        stopped = resolve;
      })
    );
    fireEvent.click(screen.getByText('lock'));
    await reaches('locked');
    fireEvent.click(screen.getByText('unlock'));
    await reaches('unlocked');
    stopped();
    await act(() => Promise.resolve());
    /* RED WHEN: the end of the opening before closes this one, and no payment can be written down. */
    expect(isOpenInTheStore(id)).toBe(true);
  });

  it('is closed in the store when another tab brings it back under the cover', async () => {
    const secret = newSecret();
    const id = await unlocked(secret);
    for (const name of ['wallets', 'records'])
      await browser.raw('midnight-wallet', name, 'readwrite', (rows) => rows.clear());
    await expect(
      walletStore()
        .of(id)
        .read([{ kind: WalletKinds.names }])
    ).rejects.toMatchObject({ code: 'gone' });
    await reaches('gone');
    /* RED WHEN: a wallet whose data was taken from the browser still pays from behind its cover. */
    expect(letGo).toHaveBeenCalledOnce();
    const other = anotherTab(browser);
    await other.landWallet({ root: secret, arrived: 'recovered', passkeys: [testPasskey('cred-1')], seen: [] });
    await reaches('locked');
    // RED WHEN: the screen says locked while the store still holds the root, and what it opened, in memory.
    await waitFor(() => expect(isOpenInTheStore(id)).toBe(false));
  });

  it('is closed in the store when a newer version of the wallet takes the browser over', async () => {
    const id = await unlocked();
    const newer = browser.factory.open('midnight-wallet', 9);
    await new Promise((resolve) => {
      newer.onsuccess = resolve;
    });
    await reaches('closed');
    await waitFor(() => expect(isOpenInTheStore(id)).toBe(false));
  });

  it('is let go at once when it is forgotten, though another tab holds the cache', async () => {
    await aWalletHere({ passkeys: [testPasskey('cred-2')] });
    const id = await unlocked();
    const otherTabLetGo = await browser.stopATab('midnight-wallet-cache', ['checked-heads']);
    const seen: boolean[] = [];
    // What the window does next is filed under the wallet it says is open, with the root that it holds.
    const stop = walletStore().subscribe(() => {
      if (shown('open-id') !== '') seen.push(shown('open-id') === openWalletId());
    });
    fireEvent.click(screen.getByText('forget'));
    await waitFor(() => expect(shown('open-id')).toBe(''), { timeout: 900 });
    stop();
    otherTabLetGo();
    // RED WHEN: the wallet that is forgotten stays on the screen, while another is named as the open one.
    expect(seen).not.toContain(false);
    expect(openWalletId()).not.toBe(id);
    expect(isOpenInTheStore(id)).toBe(false);
  });
});

describe('asking the browser to keep the wallet', () => {
  const asked = vi.fn(() => Promise.resolve(true));
  const agreed = vi.fn(() => Promise.resolve(false));
  beforeEach(() => {
    asked.mockClear();
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { persist: asked, persisted: agreed } });
  });

  it('is done at an unlock, and never again once it has agreed', async () => {
    await unlocked();
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText('lock'));
    await reaches('locked');
    agreed.mockResolvedValue(true);
    fireEvent.click(screen.getByText('unlock'));
    await reaches('unlocked');
    await waitFor(() => expect(agreed).toHaveBeenCalledTimes(2));
    await act(() => Promise.resolve());
    // RED WHEN: a browser that agreed is asked at every unlock.
    expect(asked).toHaveBeenCalledTimes(1);
    agreed.mockResolvedValue(false);
  });

  it('stops no unlock when the browser refuses to answer', async () => {
    const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    asked.mockRejectedValueOnce(new Error('not here'));
    await unlocked();
    await waitFor(() =>
      expect(said).toHaveBeenCalledWith('The browser was not asked to keep this wallet.', expect.anything())
    );
    expect(shown('phase')).toBe('unlocked');
    said.mockRestore();
  });
});

describe('one damaged wallet', () => {
  it('leaves the others here to be opened', async () => {
    const healthy = await aWalletHere({ name: 'Healthy' });
    const damaged = await aWalletHere({ name: 'Damaged' });
    await rowEdited(browser, damaged, { secret: undefined, root: undefined, key: undefined });
    mountTheSession();
    expect([shown('phase'), openWalletId()]).toEqual(['broken', damaged]);
    fireEvent.click(screen.getByText('switch-0'));
    expect([shown('phase'), openWalletId()]).toEqual(['locked', healthy]);
  });

  it('that its passkey picked is the one that starting over forgets, never the wallet looked at before', async () => {
    const chosen = await aWalletHere({ name: 'Chosen', passkeys: [testPasskey('cred-chosen')] });
    const healthy = await aWalletHere({ name: 'Healthy', passkeys: [testPasskey('cred-healthy')] });
    await rowEdited(browser, chosen, { key: undefined });
    mountTheSession();
    expect(openWalletId()).toBe(healthy);
    vi.mocked(usePasskey).mockResolvedValue(assertionFixture('cred-chosen'));
    fireEvent.click(screen.getByText('unlock'));
    await reaches('broken');
    expect(openWalletId()).toBe(chosen);
    fireEvent.click(screen.getByText('forget'));
    // RED WHEN: the window turns only to a wallet that opened, and a whole wallet is forgotten for the one that would not.
    await reaches('locked');
    expect(
      walletStore()
        .wallets()
        .map(({ id }) => id)
    ).toEqual([healthy]);
  });

  it.each([{ key: undefined }, { root: 'nonsense' }])(
    'forgotten in another tab takes its screen with it, so no other wallet is forgotten there',
    async (harm) => {
      const healthy = await aWalletHere({ name: 'Healthy' });
      const chosen = await aWalletHere({ name: 'Chosen', passkeys: [testPasskey('cred-chosen')] });
      await rowEdited(browser, chosen, harm);
      mountTheSession();
      vi.mocked(usePasskey).mockResolvedValue(assertionFixture('cred-chosen'));
      if (shown('phase') === 'locked') fireEvent.click(screen.getByText('unlock'));
      await reaches('broken');
      await anotherTab(browser).forgetWallet(chosen);
      // RED WHEN: the screen for the forgotten wallet stays, over a window that looks at the healthy one.
      await reaches('locked');
      expect(openWalletId()).toBe(healthy);
      expect(walletStore().wallets()).toHaveLength(1);
    }
  );
});
