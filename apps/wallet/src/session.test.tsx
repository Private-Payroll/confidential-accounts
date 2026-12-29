// @vitest-environment jsdom
import type * as Identity from 'midnight-identity';
import { verifyAssertion, verifyRegistration } from 'midnight-identity';
import { createPasskey, usePasskey } from 'midnight-identity/browser';
import { newSecret } from 'midnight-identity/keys/derivation';
import { emptyProfile } from 'midnight-identity/profile/model';
import { walletIdOf, WalletKinds } from 'midnight-identity/store';
import { type TestBrowser, testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { nameWallet } from './accounts/wallet-names.js';
import { heldWallets, openWalletId } from './accounts/wallets-held.js';
import { cleanup, fireEvent, screen, waitFor } from './testing/render.js';
import { assertionFixture, mountTheSession, registrationFixture, shown } from './testing/session-probe.js';
import {
  aFreshBrowser,
  aWalletHere,
  loadedAgain,
  rowEdited,
  rowKept,
  rowPut,
  secretOf
} from './testing/wallets-here.js';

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

const DB = 'midnight-wallet';
let browser: TestBrowser;
beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  browser = await aFreshBrowser();
});

const spent = { issue: () => Promise.resolve('Y2hhbGxlbmdl'), take: () => Promise.resolve(false) };

describe('making a wallet', () => {
  it('keeps the secret and the passkey, and opens it', async () => {
    makes('cred-1');
    mountTheSession();
    expect(shown('phase')).toBe('welcome');
    press('create');
    await reaches('unlocked');
    const id = shown('open-id');
    expect(passkeysOf(id)).toEqual(['cred-1']);
    expect(walletIdOf(await secretOf(id))).toBe(id);
    expect(walletStore().wallets()).toMatchObject([{ arrived: 'made' }]);
  });

  it('never shows a wallet that was not kept', async () => {
    makes('cred-1');
    mountTheSession();
    browser.fill('for-good');
    press('create');
    /* RED WHEN: a person is shown a working address whose secret dies with the tab. */
    await says(/no space left/u);
    expect(shown('phase')).toBe('welcome');
    expect(heldWallets()).toEqual([]);
  });

  it('refuses a challenge that is spent, and keeps nothing', async () => {
    makes('cred-1');
    mountTheSession(spent);
    press('create');
    await says(/challenge expired/u);
    expect(mockVerifyRegistration).not.toHaveBeenCalled();
    expect(heldWallets()).toEqual([]);
  });

  it('is no longer offered as the first when a wallet arrives from another tab, which is shown', async () => {
    makes('cred-1');
    mountTheSession();
    const secret = newSecret();
    const id = await aWalletHere({ secret });
    await reaches('locked');
    expect(openWalletId()).toBe(id);
    expect(mockCreatePasskey).not.toHaveBeenCalled();
  });
});

