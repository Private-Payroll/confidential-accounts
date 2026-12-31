// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.payroll.example/"}
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cleanup, fireEvent, render, waitFor } from '../testing/render.js';

// An ask that reaches a locked wallet is one window: the whole wallet mounted over real storage, with only the
// browser's passkey call and its verification stood in for, as a test runner has no authenticator.

/* The page this wallet is built to answer: a window opened by any other page is answered nothing. */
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
  const actual = await importOriginal<typeof midnightIdentityModule>();
  return { ...actual, verifyRegistration: vi.fn(), verifyAssertion: vi.fn() };
});

import { Buffer as PolyfillBuffer } from 'buffer/';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

import type * as midnightIdentityModule from 'midnight-identity';
import { verifyAssertion } from 'midnight-identity';
import { createPasskey, usePasskey } from 'midnight-identity/browser';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import type { Passkey } from 'midnight-identity/passkey/verify';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import { READY_PING } from 'midnight-identity/profile/channel';
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { emptyProfile, grantTo, recordRelease } from 'midnight-identity/profile/model';
import { parseAsk } from 'midnight-identity/profile/request';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';

import { chooseSlot } from '../accounts/slot-choice.js';
import { openWallet } from '../accounts/wallets-held.js';
import { App } from '../app.js';
import { anAskIsApproved, approveBeforeThePasskey, forgetApprovalBeforeThePasskey } from '../framing.js';
import { rememberSignIn, signedInWalletHere } from '../lib/signed-in-here.js';
import { SessionProvider, useSession } from '../session.js';
import { aBrowserWith, aLineKeptFor, keepDetails, thePickKept } from '../testing/open-wallet.js';
import { aFreshBrowser, aWalletHere, loadedAgain } from '../testing/wallets-here.js';
import { Approve } from './approve.js';

let browser: TestBrowser;

const ASKER = 'https://app.payroll.example';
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

/** A passkey prompt that the person completes with `credentialId`, and what another tab does while it is up. */
const passkeyAnswers = (credentialId: string, meanwhile: () => Promise<void> = async () => undefined): void => {
  const answer = {
    credentialId,
    clientDataJSON: new Uint8Array(),
    authenticatorData: new Uint8Array(),
    signature: new Uint8Array(),
    userHandle: 'cGVyc29uLTE'
  };
  mockUsePasskey.mockImplementationOnce(async () => {
    await meanwhile();
    return answer;
  });
  const passkey = passkeyFixture(credentialId);
  mockVerifyAssertion.mockResolvedValueOnce({
    personHandle: passkey.personHandle,
    signCount: passkey.signCount,
    userVerified: true,
    backedUpNow: passkey.backedUpNow,
    passkey
  });
};

const putWallet = async (name: string, credentialId: string | null) => {
  const secret = newSecret();
  const id = await aWalletHere({ secret, passkeys: credentialId === null ? [] : [passkeyFixture(credentialId)], name });
  return { id, secret };
};

/* Every ask has its own nonce: this window remembers the asks it has answered, and refuses to answer one twice. */
let asked = 0;
const ask = (kind: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind,
  requester: { name: 'Payroll', rdns: 'example.payroll' },
  purpose: 'So the page knows it is you.',
  nonce: `${kind}-${(asked += 1)}`,
  expiresAt: Date.now() + 600_000,
  ...(kind === 'keyring' ? { person: 'person-7' } : {}),
  ...over
});

/* The page that opened this window: it keeps what the wallet posts, and sends its ask whenever the wallet says it is
 * listening, as the asking side does. */
/** One field of a value of unknown shape, or undefined where it is not an object. */
const fieldOf = (value: unknown, field: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, field) : undefined;

let posted: unknown[] = [];
let asking: Record<string, unknown> | null = null;
const page = {
  postMessage: (message: unknown) => {
    posted.push(message);
    if (fieldOf(message, 'schema') === READY_PING && asking !== null) {
      const sending = asking;
      setTimeout(() => send(sending), 0);
    }
  }
};
function send(data: unknown): void {
  const event = new Event('message');
  Object.defineProperties(event, { data: { value: data }, origin: { value: ASKER }, source: { value: page } });
  window.dispatchEvent(event);
}

