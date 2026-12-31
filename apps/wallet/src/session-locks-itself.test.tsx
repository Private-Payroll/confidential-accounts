// @vitest-environment jsdom
/** The five minutes after which an open wallet locks itself, and what a lock never drops. */
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import type { ReactNode } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { nameWallet } from './accounts/wallet-names.js';
import { LockingSoon } from './components/locking-soon.js';
import { Locking } from './screens/locking.js';
import { useSession } from './session.js';
import { anOpenSession, reachesPhase } from './testing/open-session.js';
import { act, cleanup, fireEvent, screen } from './testing/render.js';
import { aFreshBrowser } from './testing/wallets-here.js';

const MINUTE = 60_000;
const pressed = vi.fn();

/** A control of the open wallet, which must not be reached by the touch that finds the wallet past its time. */
function Screens(): ReactNode {
  const { phase } = useSession();
  return (
    <>
      <LockingSoon />
      {phase.name === 'locking' && <Locking />}
      {phase.name === 'unlocked' && (
        <button type="button" onClick={pressed} onPointerDown={pressed} onKeyDown={pressed}>
          Send
        </button>
      )}
    </>
  );
}
const open = () => anOpenSession({ screens: <Screens /> });

let browser: Awaited<ReturnType<typeof aFreshBrowser>>;
beforeEach(async () => {
  pressed.mockClear();
  /* The store's own waits run as they are; only the clock and the looks at it are the test's. */
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  browser = await aFreshBrowser();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const passes = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};
/** The machine sleeps: the clock goes on and no timer runs. */
const sleeps = (ms: number): void => {
  vi.setSystemTime(Date.now() + ms);
};
const locksSoon = (): boolean => document.querySelector('[data-locking-soon]') !== null;

describe('an open wallet nobody uses', () => {
  it('says so in its last minute, then locks itself and says that it did', async () => {
    const { now } = await open();
    passes(4 * MINUTE - 10_000);
    expect(locksSoon()).toBe(false);
    /* RED WHEN: the line comes with the place it is said in, which a screen reader then does not speak. */
    const spoken = screen.getByRole('status');
    expect(spoken.textContent).toBe('');
    passes(10_000);
    expect(spoken.textContent).toContain('Your wallet locks in 1 minute.');
    expect(now().phase.name).toBe('unlocked');
    passes(MINUTE);
    /* RED WHEN: a wallet left open is there for whoever comes by. */
    expect(now().phase.name).toBe('locking');
    await reachesPhase(now, 'locked');
    expect(now().phase).toMatchObject({ itself: true });
    expect(locksSoon()).toBe(false);
  });

  it('stays open on the press that says so, and on any touch or key', async () => {
    const { now } = await open();
    passes(4 * MINUTE);
    fireEvent.click(screen.getByText('Stay open'));
    expect(locksSoon()).toBe(false);
    passes(4 * MINUTE);
    fireEvent.keyDown(document.body, { key: 'a' });
    passes(4 * MINUTE);
    fireEvent.wheel(document.body);
    passes(4 * MINUTE);
    expect(now().phase.name).toBe('unlocked');
    passes(MINUTE);
    expect(now().phase.name).toBe('locking');
  });

  it.each([
    ['a finger that scrolls', () => fireEvent.touchMove(document.body)],
    ['an edit made with no key, as a menu or a voice makes it', () => fireEvent.input(document.body)]
  ])('stays open on %s', async (_, uses) => {
    const { now } = await open();
    passes(4 * MINUTE);
    uses();
    passes(2 * MINUTE);
    /* RED WHEN: somebody who reads or dictates is taken for nobody, and their wallet locks under them. */
    expect(now().phase.name).toBe('unlocked');
  });

  it.each([
    ['pointerdown', () => fireEvent.pointerDown(screen.getByText('Send'))],
    ['a key', () => fireEvent.keyDown(screen.getByText('Send'), { key: 'Enter' })],
    ['a click', () => fireEvent.click(screen.getByText('Send'))]
  ])('locks at the first touch after the machine slept, which presses nothing: %s', async (_, touch) => {
    const { now } = await open();
    sleeps(60 * MINUTE);
    touch();
    /* RED WHEN: the touch that wakes a laptop keeps its wallet open, or sends with it. */
    expect(now().phase.name).toBe('locking');
    expect(pressed).not.toHaveBeenCalled();
    expect(screen.queryByText('Send')).toBeNull();
  });

  it.each([
    ['the window comes to the front', () => fireEvent.focus(window)],
    ['the page comes back from where the browser kept it', () => fireEvent(window, new Event('pageshow'))],
    ['the tab is turned to', () => fireEvent(document, new Event('visibilitychange'))]
  ])('locks when %s after that time, and is not kept open by it before', async (_, turnTo) => {
    const { now } = await open();
    passes(4 * MINUTE + 30_000);
    turnTo();
    expect(now().phase.name).toBe('unlocked');
    sleeps(31_000);
    turnTo();
    expect(now().phase.name).toBe('locking');
  });

  it('locks when the clock is set back, and not for the small steps a clock is corrected by', async () => {
    const { now } = await open();
    sleeps(-30_000);
    passes(10_000);
    expect(now().phase.name).toBe('unlocked');
    sleeps(-5 * MINUTE);
    passes(10_000);
    /* RED WHEN: a clock set back keeps a wallet open for as long as it was set back by. */
    expect(now().phase.name).toBe('locking');
  });

  it('says nothing of the time when the person locked it', async () => {
    const { now } = await open();
    act(() => now().lock());
    await reachesPhase(now, 'locked');
    expect(now().phase).not.toHaveProperty('itself');
  });
});

describe('work under way', () => {
  it.each([
    ['ends', (end: () => void) => end()],
    ['fails', (_: () => void, fail: () => void) => fail()]
  ])('holds the wallet open however long it takes, and five minutes more once it %s', async (_how, over) => {
    const { now } = await open();
    let end = (): void => undefined;
    let fail = (): void => undefined;
    const work = new Promise<void>((resolve, reject) => {
      end = resolve;
      fail = () => reject(new Error('stopped'));
    });
    const held = now()
      .idle.whileWorking(work)
      .catch(() => undefined);
    passes(90 * MINUTE);
    expect(now().phase.name).toBe('unlocked');
    expect(locksSoon()).toBe(false);
    await act(async () => {
      over(end, fail);
      await held;
    });
    passes(5 * MINUTE - 10_000);
    expect(now().phase.name).toBe('unlocked');
    passes(10_000);
    /* RED WHEN: work that ended holds the wallet open for good. */
    expect(now().phase.name).toBe('locking');
  });

  it('of one sitting does not hold the next one open', async () => {
    const { now } = await open();
    void now().idle.whileWorking(new Promise(() => undefined));
    act(() => now().lock());
    await reachesPhase(now, 'locked');
    await act(() => now().unlock());
    await reachesPhase(now, 'unlocked');
    passes(5 * MINUTE);
    expect(now().phase.name).toBe('locking');
  });
});

describe('a lock', () => {
  /** Taken from under the tab with nothing told to it. */
  const rowTaken = async (): Promise<void> => {
    for (const store of ['wallets', 'records'])
      await browser.raw('midnight-wallet', store, 'readwrite', (rows) => rows.clear());
  };
  const rowSpoiled = async (id: string): Promise<void> => {
    const row = await browser.raw<object>('midnight-wallet', 'wallets', 'readonly', (rows) => rows.get(id));
    await browser.raw('midnight-wallet', 'wallets', 'readwrite', (rows) => rows.put({ ...row, key: undefined }, id));
  };

  it.each([
    ['is gone', rowTaken],
    ['no longer opens', rowSpoiled]
  ])('of a wallet whose stored copy %s keeps the root, and gives it back after its passkey', async (_, harm) => {
    const { now, walletId } = await open();
    await harm(walletId);
    expect(now().phase.name).toBe('unlocked');
    passes(5 * MINUTE);
    /* RED WHEN: the lock drops the last copy of a wallet. */
    await reachesPhase(now, 'gone');
    await act(() => now().keepHereAgain());
    expect(now().phase.name).toBe('gone');
    await act(() => now().proveItIsYou());
    expect(now().phase).toMatchObject({ name: 'gone', proved: true });
    passes(5 * MINUTE);
    /* RED WHEN: a cover the person opened and left stays open to whoever comes by. */
    expect(now().phase).toMatchObject({ name: 'gone', proved: false });
    await act(() => now().proveItIsYou());
    await act(() => now().keepHereAgain());
    await reachesPhase(now, 'unlocked');
    act(() => now().lock());
    await reachesPhase(now, 'locked');
    await act(() => now().unlock());
    await reachesPhase(now, 'unlocked');
  });

  it.each([
    ['nothing left in it', { v: 1 }],
    ['an empty list of passkeys', { v: 1, passkeys: [] }]
  ])('of a wallet whose row has %s, seen by the tab before it, gives it back with its passkey', async (_, row) => {
    const { now, walletId } = await open();
    await browser.raw('midnight-wallet', 'wallets', 'readwrite', (rows) => rows.put(row, walletId));
    await act(() => nameWallet(walletId, 'Rent'));
    act(() => now().lock());
    await reachesPhase(now, 'gone');
    await act(() => now().proveItIsYou());
    /* RED WHEN: the cover asks for a passkey that the tab has forgotten, and the last copy goes with the tab. */
    expect(now().phase).toMatchObject({ proved: true });
    await act(() => now().keepHereAgain());
    await reachesPhase(now, 'unlocked');
    act(() => now().lock());
    /* RED WHEN: a wallet kept again "with the same passkeys" has none, and is locked for good. */
    await reachesPhase(now, 'locked');
    await act(() => now().unlock());
    await reachesPhase(now, 'unlocked');
  });

  it('of a wallet whose list of passkeys alone was spoiled does not leave it with none', async () => {
    const { now, walletId } = await open();
    const row = await browser.raw<object>('midnight-wallet', 'wallets', 'readonly', (rows) => rows.get(walletId));
    await browser.raw('midnight-wallet', 'wallets', 'readwrite', (rows) => rows.put({ ...row, passkeys: 5 }, walletId));
    act(() => now().lock());
    /* RED WHEN: the tab lets go of the only passkeys known for a wallet that it could still have kept. */
    await reachesPhase(now, 'gone');
    await act(() => now().proveItIsYou());
    await act(() => now().keepHereAgain());
    act(() => now().lock());
    await reachesPhase(now, 'locked');
  });

  it('of a wallet whose passkey in use can no longer be read keeps it, though the row names another', async () => {
    const other = testPasskey('cred-0');
    const { now, walletId } = await anOpenSession({ screens: <Screens />, others: [other] });
    const row = await browser.raw<object>('midnight-wallet', 'wallets', 'readonly', (rows) => rows.get(walletId));
    const passkeys = [other, { credentialId: 5 }];
    await browser.raw('midnight-wallet', 'wallets', 'readwrite', (rows) => rows.put({ ...row, passkeys }, walletId));
    act(() => now().lock());
    /* RED WHEN: the only passkey the person still has is forgotten, for one that opens nothing any more. */
    await reachesPhase(now, 'gone');
    await act(() => now().proveItIsYou());
    await act(() => now().keepHereAgain());
    act(() => now().lock());
    await reachesPhase(now, 'locked');
    expect(
      walletStore()
        .passkeysOf(walletId)
        .map((p) => p.credentialId)
        .sort()
    ).toEqual(['cred-0', 'cred-1']);
  });

  it('keeps the last copy when the wallet is then updated in another tab', async () => {
    const { now, walletId } = await open();
    await rowSpoiled(walletId);
    act(() => now().lock());
    await reachesPhase(now, 'gone');
    const updated = browser.factory.open('midnight-wallet', 9);
    await act(
      () =>
        new Promise<void>((resolve) => {
          updated.onsuccess = () => resolve();
        })
    );
    await vi.waitFor(() => expect(walletStore().standing().state).toBe('closed'));
    await act(() => new Promise<void>((resolve) => void setTimeout(resolve, 50)));
    /* RED WHEN: a cover that asked not to be closed drops the wallet by itself. */
    expect(now().phase).toMatchObject({ name: 'gone', wontOpen: true });
  });

  it('of a wallet that a newer version wrote lets go of the root, and says to reload', async () => {
    const { now, walletId } = await open();
    const row = await browser.raw<object>('midnight-wallet', 'wallets', 'readonly', (rows) => rows.get(walletId));
    await browser.raw('midnight-wallet', 'wallets', 'readwrite', (rows) => rows.put({ ...row, v: 99 }, walletId));
    act(() => now().lock());
    /* RED WHEN: the keys stay in memory behind a cover that never ends. */
    await reachesPhase(now, 'closed');
    await act(() => new Promise<void>((resolve) => void setTimeout(resolve, 50)));
    expect(now().phase).toEqual({ name: 'closed', code: 'newer' });
  });

  it('that comes while the wallet is being kept again leaves it locked, not open to an empty room', async () => {
    const { now } = await open();
    await rowTaken();
    act(() => now().lock());
    await reachesPhase(now, 'gone');
    await act(() => now().proveItIsYou());
    let landed = (): void => undefined;
    const land = walletStore().landWallet.bind(walletStore());
    vi.spyOn(walletStore(), 'landWallet').mockImplementationOnce(async (landing) => {
      await new Promise<void>((resolve) => {
        landed = resolve;
      });
      return land(landing);
    });
    const keeping = now().keepHereAgain();
    passes(5 * MINUTE);
    expect(now().phase).toMatchObject({ name: 'gone', proved: false });
    landed();
    await act(() => keeping);
    /* RED WHEN: a wallet opens by itself after its five minutes, with nobody there. */
    await reachesPhase(now, 'locked');
  });

  it('stays covered while another tab holds the records, and looks again until they are read', async () => {
    const { now } = await open();
    const letGo = await browser.stopATab('midnight-wallet', ['wallets', 'records']);
    const read = vi.spyOn(walletStore(), 'openRoot');
    act(() => now().lock());
    await vi.waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(1), 8_000);
    expect(now().phase.name).toBe('locking');
    /* RED WHEN: a person before a cover that does not end is told nothing. */
    expect(screen.getByText(/Another tab of your wallet may be holding its records/u)).toBeTruthy();
    letGo();
    await reachesPhase(now, 'locked');
  }, 15_000);
});

describe('pieces gathered to bring a wallet back', () => {
  it('are dropped after five minutes without a touch, and the screen says to start again', async () => {
    const { newSecret, splitSecret, toBase64Url } = await import('midnight-identity');
    const { now } = await open();
    const { pieces } = await splitSecret(
      newSecret(),
      [
        { label: 'Bank', holder: 'bank' },
        { label: 'Sister', holder: 'sister' }
      ],
      2
    );
    act(() => now().lock());
    await reachesPhase(now, 'locked');
    act(() => void now().offerRecoveryPiece(toBase64Url(pieces[0]?.bytes ?? new Uint8Array()), 'bank'));
    expect(now().recovery?.gathered).toHaveLength(1);
    passes(5 * MINUTE);
    /* RED WHEN: pieces that rebuild a wallet wait in an empty room for whoever sits down. */
    expect(now().recovery).toBeNull();
    expect(now().error).toMatch(/Nothing was kept/u);
  });
});
