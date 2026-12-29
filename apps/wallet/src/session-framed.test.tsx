// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.payroll.example/"}
import type * as Identity from 'midnight-identity';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { isFields } from './accounts/record-checks.js';
import { cleanup, fireEvent, render, screen, waitFor } from './testing/render.js';

/* THE EMBEDDER IS CONFIGURED BEFORE ANYTHING LOADS, the way a build carries it. */
vi.hoisted(() => {
  process.env['VITE_APP_ORIGIN'] = 'https://app.payroll.example';
});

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

import { verifyAssertion, verifyRegistration } from 'midnight-identity';
import { createPasskey, usePasskey } from 'midnight-identity/browser';
import { newSecret } from 'midnight-identity/keys/derivation';
import type { Passkey } from 'midnight-identity/passkey/verify';

import { SessionProvider, useSession } from './session.js';
import { aFreshBrowser, aWalletHere } from './testing/wallets-here.js';

/** Making a wallet and opening one may run inside the application's frame, since an approval needs them; a new
 * passkey for a stored wallet may not. */

const EMBEDDER = 'https://app.payroll.example';
const passkey = (credentialId: string): Passkey => ({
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
const registration = {
  credentialId: 'cred-1',
  personHandle: 'cGVyc29uLTE',
  clientDataJSON: new Uint8Array(),
  authenticatorData: new Uint8Array(),
  publicKeySpki: new Uint8Array([1, 2, 3]),
  publicKeyAlgorithm: -7,
  transports: []
};

function Probe(): ReactNode {
  const session = useSession();
  return (
    <div>
      <div data-testid="phase">{session.phase.name}</div>
      <button
        type="button"
        onClick={() => {
          void session.createAccount();
        }}
      >
        create
      </button>
      <button
        type="button"
        onClick={() => {
          void session.unlock();
        }}
      >
        unlock
      </button>
      <button
        type="button"
        onClick={() => {
          void session.adoptPasskey();
        }}
      >
        adopt
      </button>
    </div>
  );
}
const phase = (): string => screen.getByTestId('phase').textContent ?? '';
const framedBy = (calls: readonly (readonly unknown[])[]): unknown =>
  calls[0]?.filter(isFields).find((a) => 'challenge' in a)?.['allowFramedBy'];

beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  await aFreshBrowser();
});

describe("passkey ceremonies inside the application's frame", () => {
  it('MAKING A WALLET accepts the embedder as the page around it', async () => {
    vi.mocked(createPasskey).mockResolvedValue(registration);
    vi.mocked(verifyRegistration).mockResolvedValue(passkey('cred-1'));
    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>
    );
    fireEvent.click(screen.getByText('create'));
    await waitFor(() => expect(phase()).toBe('unlocked'));
    expect(framedBy(vi.mocked(verifyRegistration).mock.calls)).toEqual([EMBEDDER]);
  });

  it('UNLOCKING accepts the embedder as the page around it', async () => {
    await aWalletHere({ secret: newSecret(), passkeys: [passkey('cred-1')] });
    vi.mocked(usePasskey).mockResolvedValue({
      credentialId: 'cred-1',
      clientDataJSON: new Uint8Array(),
      authenticatorData: new Uint8Array(),
      signature: new Uint8Array(),
      userHandle: 'cGVyc29uLTE'
    });
    vi.mocked(verifyAssertion).mockResolvedValue({
      personHandle: 'person-1',
      signCount: 1,
      userVerified: true,
      backedUpNow: false,
      passkey: passkey('cred-1')
    });
    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>
    );
    fireEvent.click(screen.getByText('unlock'));
    await waitFor(() => expect(phase()).toBe('unlocked'));
    expect(framedBy(vi.mocked(verifyAssertion).mock.calls)).toEqual([EMBEDDER]);
  });

  it('A NEW PASSKEY FOR A STORED WALLET accepts no page around it', async () => {
    await aWalletHere({ secret: newSecret(), passkeys: [passkey('cred-1')] });
    vi.mocked(createPasskey).mockResolvedValue(registration);
    vi.mocked(verifyRegistration).mockResolvedValue(passkey('cred-2'));
    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>
    );
    fireEvent.click(screen.getByText('adopt'));
    await waitFor(() => expect(vi.mocked(verifyRegistration)).toHaveBeenCalled());
    expect(framedBy(vi.mocked(verifyRegistration).mock.calls) ?? []).toEqual([]);
  });
});