/* A message the asking page posts from `source`, as the browser hands it to a window's listeners. */
const fromThePage = (source: object, data: unknown): MessageEvent => {
  const event = new MessageEvent('message', { data, origin: ASKER });
  Object.defineProperty(event, 'source', { value: source });
  return event;
};
const answers = (schema: string): unknown[] =>
  posted.filter((m) => {
    return fieldOf(m, 'schema') === schema || fieldOf(fieldOf(m, 'payload'), 'schema') === schema;
  });
const RESPONSE = 'midnight-identity/disclosure-response/v1';
const REFUSED = 'midnight-identity/disclosure-refused/v1';
const KEYRING = 'midnight-identity/keyring-release/v1';

const mount = (theAsk: Record<string, unknown>) => {
  asking = theAsk;
  return render(
    <SessionProvider>
      <App />
    </SessionProvider>
  );
};
const theWindow = async (kind: string): Promise<HTMLButtonElement> => {
  await waitFor(() => expect(document.querySelector(`[data-ask-window="${kind}"]`)).not.toBeNull());
  return document.querySelector<HTMLButtonElement>('[data-approve-window]')!;
};
const press = (selector: string): void => {
  fireEvent.click(document.querySelector<HTMLElement>(selector)!);
};

beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  mockUsePasskey.mockReset();
  mockVerifyAssertion.mockReset();
  browser = await aFreshBrowser();
  forgetApprovalBeforeThePasskey();
  posted = [];
  asking = null;
  window.location.hash = '#/approve';
  Object.defineProperty(window, 'opener', { configurable: true, value: page });
});

