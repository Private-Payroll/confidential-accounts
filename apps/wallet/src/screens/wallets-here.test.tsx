// @vitest-environment jsdom
import type * as Identity from 'midnight-identity';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { theElement } from '../testing/found.js';
import { cleanup, fireEvent, render, screen, waitFor, within } from '../testing/render.js';
import { verifiedAs } from '../testing/session-probe.js';

/* The locked screen's list: one press on a wallet opens it, and a control looks like one with no pointer on it. */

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

import { verifyAssertion } from 'midnight-identity';
import { usePasskey } from 'midnight-identity/browser';
import { newSecret } from 'midnight-identity/keys/derivation';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import type { Passkey } from 'midnight-identity/passkey/verify';
import { fingerprintOf } from 'midnight-identity/recovery/pieces';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { openWalletId } from '../accounts/wallets-held.js';
import { SessionProvider, useSession } from '../session.js';
import { aFreshBrowser, aWalletHere } from '../testing/wallets-here.js';
import { Unlock } from './unlock.js';

const mockUsePasskey = vi.mocked(usePasskey);
const mockVerifyAssertion = vi.mocked(verifyAssertion);

const passkeyFixture = (credentialId: string): Passkey => ({
  credentialId,
  personHandle: 'person-1',
  publicKeySpki: new Uint8Array([1, 2, 3]),
  algorithm: -7,
  signCount: 0,
  provenBySignIn: false,
  rpId: 'localhost',
  syncsToACloud: false,
  backedUpNow: false,
  transports: []
});

const assertionFixture = (credentialId: string) => ({
  credentialId,
  clientDataJSON: new Uint8Array(),
  authenticatorData: new Uint8Array(),
  signature: new Uint8Array(),
  userHandle: 'cGVyc29uLTE'
});

/** Keeps a wallet, locked; without a passkey, it is one whose passkey went missing. */
const putWallet = async (
  name: string,
  credentialId: string,
  withPasskey = true
): Promise<{ id: string; secret: Uint8Array }> => {
  const secret = newSecret();
  const id = await aWalletHere({ secret, passkeys: withPasskey ? [passkeyFixture(credentialId)] : [], name });
  return { id, secret };
};

function PhaseProbe(): ReactNode {
  const session = useSession();
  return (
    <>
      <div data-testid="phase">{session.phase.name}</div>
      <div data-testid="secret-fp">
        {session.phase.name === 'unlocked' ? toBase64Url(fingerprintOf(session.phase.secret)) : ''}
      </div>
    </>
  );
}

const mount = (): void => {
  render(
    <SessionProvider>
      <Unlock />
      <PhaseProbe />
    </SessionProvider>
  );
};

/** The rows alone: the wallet this window looks at is printed above them too. */
const list = (): HTMLElement => theElement('[data-wallets-here]', HTMLElement);

const phase = (): string => screen.getByTestId('phase').textContent ?? '';

beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  await aFreshBrowser();
});

