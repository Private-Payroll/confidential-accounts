// @vitest-environment jsdom
/** Adding a device: two screens stand for two machines and exchange what they show, through the real pairing library. */
import type * as Identity from 'midnight-identity';
import { sealKeys } from 'midnight-identity';
import { askToPair } from 'midnight-identity/devices/pairing';
import { newSecret } from 'midnight-identity/keys/derivation';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import { walletIdOf } from 'midnight-identity/store';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { heldWallets } from '../accounts/wallets-held.js';
import { App } from '../app.js';
import type { Session } from '../session.js';
import { SessionProvider } from '../session.js';
import { aPasskeyThatAnswers, type PasskeyThatAnswers, promptClosed } from '../testing/a-passkey-that-answers.js';
import { asksWith, InASession, usedPasskey } from '../testing/in-a-session.js';
import { aSession, reachesPhase, until } from '../testing/open-session.js';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '../testing/render.js';
import { aFreshBrowser, aWalletHere, secretOf } from '../testing/wallets-here.js';
import { OfferDevice } from './add-device.js';
import { ReceiveDevice } from './receive-device.js';

/* Watched, since what matters is when the wallet is sealed: sealed early and shown late looks the same. */
vi.mock('midnight-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof Identity>();
  return { ...actual, sealKeys: vi.fn(actual.sealKeys) };
});
const seals = vi.mocked(sealKeys);

let browser: Awaited<ReturnType<typeof aFreshBrowser>>;
let authenticator: PasskeyThatAnswers;
beforeEach(async () => {
  browser = await aFreshBrowser();
  vi.stubGlobal('PublicKeyCredential', class {});
  authenticator = await aPasskeyThatAnswers();
  seals.mockClear();
});
afterEach(() => {
  cleanup();
  window.location.hash = '';
  vi.unstubAllGlobals();
});

type Machine = ReturnType<typeof within>;
const OPEN = 'Open the wallet on this machine';
const SEND = 'They match: send the wallet';

function theOldMachine(secret: Uint8Array, askAgain: Session['askAgain'] = () => Promise.resolve(usedPasskey())) {
  const drawn = render(
    <InASession askAgain={askAgain}>
      <OfferDevice secret={secret} />
    </InASession>
  );
  return within(drawn.container);
}
/** Both machines; the browser's store is the new one's, the only one that keeps anything. */
function bothMachines(secret: Uint8Array, askAgain?: Session['askAgain']) {
  const old = theOldMachine(secret, askAgain);
  const now = aSession(<ReceiveDevice />);
  const last = document.body.lastElementChild;
  if (!(last instanceof HTMLElement)) throw new Error('the new machine was not drawn');
  return { old, fresh: within(last), now };
}
/** Reads what one machine shows and types it into the other, as somebody with no camera does. */
function carry(from: Machine, shown: string, to: Machine, label: string, action: string): string {
  const payload = from.getByTestId(shown).textContent ?? '';
  expect(payload).not.toBe('');
  fireEvent.change(to.getByLabelText(label), { target: { value: payload } });
  fireEvent.click(to.getByText(action));
  return payload;
}
/** Brings both machines to their numbers; `mistyped` turns the number a person reads into the one they type. */
function toTheNumbers(old: Machine, fresh: Machine, mistyped = (digits: string): string => digits) {
  fireEvent.click(fresh.getByText('Show a code to scan'));
  const crossed = [
    carry(fresh, 'receive-code', old, 'The code the new machine shows', 'Use this code'),
    carry(old, 'offer-commitment', fresh, "The other machine's commitment", 'Use it'),
    carry(fresh, 'receive-nonce', old, "The new machine's answer", 'Use this answer'),
    carry(old, 'offer-reveal', fresh, 'What the other machine reveals', 'Check it')
  ];
  const shown = old.getByTestId('offer-digits').textContent ?? '';
  /* The new machine does not show its own number until the other's has been typed. */
  expect(fresh.queryByTestId('receive-digits')).toBeNull();
  fireEvent.change(fresh.getByLabelText('The number the other machine shows'), { target: { value: mistyped(shown) } });
  fireEvent.click(fresh.getByText(/I typed it/));
  return { shown, computed: fresh.getByTestId('receive-digits').textContent ?? '', crossed };
}
/** Sends the sealed wallet over. */
async function sendsItOver(old: Machine, fresh: Machine): Promise<void> {
  fireEvent.click(old.getByText(SEND));
  await old.findByTestId('offer-sealed');
  carry(old, 'offer-sealed', fresh, 'The sealed wallet from the other machine', 'Use it');
}
const passkeysOf = (id: string) =>
  walletStore()
    .passkeysOf(id)
    .map(({ credentialId }) => credentialId);