describe('an ask that reaches a locked wallet is one window', () => {
  it('a sign-in shows what it does with Approve and Decline, and one press and one passkey answer it', async () => {
    const only = await putWallet('Everyday', 'cred-a');
    mount(ask('sign-in'));
    const approve = await theWindow('sign-in');
    /* RED WHEN: a locked wallet asked to sign in shows its unlock screen instead of the ask. */
    expect(document.body.textContent).not.toContain('Welcome back.');
    expect(document.querySelector('[data-what-it-does]')?.textContent).toContain(ASKER);
    expect(document.querySelector('[data-warning]')?.textContent).toContain('Nothing can take back what has gone');
    expect(document.querySelector('[data-decline]')).not.toBeNull();
    passkeyAnswers('cred-a');
    const written = aLineKeptFor(only.secret, ASKER);
    fireEvent.click(approve);
    /* RED WHEN: once the passkey opens the wallet, the sign-in waits for another press before it is answered. */
    await waitFor(() => expect(answers(RESPONSE)).toHaveLength(1), { timeout: 5000 });
    expect(mockUsePasskey).toHaveBeenCalledTimes(1);
    /* RED WHEN: the passkey prompt offers every passkey for this site rather than only the opening wallet's. */
    expect(mockUsePasskey.mock.calls[0]![0]).toMatchObject({ allow: ['cred-a'] });
    expect(signedInWalletHere(ASKER)).toEqual({ of: 'here', walletId: only.id });
    await written();
  });

  it('Decline answers declined and asks for no passkey', async () => {
    await putWallet('Everyday', 'cred-a');
    mount(ask('sign-in'));
    await theWindow('sign-in');
    press('[data-decline]');
    /* RED WHEN: Decline in the locked window does not answer the page, or asks for a passkey first. */
    await waitFor(() => expect(answers(REFUSED)).toEqual([{ schema: REFUSED, reason: 'declined' }]));
    expect(mockUsePasskey).not.toHaveBeenCalled();
    expect(document.querySelector('[data-ask-over]')).not.toBeNull();
  });

  it('a cancelled passkey leaves the same window with Approve to press again, and nothing is sent', async () => {
    const only = await putWallet('Everyday', 'cred-a');
    mount(ask('sign-in'));
    const approve = await theWindow('sign-in');
    mockUsePasskey.mockRejectedValueOnce(new Error('the passkey prompt was cancelled.'));
    fireEvent.click(approve);
    await waitFor(() => expect(document.querySelector('[data-passkey-again]')).not.toBeNull());
    /* RED WHEN: a cancelled passkey declines the ask or leaves the window, so the page must ask again. */
    expect(document.querySelector('[data-ask-window="sign-in"]')).not.toBeNull();
    expect(document.querySelector<HTMLButtonElement>('[data-approve-window]')!.disabled).toBe(false);
    expect(answers(RESPONSE)).toHaveLength(0);
    expect(answers(REFUSED)).toHaveLength(0);
    passkeyAnswers('cred-a');
    const written = aLineKeptFor(only.secret, ASKER);
    press('[data-approve-window]');
    await waitFor(() => expect(answers(RESPONSE)).toHaveLength(1), { timeout: 5000 });
    await written();
  });

  it('an ask the page changes after the passkey is refused, and the window says it is not what was approved', async () => {
    await putWallet('Everyday', 'cred-a');
    mount(ask('sign-in'));
    const approve = await theWindow('sign-in');
    passkeyAnswers('cred-a');
    asking = { ...asking!, purpose: 'Something the window did not show.' };
    fireEvent.click(approve);
    /* RED WHEN: an ask swapped in after the passkey is shown with its own button as if it were the one approved. */
    await waitFor(() => expect(document.querySelector('[data-not-what-was-approved]')).not.toBeNull(), {
      timeout: 5000
    });
    expect(document.querySelector('[data-sign-in]')).toBeNull();
    /* RED WHEN: the page is left waiting, or answered, instead of told the swapped ask was refused. */
    await waitFor(() => expect(answers(REFUSED)).toEqual([{ schema: REFUSED, reason: 'declined' }]));
    expect(answers(RESPONSE)).toHaveLength(0);
    expect(anAskIsApproved()).toBe(false);
  });

  it('a declined window forgets its approval, so the ask can never be answered later', async () => {
    await putWallet('Everyday', 'cred-a');
    mount(ask('sign-in'));
    const approve = await theWindow('sign-in');
    mockUsePasskey.mockRejectedValueOnce(new Error('the passkey prompt was cancelled.'));
    fireEvent.click(approve);
    await waitFor(() => expect(document.querySelector('[data-passkey-again]')).not.toBeNull());
    expect(anAskIsApproved()).toBe(true);
    press('[data-decline]');
    /* RED WHEN: an approval outlives a Decline in the window. */
    expect(anAskIsApproved()).toBe(false);
  });

  it('a passkey of another wallet opens nothing, and the window says whose passkey to use', async () => {
    const first = await putWallet('Everyday', 'cred-a');
    const second = await putWallet('Work', 'cred-b');
    await rememberSignIn(ASKER, second.id);
    openWallet(first.id);
    await loadedAgain(browser);
    mount(ask('keyring'));
    const approve = await theWindow('keyring');
    passkeyAnswers('cred-a');
    fireEvent.click(approve);
    /* RED WHEN: a passkey of a wallet other than the one the window names opens that wallet. */
    await waitFor(
      () =>
        expect(document.body.textContent).toContain('That passkey opens another wallet held in this browser, not Work'),
      { timeout: 5000 }
    );
    /* RED WHEN: the window invites pressing again where pressing again cannot work, or hides the list that is the way out. */
    expect(document.querySelector('[data-passkey-again]')).toBeNull();
    expect(document.querySelectorAll('[data-wallet-choice]')).toHaveLength(2);
    expect(document.querySelector('[data-ask-window="keyring"]')).not.toBeNull();
    expect(mockVerifyAssertion).not.toHaveBeenCalled();
    expect(answers(KEYRING)).toHaveLength(0);
  });

  it('a wallet with no passkey on record is not asked for one: any passkey could answer', async () => {
    const secret = newSecret();
    await aWalletHere({ secret: secret, passkeys: [] });
    function Opener() {
      const { unlock, error } = useSession();
      return (
        <>
          <button
            type="button"
            data-open
            onClick={() => {
              void unlock({ onlyTheOpenWallet: true, onlyThatWallet: true });
            }}
          >
            open
          </button>
          <p data-error>{error}</p>
        </>
      );
    }
    render(
      <SessionProvider>
        <Opener />
      </SessionProvider>
    );
    press('[data-open]');
    /* RED WHEN: a wallet with no passkey on record offers the browser an empty list, which any passkey answers. */
    await waitFor(() =>
      expect(document.querySelector('[data-error]')?.textContent).toContain('This browser has no passkey for')
    );
    expect(mockUsePasskey).not.toHaveBeenCalled();
  });
});