describe('pressing a wallet in the list OPENS it, in one press', () => {
  /** RED WHEN: a press on a row only turns to that wallet, and asks for no passkey. */
  it('the press reaches the ONE ceremony — usePasskey is called, not merely switchTo', async () => {
    const founder = await putWallet('Founder', 'cred-founder');
    await putWallet('Employee', 'cred-employee');
    /* the wallet kept last is the one this window turned to, so this window is
     * pointing at Employee — Founder is the row a person would press. */
    expect(openWalletId()).not.toBe(founder.id);

    mockUsePasskey.mockResolvedValue(assertionFixture('cred-founder'));
    mockVerifyAssertion.mockImplementation((_a, passkey) => Promise.resolve(verifiedAs(passkey)));

    mount();
    expect(phase()).toBe('locked');
    fireEvent.click(within(list()).getByText('Founder'));

    /* HALF ONE — the switch. */
    expect(openWalletId()).toBe(founder.id);
    /* Awaited: a challenge is issued before the prompt. */
    await waitFor(() => expect(mockUsePasskey).toHaveBeenCalledTimes(1));

    /* The secret that is open, not what is stored: a new secret would pass for the old one there. */
    await waitFor(() => expect(phase()).toBe('unlocked'));
    expect(screen.getByTestId('secret-fp').textContent).toBe(toBase64Url(fingerprintOf(founder.secret)));
  });

  it('the row of the wallet ALREADY selected is pressable, and opens it too', async () => {
    await putWallet('Founder', 'cred-founder');
    const employee = await putWallet('Employee', 'cred-employee');
    expect(openWalletId()).toBe(employee.id);

    mockUsePasskey.mockResolvedValue(assertionFixture('cred-employee'));
    mockVerifyAssertion.mockImplementation((_a, passkey) => Promise.resolve(verifiedAs(passkey)));

    mount();
    fireEvent.click(within(list()).getByText('Employee'));
    await waitFor(() => expect(mockUsePasskey).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(phase()).toBe('unlocked'));
    expect(screen.getByTestId('secret-fp').textContent).toBe(toBase64Url(fingerprintOf(employee.secret)));
  });

  /** A wallet with no passkey has a screen of its own, and a prompt there could not be answered. */
  it('a wallet with no credential on record is SWITCHED to and NOT prompted for', async () => {
    const stranded = await putWallet('Old laptop wallet', 'unused', false);
    await putWallet('Employee', 'cred-employee');

    mount();
    fireEvent.click(within(list()).getByText('Old laptop wallet'));

    expect(openWalletId()).toBe(stranded.id);
    expect(phase()).toBe('account-no-passkey');
    /* Awaited long enough for a ceremony to have begun, and counted, so a late one shows. */
    await waitFor(() => expect(phase()).toBe('account-no-passkey'));
    expect(mockUsePasskey).not.toHaveBeenCalled();
  });

  /** The passkey the person picks decides which wallet opens, whichever row was pressed. */
  it('the credential the person picks still decides, even when a row started it', async () => {
    const founder = await putWallet('Founder', 'cred-founder');
    await putWallet('Employee', 'cred-employee');

    /* The row pressed is Founder; the chooser hands back EMPLOYEE's. */
    mockUsePasskey.mockResolvedValue(assertionFixture('cred-employee'));
    mockVerifyAssertion.mockImplementation((_a, passkey) => Promise.resolve(verifiedAs(passkey)));

    mount();
    fireEvent.click(within(list()).getByText('Founder'));
    await waitFor(() => expect(phase()).toBe('unlocked'));

    expect(screen.getByTestId('secret-fp').textContent).not.toBe(toBase64Url(fingerprintOf(founder.secret)));
    expect(openWalletId()).not.toBe(founder.id);
  });
});

describe('a wallet pressed in the list is the only one the browser is asked about', () => {
  /** The press said which wallet, so the browser offers that wallet's passkeys alone. */
  it("a row press offers ONLY that wallet's passkeys to the browser", async () => {
    const founder = await putWallet('Founder', 'cred-founder');
    await putWallet('Employee', 'cred-employee');
    await walletStore().keepPasskey(founder.id, passkeyFixture('cred-founder-phone'));
    expect(openWalletId()).not.toBe(founder.id);

    mockUsePasskey.mockResolvedValue(assertionFixture('cred-founder'));
    mockVerifyAssertion.mockImplementation((_a, passkey) => Promise.resolve(verifiedAs(passkey)));

    mount();
    fireEvent.click(within(list()).getByText('Founder'));
    await waitFor(() => expect(mockUsePasskey).toHaveBeenCalledTimes(1));
    const offered = mockUsePasskey.mock.calls[0]?.[0].allow;
    expect(offered).toBeDefined();
    expect([...(offered ?? [])].sort()).toEqual(['cred-founder', 'cred-founder-phone']);
    expect(offered).not.toContain('cred-employee');
    await waitFor(() => expect(phase()).toBe('unlocked'));
    expect(screen.getByTestId('secret-fp').textContent).toBe(toBase64Url(fingerprintOf(founder.secret)));
  });

  it('the unlock button, where nobody has said which wallet, still offers every passkey', async () => {
    await putWallet('Founder', 'cred-founder');
    await putWallet('Employee', 'cred-employee');

    mockUsePasskey.mockResolvedValue(assertionFixture('cred-employee'));
    mockVerifyAssertion.mockImplementation((_a, passkey) => Promise.resolve(verifiedAs(passkey)));

    mount();
    fireEvent.click(screen.getByText('Unlock with your passkey'));
    await waitFor(() => expect(mockUsePasskey).toHaveBeenCalledTimes(1));
    expect(mockUsePasskey.mock.calls).toHaveLength(1);
    expect(mockUsePasskey.mock.calls[0]?.[0].allow).toBeUndefined();
    await waitFor(() => expect(phase()).toBe('unlocked'));
  });
});
