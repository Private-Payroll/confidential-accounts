// @vitest-environment jsdom
import type * as Identity from 'midnight-identity';
import { verifyAssertion, verifyRegistration } from 'midnight-identity';
import { createPasskey, usePasskey } from 'midnight-identity/browser';
import { newSecret } from 'midnight-identity/keys/derivation';
import { WalletKinds } from 'midnight-identity/store';
import { type TestBrowser, testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { openTheStore } from 'vaults-web-shared/the-wallets-store.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { act, cleanup, fireEvent, screen, waitFor } from './testing/render.js';
import {
  assertionFixture,
  mountTheSession,
  registrationFixture,
  shown,
  untilThePressEnds
} from './testing/session-probe.js';
import { aFreshBrowser, aWalletHere } from './testing/wallets-here.js';

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));
vi.mock('midnight-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof Identity>();
  return { ...actual, verifyRegistration: vi.fn(), verifyAssertion: vi.fn() };
});

const mockCreatePasskey = vi.mocked(createPasskey);
const mockUsePasskey = vi.mocked(usePasskey);
const mockVerifyRegistration = vi.mocked(verifyRegistration);
const mockVerifyAssertion = vi.mocked(verifyAssertion);

/** The next passkey made is this one. */
const makes = (credentialId: string): void => {
  mockCreatePasskey.mockResolvedValue({ ...registrationFixture, credentialId });
  mockVerifyRegistration.mockResolvedValue(testPasskey(credentialId));
};
/** The person answers with this passkey, whose counter moves to 7. */
const answers = (credentialId: string): void => {
  mockUsePasskey.mockResolvedValue(assertionFixture(credentialId));
  mockVerifyAssertion.mockImplementation((_assertion, passkey) => {
    const moved = { ...passkey, signCount: 7, provenBySignIn: true };
    return Promise.resolve({ personHandle: 'p', signCount: 7, userVerified: true, backedUpNow: false, passkey: moved });
  });
};
const press = (name: string): void => {
  fireEvent.click(screen.getByText(name));
};
const reaches = (phase: string): Promise<void> =>
  waitFor(() => {
    expect(shown('phase')).toBe(phase);
  });
const says = (what: RegExp): Promise<void> =>
  waitFor(() => {
    expect(shown('error')).toMatch(what);
  });
const passkeysOf = (id: string) =>
  walletStore()
    .passkeysOf(id)
    .map((p) => p.credentialId);

let browser: TestBrowser;
beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  browser = await aFreshBrowser();
});

const { names, sends } = WalletKinds;
/** Another tab of the wallet over the same browser, past this window. */
const anotherTab = () => browser.tab();
const unlockedHere = async (secret = newSecret()): Promise<string> => {
  const id = await aWalletHere({ secret });
  answers('cred-1');
  mountTheSession();
  press('unlock');
  await reaches('unlocked');
  return id;
};

describe('two tabs', () => {
  it('that make a first wallet at once keep one, and the other is told and shown it', async () => {
    makes('cred-mine');
    mountTheSession();
    /* The other tab's wallet lands while this one's prompt is open. */
    mockVerifyRegistration.mockImplementation(async () => {
      const other = anotherTab();
      await other.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('theirs')], seen: [] });
      // This tab knows of it by the time the prompt answers: what counts is what was here at the press.
      await waitFor(() => expect(walletStore().wallets()).toHaveLength(1));
      return testPasskey('cred-mine');
    });
    press('create');
    await says(/added to this browser meanwhile/u);
    /* RED WHEN: a second first wallet is kept, or its words and address are shown though it was not. */
    await reaches('locked');
    expect(walletStore().wallets()).toHaveLength(1);
    expect(shown('open-id')).toBe('');
  });

  it('where one forgets the wallet, the other lets go of its root at once and says so', async () => {
    const id = await unlockedHere();
    await anotherTab().forgetWallet(id);
    await reaches('welcome');
    expect(shown('open-id')).toBe('');
    expect(shown('error')).toMatch(/forgotten in another tab/u);
  });

  it('where one forgets the wallet and has it back at once, the other still lets go of its root', async () => {
    const secret = newSecret();
    const id = await unlockedHere(secret);
    const other = anotherTab();
    await other.forgetWallet(id);
    await other.landWallet({ root: secret, arrived: 'recovered', passkeys: [testPasskey('cred-2')], seen: [] });
    /* RED WHEN: the forget is read off the screen's last drawing, which it can be over before. */
    await reaches('locked');
    expect(shown('open-id')).toBe('');
  });
});