describe('the list of wallets appears only at the first sign-in', () => {
  it('a sign-in offers the list; every later ask from that page opens the wallet that answered, with only its passkeys', async () => {
    const first = await putWallet('Everyday', 'cred-a');
    const second = await putWallet('Work', 'cred-b');
    openWallet(first.id);
    await loadedAgain(browser);
    mount(ask('sign-in'));
    const approve = await theWindow('sign-in');
    expect(document.querySelectorAll('[data-wallet-choice]')).toHaveLength(2);
    press(`[data-wallet-choice="${second.id}"]`);
    passkeyAnswers('cred-b');
    const written = aLineKeptFor(second.secret, ASKER);
    fireEvent.click(approve);
    await waitFor(() => expect(answers(RESPONSE)).toHaveLength(1), { timeout: 5000 });
    expect(mockUsePasskey.mock.calls[0]![0]).toMatchObject({ allow: ['cred-b'] });
    await written();

    /* The next window is a fresh load, with the first wallet the one this browser has open. */
    cleanup();
    openWallet(first.id);
    await loadedAgain(browser);
    posted = [];
    mount(ask('keyring'));
    const next = await theWindow('keyring');
    /* RED WHEN: a later ask from a page signed in to shows the list of wallets again. */
    expect(document.querySelector('[data-wallets-to-choose]')).toBeNull();
    expect(document.querySelector('[data-opens-wallet]')?.textContent).toContain('Work');
    passkeyAnswers('cred-b');
    fireEvent.click(next);
    /* RED WHEN: the passkey offered for a later ask is not only the passkey of the wallet that signed in. */
    await waitFor(() => expect(mockUsePasskey).toHaveBeenCalledTimes(2));
    expect(mockUsePasskey.mock.calls[1]![0]).toMatchObject({ allow: ['cred-b'] });
    await waitFor(() => expect(answers(KEYRING)).toHaveLength(1), { timeout: 5000 });
  });

  it('a page whose remembered wallet is no longer held here says so, and offers the list', async () => {
    await putWallet('Everyday', 'cred-a');
    await rememberSignIn(ASKER, 'a-wallet-removed-since');
    mount(ask('keyring'));
    await theWindow('keyring');
    /* RED WHEN: a remembered wallet that is gone is not said plainly, or the list is not offered. */
    expect(document.querySelector('[data-remembered-wallet-gone]')?.textContent).toContain('no longer held here');
    expect(document.querySelectorAll('[data-wallet-choice]')).toHaveLength(1);
  });
});

describe('what the window shows, and what the opened wallet still refuses', () => {
  it('a page that asks this wallet to pay for a deposit the page built is told it cannot be read, and nothing opens', async () => {
    await putWallet('Everyday', 'cred-a');
    mount(
      ask('balance', {
        company: 'co_1f2e3d4c5b6a79880a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071',
        account: 'dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8',
        vault: 'aa'.repeat(32),
        transaction: 'AAAA'
      })
    );
    /* RED WHEN: a deposit whose coin the page chose can reach a window that pays for it. */
    await waitFor(() => expect(posted).toContainEqual({ schema: REFUSED, reason: 'unreadable' }));
    expect(document.querySelector('[data-approve-window]')).toBeNull();
    expect(mockUsePasskey).not.toHaveBeenCalled();
  });

  it('a wallet chosen from the list that did not sign in to the page gives nothing after the passkey, and says why there', async () => {
    const first = await putWallet('Everyday', 'cred-a');
    const second = await putWallet('Work', 'cred-b');
    mount(ask('keyring'));
    const approve = await theWindow('keyring');
    press(`[data-wallet-choice="${second.id}"]`);
    passkeyAnswers('cred-b', () => rememberSignIn(ASKER, first.id));
    fireEvent.click(approve);
    await waitFor(() => expect(document.querySelector('[data-not-this-wallet]')).not.toBeNull(), { timeout: 5000 });
    await thePickKept(ASKER, second.id);
    await new Promise((r) => {
      setTimeout(r, 300);
    });
    /* RED WHEN: approving before the passkey lets a wallet that did not sign in to the page give it a key. */
    expect(answers(KEYRING)).toHaveLength(0);
  });
});

