// @vitest-environment jsdom
import type * as Identity from 'midnight-identity';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cleanup, fireEvent, render, waitFor, within } from '../testing/render.js';

/* Adding a device, end to end: two screens stand for two machines and exchange what the protocol sends, through the
 * real pairing library. Only the passkey ceremony is stood in for. */

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));

vi.mock('midnight-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof Identity>();
  return {
    ...actual,
    verifyRegistration: vi.fn(),
    verifyAssertion: vi.fn(),
    /* Watched, since what matters is when the call happens: one that sealed early and showed it late would look the
     * same. */
    sealKeys: vi.fn(actual.sealKeys)
  };
});

import { sealKeys, verifyRegistration } from 'midnight-identity';
import { createPasskey } from 'midnight-identity/browser';
import { askToPair } from 'midnight-identity/devices/pairing';
import { newSecret } from 'midnight-identity/keys/derivation';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import type { Passkey } from 'midnight-identity/passkey/verify';
import { fingerprintOf } from 'midnight-identity/recovery/pieces';
import { walletIdOf } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { heldWallets, openWalletId } from '../accounts/wallets-held.js';
import { App } from '../app.js';
import { SessionProvider, useSession } from '../session.js';
import { aFreshBrowser, aWalletHere, secretOf } from '../testing/wallets-here.js';
import { OfferDevice } from './add-device.js';
import { ReceiveDevice } from './receive-device.js';

let browser: TestBrowser;

const mockCreatePasskey = vi.mocked(createPasskey);
const mockVerifyRegistration = vi.mocked(verifyRegistration);
const spySealKeys = vi.mocked(sealKeys);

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
  credentialId: 'cred-paired',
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
      <span data-testid="phase">{session.phase.name}</span>
      <span data-testid="secret-fp">
        {session.phase.name === 'unlocked' ? toBase64Url(fingerprintOf(session.phase.secret)) : ''}
      </span>
    </div>
  );
}

type Scope = ReturnType<typeof within>;

/** Render both machines. Each gets its own DOM subtree; localStorage — the
 * "browser" — is the NEW machine's, which is the side that lands anything. */
function mountBoth(secretA: Uint8Array): { O: Scope; R: Scope } {
  const offer = render(<OfferDevice secret={secretA} />);
  const receive = render(
    <SessionProvider>
      <ReceiveDevice />
      <Probe />
    </SessionProvider>
  );
  return { O: within(offer.container as HTMLElement), R: within(receive.container as HTMLElement) };
}

/** Read a payload off one machine's screen and enter it on the other — the
 * typed path, exactly what a person with no camera does. */
function carry(from: Scope, testId: string, to: Scope, label: string, action: string): string {
  const payload = from.getByTestId(testId).textContent ?? '';
  expect(payload).not.toBe('');
  fireEvent.change(to.getByLabelText(label), { target: { value: payload } });
  fireEvent.click(to.getByText(action));
  return payload;
}

/** Drives both sides to their digits. `mangle` turns the number a person carries by eye into what they type. */
function runToDigits(
  O: Scope,
  R: Scope,
  mangle?: (digits: string) => string
): {
  offerDigits: string;
  receiveDigits: string;
  crossed: string[];
} {
  const crossed: string[] = [];
  fireEvent.click(R.getByText('Show a code to scan'));
  crossed.push(carry(R, 'receive-code', O, 'The code the new machine shows', 'Use this code'));
  crossed.push(carry(O, 'offer-commitment', R, "The other machine's commitment", 'Use it'));
  crossed.push(carry(R, 'receive-nonce', O, "The new machine's answer", 'Use this answer'));
  crossed.push(carry(O, 'offer-reveal', R, 'What the other machine reveals', 'Check it'));
  const offerDigits = O.getByTestId('offer-digits').textContent ?? '';
  /* The receiving machine does not show its own number until the other's has been typed. */
  expect(R.queryByTestId('receive-digits')).toBeNull();
  fireEvent.change(R.getByLabelText('The number the other machine shows'), {
    target: { value: (mangle ?? ((d: string) => d))(offerDigits) }
  });
  fireEvent.click(R.getByText(/I typed it — show this machine/));
  return {
    offerDigits,
    receiveDigits: R.getByTestId('receive-digits').textContent ?? '',
    crossed
  };
}

beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  browser = await aFreshBrowser();
});