describe('the numbers', () => {
  it('are the same on both screens, and are in nothing that crosses', () => {
    const { old, fresh } = bothMachines(newSecret());
    const { shown, computed, crossed } = toTheNumbers(old, fresh);
    expect(shown).toMatch(/^\d{2}$/);
    expect(computed).toBe(shown);
    const drawn = Array.from(document.querySelectorAll('.qr-text'), (el) => (el.textContent ?? '').trim());
    expect(drawn.length).toBeGreaterThan(0);
    expect([...drawn, ...crossed].every((payload) => payload.length > 20)).toBe(true);
    expect(seals).not.toHaveBeenCalled();
    expect(old.queryByTestId('offer-sealed')).toBeNull();
  });

  it('that differ stop either machine, and nothing is sent', () => {
    const { old, fresh } = bothMachines(newSecret());
    toTheNumbers(old, fresh);
    fireEvent.click(old.getByText('They do NOT match: stop'));
    fireEvent.click(fresh.getByText('They do NOT match: stop'));
    expect(old.getByText('Stopped. Nothing was sent.')).toBeTruthy();
    expect(fresh.getByText('Stopped. Nothing was opened.')).toBeTruthy();
    expect(seals).not.toHaveBeenCalled();
    fireEvent.click(old.getByText('Start again'));
    expect(old.getByText('Add another device.')).toBeTruthy();
  });

  it('typed wrongly open nothing', async () => {
    const { old, fresh, now } = bothMachines(newSecret());
    toTheNumbers(old, fresh, (digits) => String((Number(digits) + 1) % 100).padStart(2, '0'));
    await sendsItOver(old, fresh);
    fireEvent.click(fresh.getByText(OPEN));
    expect(fresh.getByText(/Stop unless the other one shows the same/)).toBeTruthy();
    expect([now().phase.name, heldWallets()]).toEqual(['welcome', []]);
    expect(authenticator.makes).not.toHaveBeenCalled();
  });
});

describe('what a machine is shown', () => {
  it('is refused when it is another key than the one committed to', () => {
    const { old, fresh } = bothMachines(newSecret());
    fireEvent.click(fresh.getByText('Show a code to scan'));
    carry(fresh, 'receive-code', old, 'The code the new machine shows', 'Use this code');
    carry(old, 'offer-commitment', fresh, "The other machine's commitment", 'Use it');
    carry(fresh, 'receive-nonce', old, "The new machine's answer", 'Use this answer');
    const forged = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    fireEvent.change(fresh.getByLabelText('What the other machine reveals'), { target: { value: forged } });
    fireEvent.click(fresh.getByText('Check it'));
    expect(fresh.getByText(/revealed a different key from the one it committed to/)).toBeTruthy();
    expect(fresh.queryByTestId('receive-digits')).toBeNull();
  });

  it('is refused when its code is too old', () => {
    const { old } = bothMachines(newSecret());
    const { code } = askToPair(Date.now() - 10 * 60 * 1000);
    fireEvent.change(old.getByLabelText('The code the new machine shows'), { target: { value: code } });
    fireEvent.click(old.getByText('Use this code'));
    expect(old.getByText(/that code has expired/)).toBeTruthy();
  });
});

describe('sending the wallet', () => {
  it('waits for a passkey, sends nothing when it is not used, and may be tried again', async () => {
    const answer = vi.fn(() => Promise.resolve(true)).mockResolvedValueOnce(false);
    const { old, fresh } = bothMachines(newSecret(), asksWith(answer));
    toTheNumbers(old, fresh);
    fireEvent.click(old.getByText(SEND));
    /* RED WHEN: whoever sits down at an open wallet copies it to a phone of their own. */
    expect(await old.findByText('Your passkey was not used, so nothing was sent.')).toBeTruthy();
    expect(seals).not.toHaveBeenCalled();
    fireEvent.click(old.getByText(SEND));
    expect(await old.findByTestId('offer-sealed')).toBeTruthy();
    expect(answer).toHaveBeenCalledWith('add-device');
  });
});