describe('unlocking', () => {
  it('verifies the passkey that answered, and saves what the sign-in changed of it alone', async () => {
    const id = await aWalletHere({ passkeys: [testPasskey('cred-1'), testPasskey('cred-2')] });
    const row = await browser.raw(DB, 'wallets', 'readonly', (s) => s.get(id));
    answers('cred-2');
    mountTheSession();
    press('unlock');
    await reaches('unlocked');
    expect(shown('open-id')).toBe(id);
    expect(mockVerifyAssertion.mock.calls[0]?.[1].credentialId).toBe('cred-2');
    /* RED WHEN: the counter is not saved, and a copied passkey is no longer noticed. */
    await waitFor(() => {
      expect(walletStore().passkeysOf(id)).toMatchObject([{ signCount: 0 }, { signCount: 7, provenBySignIn: true }]);
    });
    /* RED WHEN: an unlock writes the row of the root. */
    expect(await browser.raw(DB, 'wallets', 'readonly', (s) => s.get(id))).toEqual(row);
  });

  it('opens on a browser with no space left', async () => {
    await aWalletHere();
    answers('cred-1');
    mountTheSession();
    browser.fill('for-good');
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    press('unlock');
    await reaches('unlocked');
    await waitFor(() => {
      expect(warned).toHaveBeenCalled();
    });
    expect(shown('phase')).toBe('unlocked');
    warned.mockRestore();
  });

  it('opens with every record of the wallet damaged or gone', async () => {
    const id = await aWalletHere();
    await walletStore().openRoot(id);
    const rows = [WalletKinds.names, WalletKinds.passkeyUse].map((kind) => ({ kind, sub: ['x'], value: 1 }));
    await walletStore()
      .of(id)
      .change(rows, () => ({ put: rows, answer: undefined }));
    for (const key of await browser.raw(DB, 'records', 'readonly', (s) => s.getAllKeys()))
      await browser.raw(DB, 'records', 'readwrite', (s) => s.put('nonsense', key));
    await loadedAgain(browser);
    answers('cred-1');
    mountTheSession();
    press('unlock');
    await reaches('unlocked');
    cleanup();
    await browser.raw(DB, 'records', 'readwrite', (s) => s.clear());
    await loadedAgain(browser);
    mountTheSession();
    press('unlock');
    await reaches('unlocked');
    expect(shown('open-id')).toBe(id);
  });

  it('says a failure where it is pressed, and stays locked', async () => {
    await aWalletHere();
    answers('cred-1');
    mockVerifyAssertion.mockRejectedValue(new Error('the signature did not verify.'));
    mountTheSession();
    press('unlock');
    await says(/did not verify/u);
    expect(shown('phase')).toBe('locked');
  });

  it('refuses a challenge that is spent, before anything is verified', async () => {
    await aWalletHere();
    answers('cred-1');
    mountTheSession(spent);
    press('unlock');
    await says(/challenge expired/u);
    expect(mockVerifyAssertion).not.toHaveBeenCalled();
  });

  it('says that the key is missing, and makes none', async () => {
    const id = await aWalletHere();
    await rowEdited(browser, id, { key: undefined });
    answers('cred-1');
    mountTheSession();
    press('unlock');
    await reaches('broken');
    expect(shown('why')).toBe('unopenable');
    /* RED WHEN: a read makes a key, and what the lost one sealed can never be opened. */
    expect(await browser.raw(DB, 'wallets', 'readonly', (s) => s.get(id))).toMatchObject({ key: undefined });
  });

  it('says of a damaged wallet that it is damaged, as soon as it is read', async () => {
    const id = await aWalletHere();
    await rowEdited(browser, id, { root: 'nonsense' });
    mountTheSession();
    expect(shown('phase')).toBe('broken');
    expect(shown('why')).toBe('damaged');
  });

  it('opens with a good passkey beside one that cannot be read', async () => {
    const id = await aWalletHere();
    await rowEdited(browser, id, { passkeys: [{ credentialId: 5 }, testPasskey('cred-1')] });
    answers('cred-1');
    mountTheSession();
    expect(shown('phase')).toBe('locked');
    press('unlock');
    await reaches('unlocked');
  });
});

describe('a wallet with no usable passkey', () => {
  it('is given one, and is the same wallet', async () => {
    const id = await aWalletHere({ passkeys: [] });
    makes('cred-new');
    mountTheSession();
    expect(shown('phase')).toBe('account-no-passkey');
    press('adopt');
    await reaches('unlocked');
    expect(shown('open-id')).toBe(id);
    expect(passkeysOf(id)).toEqual(['cred-new']);
    expect(mockCreatePasskey.mock.calls[0]?.[0].person.name).toMatch(/new passkey \d{4}-\d{2}-\d{2}$/u);
  });

  it('is told from one whose passkey entry is damaged, and gains one beside it', async () => {
    const id = await aWalletHere();
    await rowEdited(browser, id, { passkeys: ['nonsense'] });
    makes('cred-new');
    mountTheSession();
    expect(shown('phase')).toBe('account-no-passkey');
    press('adopt');
    await reaches('unlocked');
    expect(passkeysOf(id)).toEqual(['cred-new']);
  });

  it('gains one from the locked screen too, where its passkey is no longer offered', async () => {
    const id = await aWalletHere({ passkeys: [testPasskey('cred-gone')] });
    makes('cred-new');
    mountTheSession();
    press('adopt');
    await reaches('unlocked');
    expect(passkeysOf(id)).toEqual(['cred-gone', 'cred-new']);
    expect(mockCreatePasskey.mock.calls[0]?.[0].existing).toEqual(['cred-gone']);
  });

  it('stays as it was when the prompt is cancelled or the challenge is spent', async () => {
    const id = await aWalletHere({ passkeys: [] });
    mockCreatePasskey.mockRejectedValue(new Error('it was cancelled, or it timed out.'));
    mountTheSession();
    press('adopt');
    await says(/cancelled/u);
    expect(shown('phase')).toBe('account-no-passkey');
    cleanup();
    makes('cred-new');
    mountTheSession(spent);
    press('adopt');
    await says(/challenge expired/u);
    expect(passkeysOf(id)).toEqual([]);
  });

  it('that cannot be opened is said to be so, and no passkey is made for it', async () => {
    const id = await aWalletHere({ passkeys: [] });
    await rowEdited(browser, id, { key: undefined });
    mountTheSession();
    await reaches('broken');
    press('adopt');
    await waitFor(() => {
      expect(shown('error')).not.toBe('');
    });
    expect(mockCreatePasskey).not.toHaveBeenCalled();
  });
});