describe('pairing, end to end across two machines', () => {
  it('both screens compute the SAME two digits, and the number crosses no wire', () => {
    const { O, R } = mountBoth(newSecret());
    const { offerDigits, receiveDigits, crossed } = runToDigits(O, R);

    expect(offerDigits).toMatch(/^\d{2}$/);
    expect(receiveDigits).toBe(offerDigits);
    /* Read off what is drawn: a panel that carried the digits would show up here. */
    const shownPayloads = Array.from(document.querySelectorAll('.qr-text'), (el) => (el.textContent ?? '').trim());
    expect(shownPayloads.length).toBeGreaterThan(0);
    for (const payload of shownPayloads) {
      expect(payload).not.toBe(offerDigits);
      expect(payload).not.toBe(receiveDigits);
      expect(payload.length).toBeGreaterThan(20);
    }
    for (const payload of crossed) {
      expect(payload).not.toBe(offerDigits);
      expect(payload.length).toBeGreaterThan(20);
    }
    /* Nothing has been sealed: the person has not said that the digits match. */
    expect(spySealKeys).not.toHaveBeenCalled();
    expect(O.queryByTestId('offer-sealed')).toBeNull();
  });

  it('the wallet crosses only after the person confirms, and lands as THE account', async () => {
    const secretA = newSecret();
    mockCreatePasskey.mockResolvedValue(registrationFixture);
    mockVerifyRegistration.mockResolvedValue(passkeyFixture('cred-paired'));
    const { O, R } = mountBoth(secretA);
    runToDigits(O, R);

    /* The old machine seals ONLY from the match button. */
    expect(spySealKeys).not.toHaveBeenCalled();
    fireEvent.click(O.getByText('They match — send the wallet'));
    expect(spySealKeys).toHaveBeenCalledTimes(1);
    const sealed = O.getByTestId('offer-sealed').textContent ?? '';
    expect(sealed).not.toBe('');

    /* The number was already carried by eye (inside runToDigits — the rule makes
     * it the first act); now the sealed wallet crosses by scan. */
    fireEvent.change(R.getByLabelText('The sealed wallet from the other machine'), {
      target: { value: sealed }
    });
    fireEvent.click(R.getByText('Use it'));
    fireEvent.click(R.getByText('Open the wallet on this machine'));

    await waitFor(() => expect(R.getByTestId('phase').textContent).toBe('unlocked'));
    /* THE account: the identity on the new machine derives from the same
     * secret the old machine holds. */
    expect(R.getByTestId('secret-fp').textContent).toBe(toBase64Url(fingerprintOf(secretA)));
    expect(
      walletStore()
        .passkeysOf(openWalletId())
        .map((p) => p.credentialId)
    ).toEqual(['cred-paired']);
    /* Two facts on the landing screen, both true. */
    expect(R.getByText(/The wallet is on this machine\./)).toBeTruthy();
    expect(R.getByText(/A new passkey opens it here\./)).toBeTruthy();

    /* RED WHEN: a pairing leaves anything of itself where a page can read it. */
    expect(localStorage.length).toBe(0);
    expect((await browser.factory.databases()).map(({ name }) => name).sort()).toEqual([
      'midnight-wallet',
      'midnight-wallet-cache'
    ]);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).toBe('');
    expect(window.name).toBe('');
  });

  it('a WRONG number typed on the new machine is refused in the library’s words — nothing lands', async () => {
    const secretA = newSecret();
    const { O, R } = mountBoth(secretA);
    const wrong = (digits: string): string => String((Number(digits) + 1) % 100).padStart(2, '0');
    runToDigits(O, R, wrong);
    fireEvent.click(O.getByText('They match — send the wallet'));
    const sealed = O.getByTestId('offer-sealed').textContent ?? '';
    fireEvent.change(R.getByLabelText('The sealed wallet from the other machine'), {
      target: { value: sealed }
    });
    fireEvent.click(R.getByText('Use it'));
    fireEvent.click(R.getByText('Open the wallet on this machine'));

    expect(R.getByText(/Stop unless the other one shows the same/).textContent ?? '').toMatch(
      /this device is showing \d\d/
    );
    expect(R.getByTestId('phase').textContent).not.toBe('unlocked');
    expect(heldWallets()).toEqual([]);
  });

  it('"they do NOT match" stops the OLD machine cold: nothing sealed, ever', () => {
    const { O, R } = mountBoth(newSecret());
    runToDigits(O, R);
    fireEvent.click(O.getByText('They do NOT match — stop'));
    expect(O.getByText('Stopped. Nothing was sent.')).toBeTruthy();
    expect(spySealKeys).not.toHaveBeenCalled();
    expect(O.queryByTestId('offer-sealed')).toBeNull();
    /* The way back is a fresh start, not a resume. */
    fireEvent.click(O.getByText('Start again'));
    expect(O.getByText('Add another device.')).toBeTruthy();
  });

  it('"they do NOT match" stops the NEW machine too', () => {
    const { O, R } = mountBoth(newSecret());
    runToDigits(O, R);
    fireEvent.click(R.getByText('They do NOT match — stop'));
    expect(R.getByText('Stopped. Nothing was opened.')).toBeTruthy();
  });

  it('a tampered reveal breaks the commitment and says stop, verbatim', () => {
    const { O, R } = mountBoth(newSecret());
    fireEvent.click(R.getByText('Show a code to scan'));
    carry(R, 'receive-code', O, 'The code the new machine shows', 'Use this code');
    carry(O, 'offer-commitment', R, "The other machine's commitment", 'Use it');
    carry(R, 'receive-nonce', O, "The new machine's answer", 'Use this answer');
    /* The man in the middle reveals his own key instead. */
    const forged = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    fireEvent.change(R.getByLabelText('What the other machine reveals'), {
      target: { value: forged }
    });
    fireEvent.click(R.getByText('Check it'));
    expect(R.getByText(/revealed a different key from the one it committed to/)).toBeTruthy();
    expect(R.queryByTestId('receive-digits')).toBeNull();
  });

  it('an expired code is refused when scanned, in the library’s words', () => {
    const { O } = mountBoth(newSecret());
    const stale = askToPair(Date.now() - 10 * 60 * 1000);
    fireEvent.change(O.getByLabelText('The code the new machine shows'), {
      target: { value: stale.code }
    });
    fireEvent.click(O.getByText('Use this code'));
    expect(O.getByText(/that code has expired/)).toBeTruthy();
  });
});