describe('a wallet picked from the list is kept for the page', () => {
  it('an ask from a page no sign-in names keeps the wallet picked, and the next window opens it with no list', async () => {
    const first = await putWallet('Everyday', 'cred-a');
    const second = await putWallet('Work', 'cred-b');
    openWallet(first.id);
    await loadedAgain(browser);
    mount(ask('keyring'));
    const approve = await theWindow('keyring');
    press(`[data-wallet-choice="${second.id}"]`);
    passkeyAnswers('cred-b');
    fireEvent.click(approve);
    await waitFor(() => expect(answers(KEYRING)).toHaveLength(1), { timeout: 5000 });
    await thePickKept(ASKER, second.id);
    cleanup();
    openWallet(first.id);
    await loadedAgain(browser);
    posted = [];
    mount(ask('keyring'));
    await theWindow('keyring');
    /* RED WHEN: the wallet picked for a page is not kept, so the list is offered again on its next ask. */
    expect(document.querySelector('[data-wallets-to-choose]')).toBeNull();
    expect(document.querySelector('[data-opens-wallet]')?.textContent).toContain('Work');
  });

  it('a picked wallet with no passkey here is said in the window, and nothing is switched or asked', async () => {
    const first = await putWallet('Everyday', 'cred-a');
    const second = await putWallet('Work', null);
    openWallet(first.id);
    await loadedAgain(browser);
    mount(ask('keyring'));
    await theWindow('keyring');
    const broughtIntoView: Element[] = [];
    const scrolls = Element.prototype as { scrollIntoView?: unknown };
    scrolls.scrollIntoView = function scrolled(this: Element) {
      broughtIntoView.push(this);
    };
    press(`[data-wallet-choice="${second.id}"]`);
    delete scrolls.scrollIntoView;
    /* RED WHEN: the notice appears above what the person sees, who chose from the list further down. */
    expect(broughtIntoView.some((seen) => seen.querySelector('[data-no-passkey-here]') !== null)).toBe(true);
    /* RED WHEN: choosing a wallet that cannot be asked for a passkey replaces the window or fails without a word. */
    expect(document.body.textContent).toContain('This browser has no passkey for “Work”, so it cannot answer.');
    /* RED WHEN: what it says lies in the bar at the bottom, over the choice of a wallet that could answer. */
    expect(document.querySelector('[data-no-passkey-here]')?.closest('[data-ask-bar]')).toBeNull();
    expect(document.querySelector('[data-headline]')?.nextElementSibling?.textContent).toContain(
      'no passkey for “Work”'
    );
    expect(document.querySelector('[data-ask-window="keyring"]')).not.toBeNull();
    expect(document.querySelector('[data-approve-window]')).toBeNull();
    press(`[data-wallet-choice="${first.id}"]`);
    expect(document.querySelector('[data-approve-window]')).not.toBeNull();
    expect(mockUsePasskey).not.toHaveBeenCalled();
  });

  it('Approve and Decline sit in a bar that stays in sight at the bottom of the window', async () => {
    await putWallet('Everyday', 'cred-a');
    mount(ask('keyring'));
    await theWindow('keyring');
    const bar = document.querySelector<HTMLElement>('[data-ask-actions]')!;
    /* RED WHEN: the window's buttons scroll out of the frame below its warnings. */
    expect(bar.className.split(' ')).toContain('sticky');
    expect(bar.contains(document.querySelector('[data-approve-window]'))).toBe(true);
    expect(bar.contains(document.querySelector('[data-decline]'))).toBe(true);
    /* RED WHEN: a warning that must be read before Approve sits below the buttons instead of above them. */
    const warning = document.querySelector<HTMLElement>('[data-warning]')!;
    expect(warning.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('a key approved in the window is given at once only when nothing warns', () => {
  const NOW = 1_755_000_000_000;
  const CO = readCompanyLabel('co_1f2e3d4c5b6a79880a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071')!;
  const ACCOUNT = readAccountAddress('dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8')!;
  const carries = async (account: string) =>
    account === ACCOUNT ? { of: 'carries' as const, label: CO } : { of: 'no-account' as const };
  const secret = newSecret();
  const identity = identityFromSecret(secret);
  const wire = (kind: 'unlock' | 'keyring', nonce: string) => ({
    schema: 'midnight-identity/disclosure-request/v1',
    kind,
    requester: { name: 'Payroll', rdns: 'example.payroll' },
    purpose: 'So the page can open your records.',
    nonce,
    expiresAt: NOW + 600_000,
    company: CO,
    account: ACCOUNT,
    ...(kind === 'keyring' ? { person: 'person-7' } : {})
  });
  /* The opened wallet's screen, for an ask the window approved, in a window opened by the page. */
  beforeEach(async () => {
    await aBrowserWith(secret);
  });
  const opened = (data: ReturnType<typeof wire>) => {
    const handlers: ((event: MessageEvent) => void)[] = [];
    const received: unknown[] = [];
    const asker = {
      postMessage: (message: unknown) => {
        received.push(message);
      }
    };
    const view: ChannelWindow = {
      opener: asker,
      addEventListener: (_t: string, h: (e: MessageEvent) => void) => {
        handlers.push(h);
      },
      removeEventListener: () => {
        /* torn down by cleanup */
      }
    };
    approveBeforeThePasskey(parseAsk(data, ASKER, NOW));
    render(
      <Approve identity={identity} secret={secret} view={view} now={() => NOW} readLabel={carries} embedder={ASKER} />
    );
    for (const h of handlers) h(fromThePage(asker, data));
    const given = () => received.filter((m) => fieldOf(m, 'schema') !== READY_PING);
    return { given };
  };
  const keyWentTo = async (origin: string) => {
    await keepDetails(
      secret,
      recordRelease(
        emptyProfile(NOW),
        {
          at: NOW - 1000,
          nonce: 'earlier',
          recipient: { origin, name: 'Elsewhere', rdns: 'example.elsewhere' },
          company: CO,
          account: ACCOUNT
        },
        NOW
      )
    );
  };

  it('an unlock is given with no press once the account carries the label', async () => {
    const written = aLineKeptFor(secret, ASKER);
    const { given } = opened(wire('unlock', 'u-at-once'));
    /* RED WHEN: an unlock approved in the window waits for the screen's own press once the wallet is open. */
    await waitFor(() => expect(given()).toHaveLength(1), { timeout: 5000 });
    await written();
  });

  it("an unlock is held, with the reason above its button, when another wallet here answered the page's sign-in", async () => {
    await rememberSignIn(ASKER, await aWalletHere());
    const shown: Element[] = [];
    (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView = function scrolled(this: Element) {
      shown.push(this);
    };
    const { given } = opened(wire('unlock', 'u-other'));
    await waitFor(() => expect(document.querySelector('[data-not-this-wallet]')).not.toBeNull());
    /* RED WHEN: the reason an approved ask was held is left far down the screen, out of the person's sight. */
    await waitFor(() => expect(shown).toContain(document.querySelector('[data-not-this-wallet]')));
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    await new Promise((r) => {
      setTimeout(r, 300);
    });
    /* RED WHEN: a key is given at once to a page another wallet signed in to. */
    expect(given()).toEqual([]);
  });

  it("an unlock is held, with the warning above its button, when this company's key went to another page before", async () => {
    await keyWentTo('https://elsewhere.example');
    const { given } = opened(wire('unlock', 'u-elsewhere'));
    await waitFor(() => expect(document.querySelector('[data-seen-elsewhere]')).not.toBeNull());
    await new Promise((r) => {
      setTimeout(r, 300);
    });
    /* RED WHEN: an unlock is given at once though the company's key went to another page before. */
    expect(given()).toEqual([]);
  });

  it("a keyring ask naming a company is held when that company's key went to another page before", async () => {
    await keyWentTo('https://elsewhere.example');
    const { given } = opened(wire('keyring', 'k-elsewhere'));
    await waitFor(() => expect(document.querySelector('[data-seen-elsewhere]')).not.toBeNull());
    await new Promise((r) => {
      setTimeout(r, 300);
    });
    /* RED WHEN: a keyring ask is answered at once though the company's key went to another page before. */
    expect(given()).toEqual([]);
  });
});

describe('a sign-in approved in the window waits when the address it would give warns', () => {
  it('is held, with the warning above its button, when another site already has the offered address', async () => {
    const NOW = 1_755_000_000_000;
    const secret = newSecret();
    const identity = identityFromSecret(secret);
    /* This page and another site were both given the same account before. */
    const theirs = chooseSlot(emptyProfile(NOW), ASKER).account;
    let profile = grantTo(
      emptyProfile(NOW),
      { origin: ASKER, name: 'Payroll', rdns: 'example.payroll' },
      theirs,
      [],
      NOW - 2000
    );
    profile = grantTo(
      profile,
      { origin: 'https://elsewhere.example', name: 'Elsewhere', rdns: 'example.elsewhere' },
      theirs,
      [],
      NOW - 1000
    );
    await aBrowserWith(secret);
    await keepDetails(secret, profile);
    const data = {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'sign-in',
      requester: { name: 'Payroll', rdns: 'example.payroll' },
      purpose: 'So the page knows it is you.',
      nonce: 's-shared',
      expiresAt: NOW + 600_000
    };
    const handlers: ((event: MessageEvent) => void)[] = [];
    const received: unknown[] = [];
    const asker = {
      postMessage: (message: unknown) => {
        received.push(message);
      }
    };
    const view: ChannelWindow = {
      opener: asker,
      addEventListener: (_t: string, h: (e: MessageEvent) => void) => {
        handlers.push(h);
      },
      removeEventListener: () => {
        /* torn down by cleanup */
      }
    };
    approveBeforeThePasskey(parseAsk(data, ASKER, NOW));
    render(<Approve identity={identity} secret={secret} view={view} now={() => NOW} embedder={ASKER} />);
    for (const h of handlers) h(fromThePage(asker, data));
    await waitFor(() => expect(document.querySelector('[data-wallet-shared]')).not.toBeNull());
    await new Promise((r) => {
      setTimeout(r, 300);
    });
    /* RED WHEN: a sign-in is answered at once with an address another site already has, before the person has seen that. */
    expect(received.filter((m) => fieldOf(m, 'schema') !== READY_PING)).toEqual([]);
  });
});

describe('a wallet this browser knows no passkey for', () => {
  const NOTHING = 'Nothing was opened and nothing was sent.';
  const link = (): HTMLAnchorElement | null => document.querySelector('[data-open-in-a-tab]');

  it('is said to be so at once, with its own tab as the way on, and nothing here makes a passkey', async () => {
    await putWallet('Company', null);
    mount(ask('sign-in'));
    await theWindow('sign-in');
    expect(document.body.textContent).toContain('This browser has no passkey for “Company”, so it cannot answer.');
    expect(document.body.textContent).toContain(NOTHING);
    expect(document.querySelector('[data-approve-window]')).toBeNull();
    expect(document.querySelector('[data-choose-another]')).toBeNull();
    /* RED WHEN: the link goes inside the frame, or takes the waiting ask away with it. */
    expect(link()?.href).toMatch(/^https:\/\/identity\.payroll\.example\/#\//u);
    expect([link()?.target, link()?.rel]).toEqual(['_blank', 'noopener noreferrer']);
    /* RED WHEN: whoever sits at the browser makes a passkey for a wallet they do not own. */
    expect(vi.mocked(createPasskey)).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/make a new passkey for/iu);
    press('[data-decline]');
    expect(answers(REFUSED)).toHaveLength(1);
  });

  it('leads to the others here, and answers with the one chosen', async () => {
    const lost = await putWallet('Company', null);
    const other = await putWallet('Everyday', 'cred-b');
    await rememberSignIn(ASKER, lost.id);
    openWallet(lost.id);
    await loadedAgain(browser);
    mount(ask('keyring'));
    await theWindow('keyring');
    expect(document.querySelector('[data-wallets-to-choose]')).toBeNull();
    press('[data-choose-another]');
    press(`[data-wallet-choice="${other.id}"]`);
    passkeyAnswers('cred-b');
    press('[data-approve-window]');
    await waitFor(() => expect(mockUsePasskey.mock.lastCall?.[0]).toMatchObject({ allow: ['cred-b'] }));
  });

  it('answers after all once its own tab has given it one', async () => {
    const lost = await putWallet('Company', null);
    mount(ask('sign-in'));
    await theWindow('sign-in');
    expect(document.querySelector('[data-approve-window]')).toBeNull();
    const own = browser.tab();
    await own.landWallet({
      root: lost.secret,
      arrived: 'recovered',
      passkeys: [passkeyFixture('cred-new')],
      seen: [lost.id]
    });
    /* RED WHEN: the person comes back as they were told to, and the window still says that it cannot answer. */
    await waitFor(() => expect(document.querySelector('[data-approve-window]')).not.toBeNull());
  });
});
