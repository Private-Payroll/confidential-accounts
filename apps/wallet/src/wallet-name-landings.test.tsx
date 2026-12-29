// @vitest-environment jsdom
// Every way a wallet is sealed here must also settle the name kept beside it.
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cleanup, fireEvent, render, screen, waitFor } from './testing/render.js';

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));

vi.mock('midnight-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof MidnightIdentity>();
  return { ...actual, verifyRegistration: vi.fn(), verifyAssertion: vi.fn() };
});

import type * as MidnightIdentity from 'midnight-identity';
import type { Secret } from 'midnight-identity';
import { verifyRegistration } from 'midnight-identity';
import { createPasskey } from 'midnight-identity/browser';
import { newSecret } from 'midnight-identity/keys/derivation';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import type { Passkey } from 'midnight-identity/passkey/verify';
import type { PieceSet } from 'midnight-identity/recovery/pieces';
import { splitSecret } from 'midnight-identity/recovery/pieces';
import { walletIdOf } from 'midnight-identity/store';

import { walletNameOf } from './accounts/wallet-names.js';
import { heldWallets, openWalletId } from './accounts/wallets-held.js';
import { SessionProvider, useSession } from './session.js';
import { aFreshBrowser, aWalletHere } from './testing/wallets-here.js';

const mockCreatePasskey = vi.mocked(createPasskey);
const mockVerifyRegistration = vi.mocked(verifyRegistration);

const GIVEN = 'Rent money';
const STRANGERS = 'Company';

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

const registrationFixture = {
  credentialId: 'cred-new',
  personHandle: 'cGVyc29uLTE',
  clientDataJSON: new Uint8Array(),
  authenticatorData: new Uint8Array(),
  publicKeySpki: new Uint8Array([1, 2, 3]),
  publicKeyAlgorithm: -7,
  transports: []
};

// One button per piece: two offers in one handler would both read the same state and lose the first.
function Probe({
  name,
  pieces,
  incoming
}: {
  readonly name?: string;
  readonly pieces?: PieceSet;
  readonly incoming?: Secret;
}): ReactNode {
  const session = useSession();
  return (
    <div>
      <div data-testid="phase">{session.phase.name}</div>
      <div data-testid="error">{session.error ?? ''}</div>
      <div data-testid="gathered">{session.recovery === null ? '-' : String(session.recovery.gathered.length)}</div>
      <button
        type="button"
        onClick={() => {
          void session.createAccount(name);
        }}
      >
        create
      </button>
      {(pieces?.pieces ?? []).map((piece, i) => (
        <button
          key={piece.placement.holder}
          type="button"
          onClick={() => {
            session.offerRecoveryPiece(toBase64Url(piece.bytes), piece.placement.holder);
          }}
        >
          {`offer-${i}`}
        </button>
      ))}
      <button
        type="button"
        onClick={() => {
          void session.finishRecovery(name);
        }}
      >
        recover
      </button>
      <button
        type="button"
        onClick={() => {
          if (incoming) void session.finishPairing(incoming, name);
        }}
      >
        pair
      </button>
    </div>
  );
}

const mount = (
  props: {
    readonly name?: string;
    readonly pieces?: PieceSet;
    readonly incoming?: Secret;
  } = {}
): void => {
  render(
    <SessionProvider>
      <Probe {...props} />
    </SessionProvider>
  );
};

const phase = (): string => screen.getByTestId('phase').textContent ?? '';

const emptyBrowser = async (): Promise<void> => {
  cleanup();
  vi.clearAllMocks();
  await aFreshBrowser();
  mockCreatePasskey.mockResolvedValue(registrationFixture);
  mockVerifyRegistration.mockResolvedValue(passkeyFixture('cred-new'));
};

/** A browser that holds a named wallet already, which a landing beside it must not borrow from. */
const besideAStranger = async (): Promise<void> => {
  await emptyBrowser();
  await aWalletHere({ name: STRANGERS });
};

beforeEach(emptyBrowser);

const expectNameLanded = async (): Promise<void> => {
  expect(walletNameOf(openWalletId())).toBe(GIVEN);
};

const expectNoNameBorrowed = (): void => {
  expect(walletNameOf(openWalletId())).toBeNull();
  expect(
    heldWallets()
      .map(({ id }) => walletNameOf(id))
      .filter((name) => name !== null)
  ).toEqual([STRANGERS]);
};

describe('createAccount settles the name record it lands beside', () => {
  it('lands the given name against its own secret, and never inherits a stranger’s', async () => {
    mount({ name: GIVEN });
    fireEvent.click(screen.getByText('create'));
    await waitFor(() => expect(phase()).toBe('unlocked'));
    await expectNameLanded();

    await besideAStranger();
    mount();
    expect(phase()).toBe('locked');
    fireEvent.click(screen.getByText('create'));
    await waitFor(() => expect(phase()).toBe('unlocked'));
    expectNoNameBorrowed();
  });
});