describe('the wallet on the new machine', () => {
  it('is the same wallet, open with a passkey of its own, and leaves nothing of the pairing behind', async () => {
    const secret = newSecret();
    const { old, fresh, now } = bothMachines(secret);
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    expect(seals).toHaveBeenCalledTimes(1);
    fireEvent.click(fresh.getByText(OPEN));
    await reachesPhase(now, 'unlocked');
    expect(await secretOf(walletIdOf(secret))).toEqual(secret);
    expect(passkeysOf(walletIdOf(secret))).toEqual(['made-1']);
    expect(fresh.getByText('Your wallet is back on this device.')).toBeTruthy();
    /* RED WHEN: a pairing leaves anything of itself where a page can read it. */
    expect((await browser.factory.databases()).map(({ name }) => name).sort()).toEqual([
      'midnight-wallet',
      'midnight-wallet-cache'
    ]);
    expect([localStorage.length, sessionStorage.length, document.cookie, window.name]).toEqual([0, 0, '', '']);
  });

  it('is not here until it has a passkey, and asks for nothing of the pairing again', async () => {
    const secret = newSecret();
    const { old, fresh, now } = bothMachines(secret);
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    authenticator.makes.mockImplementationOnce(promptClosed);
    fireEvent.click(fresh.getByText(OPEN));
    /* RED WHEN: a cancelled prompt leaves a wallet here that nothing opens, or sends both machines back to the start. */
    expect(await fresh.findByText('Your passkey was not made. Nothing changed.')).toBeTruthy();
    expect(heldWallets()).toEqual([]);
    fireEvent.click(fresh.getByRole('button', { name: 'Make a passkey' }));
    await reachesPhase(now, 'unlocked');
    expect(passkeysOf(walletIdOf(secret))).toEqual(['made-1']);
  });

  it('that this browser has no room for is kept once it has', async () => {
    const { old, fresh, now } = bothMachines(newSecret());
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    browser.fill('for-good');
    fireEvent.click(fresh.getByText(OPEN));
    expect(await fresh.findByText(/browser has no space left/)).toBeTruthy();
    expect(now().phase.name).toBe('welcome');
    browser.fill('freed');
    fireEvent.click(fresh.getByRole('button', { name: 'Make a passkey' }));
    await reachesPhase(now, 'unlocked');
    expect(authenticator.makes).toHaveBeenCalledTimes(1);
  });

  it('is kept beside the one that was here, which still opens', async () => {
    const wasHere = newSecret();
    const wasHereId = await aWalletHere({ secret: wasHere, passkeys: [testPasskey('cred-old')] });
    const secret = newSecret();
    const { old, fresh, now } = bothMachines(secret);
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    expect(fresh.getByText(/This browser already holds one wallet/)).toBeTruthy();
    expect(fresh.getByText(/Nothing stored here is replaced/)).toBeTruthy();
    fireEvent.click(fresh.getByText(OPEN));
    await reachesPhase(now, 'unlocked');
    expect(heldWallets()).toHaveLength(2);
    expect([await secretOf(wasHereId), await secretOf(walletIdOf(secret))]).toEqual([wasHere, secret]);
  });

  it('that is here already is named as itself, and keeps the passkeys it has', async () => {
    const secret = newSecret();
    const id = await aWalletHere({ secret, passkeys: [testPasskey('cred-old')] });
    const { old, fresh, now } = bothMachines(secret);
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    expect(fresh.getByText(/This wallet is already here\./)).toBeTruthy();
    fireEvent.click(fresh.getByText(OPEN));
    await reachesPhase(now, 'unlocked');
    expect(passkeysOf(id)).toEqual(['cred-old', 'made-1']);
  });
});

it('a sealed wallet that waits on the new machine is dropped after five minutes that nobody uses', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  try {
    const { old, fresh, now } = bothMachines(newSecret());
    toTheNumbers(old, fresh);
    fireEvent.click(old.getByText(SEND));
    await until(
      () => old.queryByTestId('offer-sealed') !== null,
      () => 'nothing was sealed'
    );
    carry(old, 'offer-sealed', fresh, 'The sealed wallet from the other machine', 'Use it');
    expect(fresh.getByRole('button', { name: OPEN })).toBeTruthy();
    act(() => void vi.advanceTimersByTime(5 * 60_000));
    /* RED WHEN: whoever comes to the machine later opens the wallet with a passkey of their own. */
    expect(fresh.queryByRole('button', { name: OPEN })).toBeNull();
    expect(fresh.getByText(/Nobody touched this page for 5 minutes/u)).toBeTruthy();
    expect(authenticator.makes).not.toHaveBeenCalled();
    expect(now().wallets).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it('the page that says how it ended stays once the wallet is open', async () => {
  window.location.hash = '#/add-device';
  const drawn = render(
    <SessionProvider>
      <App />
    </SessionProvider>
  );
  const fresh = within(drawn.container);
  const old = theOldMachine(newSecret());
  toTheNumbers(old, fresh);
  await sendsItOver(old, fresh);
  fireEvent.click(fresh.getByText(OPEN));
  expect(await fresh.findByText('Your wallet is back on this device.')).toBeTruthy();
  await waitFor(() => expect(screen.queryAllByText('Add another device.')).toHaveLength(0));
});