describe('the route through the REAL App: the completion screen survives the unlock', () => {
  it('landing flips the phase to unlocked, and the route still shows the outcome, not the offer role', async () => {
    /* The landing opens the wallet, and the screen that says how it ended must stay. */
    const secretA = newSecret();
    mockCreatePasskey.mockResolvedValue(registrationFixture);
    mockVerifyRegistration.mockResolvedValue(passkeyFixture('cred-paired'));
    window.location.hash = '#/add-device';
    const app = render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    const R = within(app.container as HTMLElement);
    const offer = render(<OfferDevice secret={secretA} />);
    const O = within(offer.container as HTMLElement);

    runToDigits(O, R);
    fireEvent.click(O.getByText('They match — send the wallet'));
    const sealed = O.getByTestId('offer-sealed').textContent ?? '';
    fireEvent.change(R.getByLabelText('The sealed wallet from the other machine'), {
      target: { value: sealed }
    });
    fireEvent.click(R.getByText('Use it'));
    fireEvent.click(R.getByText('Open the wallet on this machine'));

    expect(await R.findByText(/The wallet is on this machine\./)).toBeTruthy();
    /* NOT the offer role's intro. */
    expect(R.queryByText('Add another device.')).toBeNull();
  });
});

/* The wallet that arrives has a place of its own, so what was here is kept. */
describe('the landing beside what is already here, on the pairing side', () => {
  it('adds the incoming wallet, and the one that was here still opens', async () => {
    const wasHere = newSecret();
    const wasHereSlot = await aWalletHere({ secret: wasHere, passkeys: [] });
    mockCreatePasskey.mockResolvedValue(registrationFixture);
    mockVerifyRegistration.mockResolvedValue(passkeyFixture('cred-paired'));
    const secretA = newSecret();
    const { O, R } = mountBoth(secretA);
    runToDigits(O, R);
    fireEvent.click(O.getByText('They match — send the wallet'));
    const sealed = O.getByTestId('offer-sealed').textContent ?? '';
    fireEvent.change(R.getByLabelText('The sealed wallet from the other machine'), {
      target: { value: sealed }
    });
    fireEvent.click(R.getByText('Use it'));

    /* One press, and the copy names what is here and says it stays — before
     * the ceremony, which is what the change asks for. */
    expect(R.getByText(/This browser already holds one wallet/)).toBeTruthy();
    expect(R.getByText(/Nothing stored here is replaced/)).toBeTruthy();
    expect(R.queryByText('Replace the wallet stored here…')).toBeNull();
    expect(R.queryByText(/destroyed for\s+good/)).toBeNull();

    fireEvent.click(R.getByText('Open the wallet on this machine'));
    await waitFor(() => expect(R.getByTestId('phase').textContent).toBe('unlocked'));
    expect(R.getByTestId('secret-fp').textContent).toBe(toBase64Url(fingerprintOf(secretA)));

    /* TWO WALLETS, and the one that was here is untouched. */
    expect(heldWallets()).toHaveLength(2);
    expect(await secretOf(wasHereSlot)).toEqual(wasHere);
  });
});