const PLACEMENTS = [
  { label: 'Cloud', holder: 'my cloud' },
  { label: 'Paper', holder: 'the safe' },
  { label: 'Person', holder: 'my sister' }
];

const gatherEnough = async (): Promise<void> => {
  fireEvent.click(screen.getByText('offer-0'));
  await waitFor(() => expect(screen.getByTestId('gathered').textContent).toBe('1'));
  fireEvent.click(screen.getByText('offer-2'));
  await waitFor(() => expect(screen.getByTestId('gathered').textContent).toBe('2'));
};

describe('finishRecovery settles the name record it lands beside', () => {
  it('lands the given name against the REBUILT secret, and never inherits a stranger’s', async () => {
    const secret = newSecret();
    const set = await splitSecret(secret, PLACEMENTS, 2);
    mount({ name: GIVEN, pieces: set });
    await gatherEnough();
    fireEvent.click(screen.getByText('recover'));
    await waitFor(() => expect(phase()).toBe('unlocked'));
    expect(walletNameOf(walletIdOf(secret))).toBe(GIVEN);
    await expectNameLanded();

    await besideAStranger();
    const second = newSecret();
    const secondSet = await splitSecret(second, PLACEMENTS, 2);
    mount({ pieces: secondSet });
    expect(phase()).toBe('locked');
    await gatherEnough();
    fireEvent.click(screen.getByText('recover'));
    await waitFor(() => expect(phase()).toBe('unlocked'));
    expectNoNameBorrowed();
    expect(walletNameOf(walletIdOf(second))).toBeNull();
  });
});

describe('finishPairing settles the name record it lands beside', () => {
  it('lands the given name against the ARRIVED secret, and never inherits a stranger’s', async () => {
    const arrived = newSecret();
    mount({ name: GIVEN, incoming: arrived });
    fireEvent.click(screen.getByText('pair'));
    await waitFor(() => expect(phase()).toBe('unlocked'));
    expect(walletNameOf(walletIdOf(arrived))).toBe(GIVEN);
    await expectNameLanded();

    await besideAStranger();
    const second = newSecret();
    mount({ incoming: second });
    expect(phase()).toBe('locked');
    fireEvent.click(screen.getByText('pair'));
    await waitFor(() => expect(phase()).toBe('unlocked'));
    expectNoNameBorrowed();
    expect(walletNameOf(walletIdOf(second))).toBeNull();
  });
});

describe('a wallet that arrives again', () => {
  it.each([
    [GIVEN, GIVEN],
    [undefined, 'Before']
  ])('typed as %s is called %s', async (typed, called) => {
    const incoming = newSecret();
    const id = await aWalletHere({ secret: incoming, name: 'Before' });
    mount({ incoming, ...(typed === undefined ? {} : { name: typed }) });
    fireEvent.click(screen.getByText('pair'));
    await waitFor(() => expect(phase()).toBe('unlocked'));
    // RED WHEN: the name typed for a wallet that is here already is dropped, or no name typed takes its name away.
    expect(walletNameOf(id)).toBe(called);
  });
});

describe('a wallet that arrives here is asked to be kept', () => {
  const persist = vi.fn(() => Promise.resolve(true));
  beforeEach(() => {
    persist.mockClear();
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { persist, persisted: () => Promise.resolve(false) }
    });
  });

  it('from another device', async () => {
    mount({ incoming: newSecret() });
    fireEvent.click(screen.getByText('pair'));
    await waitFor(() => expect(persist).toHaveBeenCalledTimes(1));
  });

  it('from its pieces', async () => {
    mount({ pieces: await splitSecret(newSecret(), PLACEMENTS, 2) });
    await gatherEnough();
    fireEvent.click(screen.getByText('recover'));
    await waitFor(() => expect(persist).toHaveBeenCalledTimes(1));
  });
});

describe('the enumeration is the claim, so the enumeration is pinned', () => {
  // The source is read as text: a new caller of `landWallet` that forgets the name shows up only here.
  it('has two callers that keep a new wallet, each with its name, and one that keeps a wallet of here again', async () => {
    const fs = await import('node:fs/promises');
    const folder = 'apps/wallet/src/session';
    const files = ['apps/wallet/src/session.tsx', ...(await fs.readdir(folder)).map((name) => `${folder}/${name}`)];
    const source = (await Promise.all(files.map((file) => fs.readFile(file, 'utf8')))).join('\n');
    const calls = source.match(/\.landWallet\(/gu) ?? [];
    const named = source.match(/namedAs\(walletName\)/gu) ?? [];
    const brought = source.match(/await broughtHere\(|broughtHere\(hand/gu) ?? [];
    // One makes a wallet, one keeps what a recovery or a pairing brings, and one keeps a wallet of here again.
    expect([calls.length, named.length, brought.length]).toEqual([3, 2, 2]);
  });
});