describe('an open wallet that is no longer in the browser', () => {
  let openId = '';
  const cleared = {
    'the data cleared': () => browser.clearSiteData(),
    'the database deleted': () => {
      browser.factory.deleteDatabase('midnight-wallet');
      return Promise.resolve();
    },
    'the data cleared before this tab is told': async () => {
      await browser.raw('midnight-wallet', 'wallets', 'readwrite', (s) => s.clear());
      await browser.raw('midnight-wallet', 'records', 'readwrite', (s) => s.clear());
      await walletStore()
        .of(openId)
        .read([{ kind: names }])
        .catch(() => undefined);
    }
  };
  const aSendUnderWay = async (id: string): Promise<void> => {
    const row = { kind: sends, sub: ['tx'], value: 'on its way', until: Date.now() + 1 };
    await walletStore()
      .of(id)
      .change([row], () => ({ put: [row], answer: undefined }));
  };

  it.each(Object.entries(cleared))('is covered, and kept again once a passkey is proved: %s', async (_how, clear) => {
    openId = await unlockedHere();
    await aSendUnderWay(openId);
    await clear();
    await reaches('gone');
    expect(shown('proved')).toBe('false');

    /* RED WHEN: somebody who clears the data can keep the wallet with no passkey of it. */
    press('keep');
    await untilThePressEnds();
    expect(shown('phase')).toBe('gone');
    expect(walletStore().standing().gone).toEqual([openId]);
    answers('cred-of-somebody-else');
    press('prove');
    await says(/does not open this wallet/u);
    expect(shown('proved')).toBe('false');
    press('lock');
    expect(shown('phase')).toBe('gone');

    answers('cred-1');
    press('prove');
    await waitFor(() => {
      expect(shown('proved')).toBe('true');
    });
    expect(mockUsePasskey.mock.lastCall?.[0]).toMatchObject({ allow: ['cred-1'] });
    press('keep');
    await reaches('unlocked');
    expect(shown('open-id')).toBe(openId);
    expect(mockCreatePasskey).not.toHaveBeenCalled();
    const later = anotherTab();
    await later.openRoot(openId);
    expect(later.passkeysOf(openId)).toMatchObject([{ credentialId: 'cred-1', signCount: 7 }]);
    expect(later.of(openId).drawn(sends)).toMatchObject([{ value: 'on its way' }]);
  });

  it('offers no passkey where the tab holds none', async () => {
    makes('cred-1');
    await aWalletHere({ passkeys: [] });
    mountTheSession();
    press('adopt');
    await reaches('unlocked');
    const id = shown('open-id');
    /* Another tab's recovery takes the passkeys away before the data is cleared. */
    const other = anotherTab();
    await other.landWallet({
      root: await other.openRoot(id),
      arrived: 'recovered',
      passkeys: [],
      seen: [id]
    });
    await waitFor(() => {
      expect(passkeysOf(id)).toEqual([]);
    });
    await browser.clearSiteData();
    await reaches('gone');
    press('prove');
    await untilThePressEnds();
    /* RED WHEN: the browser asks for a passkey that no answer of could be checked. */
    expect(mockUsePasskey).not.toHaveBeenCalled();
    expect(shown('proved')).toBe('false');
  });
});

describe('the start', () => {
  it('says the wallets are being read, and ends in the wallet', async () => {
    await aWalletHere();
    openTheStore(() => browser.factory);
    mountTheSession();
    expect(shown('phase')).toBe('opening');
    await reaches('locked');
  });

  it('ends within five seconds in why not, and goes on when the other tab lets go', async () => {
    await aWalletHere();
    const letGo = await browser.stopATab('midnight-wallet', ['wallets', 'records']);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    openTheStore(() => browser.factory);
    mountTheSession();
    expect(shown('phase')).toBe('opening');
    await act(() => vi.advanceTimersByTimeAsync(5000));
    vi.useRealTimers();
    await reaches('closed');
    expect(shown('why')).toBe('held-up');
    letGo();
    press('again');
    await reaches('locked');
  });

  it('says that the browser refused, or that a newer version was here', async () => {
    openTheStore(() => {
      throw new DOMException('', 'SecurityError');
    });
    mountTheSession();
    await reaches('closed');
    expect(shown('why')).toBe('refused');
    cleanup();
    await new Promise((resolve) => {
      browser.factory.open('midnight-wallet', 9).onsuccess = resolve;
    });
    openTheStore(() => browser.factory);
    mountTheSession();
    await reaches('closed');
    expect(shown('why')).toBe('newer');
  });
});