describe('the gate can tell your own wallet from a stranger’s', () => {
  it('re-pairing the SAME wallet is named as itself, and says that the old passkeys go', async () => {
    const secretA = newSecret();
    /* The receiving browser already holds the very same wallet. */
    await aWalletHere({ secret: secretA, passkeys: [] });
    mockCreatePasskey.mockResolvedValue(registrationFixture);
    mockVerifyRegistration.mockResolvedValue(passkeyFixture('cred-paired'));
    const { O, R } = mountBoth(secretA);
    runToDigits(O, R);
    fireEvent.click(O.getByText('They match — send the wallet'));
    const sealed = O.getByTestId('offer-sealed').textContent ?? '';
    fireEvent.change(R.getByLabelText('The sealed wallet from the other machine'), {
      target: { value: sealed }
    });
    fireEvent.click(R.getByText('Use it'));

    /* Both secrets are in hand; the gate compares fingerprints and says so. */
    expect(await R.findByText(/This wallet is already here\./)).toBeTruthy();
    expect(R.getByText('Re-seal the wallet on this machine')).toBeTruthy();
    /* The gone-for-good copy is kept for when the fingerprints DIFFER. */
    expect(R.queryByText(/destroyed for\s+good/)).toBeNull();
    expect(R.queryByText('Replace the wallet stored here…')).toBeNull();

    fireEvent.click(R.getByText('Re-seal the wallet on this machine'));
    await waitFor(() => expect(R.getByTestId('phase').textContent).toBe('unlocked'));
    expect(R.getByTestId('secret-fp').textContent).toBe(toBase64Url(fingerprintOf(secretA)));
  });
});

describe('a landing that cannot store says so, and spends nothing at all', () => {
  it('the storage sentence lands on THIS screen, and the second press is not a lie', async () => {
    const secretA = newSecret();
    const { O, R } = mountBoth(secretA);
    runToDigits(O, R);
    fireEvent.click(O.getByText('They match — send the wallet'));
    const sealed = O.getByTestId('offer-sealed').textContent ?? '';
    fireEvent.change(R.getByLabelText('The sealed wallet from the other machine'), {
      target: { value: sealed }
    });
    fireEvent.click(R.getByText('Use it'));

    /* The browser refuses storage AT the landing — a private window, a
     * managed profile, an evicted store. */
    browser.fill('for-good');
    fireEvent.click(R.getByText('Open the wallet on this machine'));
    /* The failure is stated HERE, in storage's own words — never silence,
     * never a phase flip this route would not render. */
    expect(await R.findByText(/browser has no space left/)).toBeTruthy();
    expect(R.getByTestId('phase').textContent).not.toBe('unlocked');

    /* The one-use request was NOT spent: the second press repeats the truth
     * instead of "this pairing has already handed over the keys once". */
    fireEvent.click(R.getByText('Open the wallet on this machine'));
    expect(await R.findByText(/browser has no space left/)).toBeTruthy();
    expect(R.queryByText(/already handed over the keys once/)).toBeNull();

    /* And with storage back, the SAME pairing finishes. */
    browser.fill('freed');
    mockCreatePasskey.mockResolvedValue(registrationFixture);
    mockVerifyRegistration.mockResolvedValue(passkeyFixture('cred-paired'));
    fireEvent.click(R.getByText('Open the wallet on this machine'));
    await waitFor(() => expect(R.getByTestId('phase').textContent).toBe('unlocked'));
    expect(R.getByTestId('secret-fp').textContent).toBe(toBase64Url(fingerprintOf(secretA)));
  });
});

describe('the ceremony after the landing — the rule, on the pairing side', () => {
  it('a cancelled ceremony leaves the wallet LANDED behind the doorway, old record retired', async () => {
    mockCreatePasskey.mockRejectedValue(new Error('the passkey was not created — it was cancelled, or it timed out.'));
    const secretA = newSecret();
    await aWalletHere({ secret: secretA, passkeys: [passkeyFixture('cred-old')] });
    const { O, R } = mountBoth(secretA);
    runToDigits(O, R);
    fireEvent.click(O.getByText('They match — send the wallet'));
    const sealed = O.getByTestId('offer-sealed').textContent ?? '';
    fireEvent.change(R.getByLabelText('The sealed wallet from the other machine'), {
      target: { value: sealed }
    });
    fireEvent.click(R.getByText('Use it'));
    fireEvent.click(R.getByText('Re-seal the wallet on this machine'));

    await waitFor(() => expect(R.getByTestId('phase').textContent).toBe('account-no-passkey'));
    /* Landed, doorway named, failure verbatim, old credential gone. */
    expect(await secretOf(walletIdOf(secretA))).toEqual(secretA);
    expect(walletStore().passkeysOf(openWalletId())).toEqual([]);
    expect(R.getByText(/one step left/)).toBeTruthy();
    expect(R.getByText(/it was cancelled, or it timed out\./)).toBeTruthy();
    expect(R.getByText(/Make a new passkey for this wallet/)).toBeTruthy();
    expect(R.queryByText(/A new passkey opens it here/)).toBeNull();
  });
});