describe('a browser that holds several wallets', () => {
  const madeHere = async (name: string, credentialId: string): Promise<string> => {
    makes(credentialId);
    press('create');
    await reaches('unlocked');
    const id = shown('open-id');
    await nameWallet(id, name);
    return id;
  };
  const locked = async (): Promise<void> => {
    press('lock');
    await reaches('locked');
  };

  it('holds four, and each still opens to its own secret', async () => {
    mountTheSession();
    const ids: string[] = [];
    for (const [i, name] of ['Founder', 'Signer two', 'Signer three', 'Employee'].entries()) {
      ids.push(await madeHere(name, `cred-${i}`));
      await locked();
    }
    expect(new Set(ids).size).toBe(4);
    for (const id of ids) expect(walletIdOf(await secretOf(id))).toBe(id);
    expect(shown('wallets')).toBe('Founder | Signer two | Signer three | Employee*');
  });

  it('locks when the person turns to another, and opens the one whose passkey answers', async () => {
    mountTheSession();
    const founder = await madeHere('Founder', 'cred-founder');
    await locked();
    await madeHere('Employee', 'cred-employee');
    press('switch-0');
    expect(shown('phase')).toBe('locked');
    expect(shown('open-id')).toBe('');
    expect(shown('wallets')).toBe('Founder* | Employee');
    press('switch-1');
    answers('cred-founder');
    press('unlock');
    await reaches('unlocked');
    expect(shown('open-id')).toBe(founder);
    expect(shown('wallets')).toBe('Founder* | Employee');
  });

  it('says what is here when a passkey opens none of them', async () => {
    mountTheSession();
    await madeHere('Founder', 'cred-founder');
    await locked();
    answers('cred-from-elsewhere');
    press('unlock');
    await says(/does not open any wallet in this browser.*Founder.*recovery pieces/u);
    expect(mockVerifyAssertion).not.toHaveBeenCalled();
    expect(shown('phase')).toBe('locked');
  });

  it('opens, on the next load, at the wallet that was open last', async () => {
    mountTheSession();
    await madeHere('Founder', 'cred-founder');
    await locked();
    const employee = await madeHere('Employee', 'cred-employee');
    cleanup();
    await loadedAgain(browser);
    mountTheSession();
    expect(shown('phase')).toBe('locked');
    expect(openWalletId()).toBe(employee);
  });

  it('forgets one, its saved details with it, and leaves the other as it was', async () => {
    mountTheSession();
    const founder = await madeHere('Founder', 'cred-founder');
    await locked();
    const employee = await madeHere('Employee', 'cred-employee');
    await walletStore().openRoot(founder);
    for (const id of [founder, employee]) await rowPut(id, WalletKinds.profile, emptyProfile(1));
    press('forget');
    await waitFor(() => {
      expect(shown('wallets')).toBe('Founder*');
    });
    const records = await browser.raw('midnight-wallet', 'records', 'readonly', (rows) => rows.getAllKeys());
    /* RED WHEN: a row of the wallet that was forgotten stays, or one of the other wallet goes with it. */
    expect(JSON.stringify(records)).not.toContain(employee);
    expect(await rowKept(founder, WalletKinds.profile)).toEqual(emptyProfile(1));
    expect(walletIdOf(await secretOf(founder))).toBe(founder);
    expect(passkeysOf(founder)).toEqual(['cred-founder']);
    await expect(secretOf(employee)).rejects.toMatchObject({ code: 'gone' });
  });
});
