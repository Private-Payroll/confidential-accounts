// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.payroll.example/"}
import type * as Identity from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { isFields } from '../accounts/record-checks.js';
import type * as CompanyLabelOnChain from '../chain/company-label-on-chain.js';
import { messageFrom } from '../testing/a-message.js';
import { theElement } from '../testing/found.js';
import { aLineKeptFor } from '../testing/open-wallet.js';
import { cleanup, fireEvent, render, waitFor } from '../testing/render.js';
import { verifiedAs } from '../testing/session-probe.js';
import { assertionFixture } from '../testing/session-probe.js';

/* Opening a company opens its vault balances in the same window: the page's own press talks to the whole locked
 * wallet, every message crossing both ways. The chain's answers are stood in for. */

vi.hoisted(() => {
  process.env['VITE_APP_ORIGIN'] = 'https://app.payroll.example';
});

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));

/* The stand-in chain. `carries`: the label each account holds. */
/*
 * `answered`: how many reads are answered with the account as it stands. `then`: whether each later read never answers
 * or fails.
 */
const chain = vi.hoisted(() => ({
  carries: new Map<string, string>(),
  answered: Infinity,
  then: 'never' as 'never' | 'fails',
  reads: 0
}));
vi.mock('../chain/company-label-on-chain.js', async (real) => ({
  ...(await real<typeof CompanyLabelOnChain>()),
  labelOnAccount: async (account: string) => {
    chain.reads += 1;
    if (chain.reads > chain.answered) {
      if (chain.then === 'fails') throw new Error('the indexer did not answer');
      return new Promise(() => undefined);
    }
    const label = chain.carries.get(account);
    return label === undefined ? { of: 'no-account' } : { of: 'carries', label };
  }
}));

vi.mock('midnight-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof Identity>();
  return { ...actual, verifyRegistration: vi.fn(), verifyAssertion: vi.fn() };
});

import { Buffer as PolyfillBuffer } from 'buffer/';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

import { verifyAssertion } from 'midnight-identity';
import { usePasskey } from 'midnight-identity/browser';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import type { Passkey } from 'midnight-identity/passkey/verify';
import { READY_PING } from 'midnight-identity/profile/channel';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import * as keyring from 'vaults-web-shared/keyring.js';
import { sealKeyring } from 'vaults-web-shared/keyring-blob.js';
import type { Openable } from 'vaults-web-shared/wallet-sign-in.js';

import { nameWallet } from '../accounts/wallet-names.js';
import { App } from '../app.js';
import { forgetApprovalBeforeThePasskey } from '../framing.js';
import en from '../locales/en.json';
import { SessionProvider } from '../session.js';
import { savedKeysSealKey } from '../testing/a-wallet-founds-a-company.js';
import { aFreshBrowser, aWalletHere } from '../testing/wallets-here.js';

const PAGE = 'https://app.payroll.example';
const WALLET = 'https://identity.payroll.example';
const PERSON = 'usr_a';
const COMPANY = 'acc_0123456789ab';
const ACCOUNT = 'c0'.repeat(32);
const LABEL = drawCompanyLabel();
const OTHER = 'acc_ba9876543210';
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
const passkeyAnswers = (credentialId: string): void => {
  mockUsePasskey.mockResolvedValueOnce(assertionFixture(credentialId));
  mockVerifyAssertion.mockResolvedValueOnce(verifiedAs(passkeyFixture(credentialId)));
};

/** The service as the page reads it: the person, their saved keys sealed under their wallet's key, and the company. */
function theService(secret: Uint8Array, account: string | null): void {
  const key = savedKeysSealKey(identityFromSecret(secret), {
    requester: { origin: PAGE, name: 'x', rdns: 'x' },
    person: PERSON
  });
  let saved: { bundle: unknown; version: number } = {
    bundle: sealKeyring({ accounts: {}, counter: 1 }, key).sealed,
    version: 1
  };
  globalThis.fetch = async (url, init) => {
    const route = `${String(init?.method ?? 'GET')} ${String(url)}`;
    const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
    switch (route) {
      case 'GET /api/me':
        return json(200, { user: { id: PERSON, email: null, name: 'Priya' } });
      case 'GET /api/me/keys':
        return json(200, { keyBundle: saved.bundle, version: saved.version });
      case 'PUT /api/me/keys': {
        const body = JSON.parse(String(init!.body));
        saved = { bundle: body.keyBundle, version: saved.version + 1 };
        return json(200, { version: saved.version });
      }
      case 'GET /api/accounts':
        return json(200, []);
      case `POST /api/accounts/${COMPANY}/unlock`:
        return json(200, { company: LABEL, account });
      default:
        return json(404, { error: `no route for ${route}` });
    }
  };
}

/* The page and the wallet's window, joined: each message one posts reaches the other, as from its own origin. */
const pageHandlers = new Set<(e: MessageEvent) => void>();
let asks: Readonly<Record<string, unknown>>[] = [];
const tab = {
  postMessage: (m: unknown) => {
    if (isFields(m)) asks.push(m);
    setTimeout(() => {
      window.dispatchEvent(messageFrom(window.opener, PAGE, m));
    }, 0);
  },
  closed: false,
  close: () => undefined
};
/* Every message the wallet sent the page. */
let said: Readonly<Record<string, unknown>>[] = [];
const opener = {
  postMessage: (m: unknown) => {
    if (isFields(m)) said.push(m);
    setTimeout(() => {
      for (const h of [...pageHandlers]) h(messageFrom(tab, WALLET, m));
    }, 0);
  }
};
const view = standIn<Openable>({
  open: () => tab,
  addEventListener: (_t: 'message', h: (e: MessageEvent) => void) => {
    pageHandlers.add(h);
    /* The wallet's window is already listening: it says so to each listener the page adds. */
    setTimeout(() => h(messageFrom(tab, WALLET, { schema: READY_PING })), 0);
  },
  removeEventListener: (_t: 'message', h: (e: MessageEvent) => void) => {
    pageHandlers.delete(h);
  },
  setTimeout: () => 0,
  clearTimeout: () => undefined
});

/** The keyring asks the page sent, each once however often it was sent again to a wallet saying it listens. */
const keyringAsks = (): Record<string, unknown>[] => [
  ...new Map(asks.filter((m) => m['kind'] === 'keyring').map((m) => [m['nonce'], m])).values()
];

async function aWallet(): Promise<Uint8Array> {
  const secret = newSecret();
  await aWalletHere({ secret, passkeys: [passkeyFixture('cred-a')] });
  await nameWallet(walletIdOf(secret), 'Everyday');
  return secret;
}

/** The page's open press on the company's pages, answered through the locked wallet's one window. */
async function openTheCompany(): Promise<{ released: string[]; alsoSaid: string | null }> {
  const released: string[] = [];
  const stop = keyring.watchCompanyKeyReleased((id) => {
    released.push(id);
  });
  const pressed = await pressOpen();
  await waitFor(() => expect(pressed.settled()).toBe(true), { timeout: 8000 });
  await pressed.opening;
  stop();
  return { released, alsoSaid: pressed.alsoSaid };
}

/** The open press, up to the person pressing Approve in the window once it can be pressed. */
async function pressOpen(): Promise<{ opening: Promise<void>; settled: () => boolean; alsoSaid: string | null }> {
  render(
    <SessionProvider>
      <App />
    </SessionProvider>
  );
  await keyring.resumeSession(null);
  let settled = false;
  const opening = keyring.openKeysWithWallet(WALLET, view, PAGE, COMPANY).finally(() => {
    settled = true;
  });
  opening.catch(() => undefined);
  await waitFor(() => expect(document.querySelector('[data-ask-window="keyring"]')).not.toBeNull());
  await waitFor(() => expect(document.querySelector('[data-company-check="checking"]')).toBeNull());
  const approve = theElement('[data-approve-window]', HTMLButtonElement);
  await waitFor(() => expect(approve.disabled).toBe(false));
  const alsoSaid = document.querySelector('[data-also-company]')?.textContent ?? null;
  passkeyAnswers('cred-a');
  fireEvent.click(approve);
  return { opening, settled: () => settled, alsoSaid };
}

/** The keyring answers the wallet sent the page. */
const releases = (): Record<string, unknown>[] =>
  said.filter((m) => m['schema'] === 'midnight-identity/keyring-release/v1');

const realFetch = globalThis.fetch;
beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  mockUsePasskey.mockReset();
  mockVerifyAssertion.mockReset();
  globalThis.fetch = realFetch;
  keyring.forgetLocally();
  await aFreshBrowser();
  forgetApprovalBeforeThePasskey();
  chain.carries.clear();
  chain.answered = Infinity;
  chain.then = 'never';
  chain.reads = 0;
  said = [];
  pageHandlers.clear();
  asks = [];
  window.location.hash = '#/approve';
  Object.defineProperty(window, 'opener', { configurable: true, value: opener });
});

describe('opening a company on its pages', () => {
  it("on the chain, opens the saved keys and the company's vault balances in one window and one passkey", async () => {
    const secret = await aWallet();
    theService(secret, ACCOUNT);
    chain.carries.set(ACCOUNT, LABEL);
    const written = aLineKeptFor(secret, PAGE);
    const { released, alsoSaid } = await openTheCompany();
    await written();
    /* RED WHEN: the open press asks for the saved keys alone, so reading the vault's private balance needs another window. */
    expect(keyringAsks().map((m) => [m['company'], m['account']])).toEqual([[LABEL, ACCOUNT]]);
    /* RED WHEN: the window does not say, before the passkey, what the company's key lets the page do. */
    expect(alsoSaid).toBe(en['ask.keyring.also-company']);
    expect(mockUsePasskey).toHaveBeenCalledTimes(1);
    expect(keyring.canOpenCompanies()).toBe(true);
    /* RED WHEN: the company's read key is not taken in, or the vault page is not told it can read now. */
    expect(keyring.companyKeyReleasedFor(COMPANY)).not.toBeNull();
    expect(released).toEqual([COMPANY]);
    /* RED WHEN: a key for a company the press did not name is released with it. */
    expect(keyring.companyKeyReleasedFor(OTHER)).toBeNull();
  });

  it('not yet on the chain, opens the saved keys and releases no company key, with nothing in the way', async () => {
    theService(await aWallet(), null);
    const { released } = await openTheCompany();
    /* RED WHEN: a company with no account on the chain is named in the ask, or keeps the keys from opening. */
    expect(keyringAsks().map((m) => m['company'] ?? null)).toEqual([null]);
    expect(keyring.canOpenCompanies()).toBe(true);
    expect(keyring.companyKeyReleasedFor(COMPANY)).toBeNull();
    expect(released).toEqual([]);
  });

  it('whose account the chain does not show carrying its label, opens the saved keys and releases nothing else', async () => {
    theService(await aWallet(), ACCOUNT);
    chain.carries.set(ACCOUNT, drawCompanyLabel());
    const { released } = await openTheCompany();
    /* RED WHEN: a company the wallet's chain check does not confirm has its key released, or blocks the keys from opening. */
    expect(keyringAsks().map((m) => m['company'])).toEqual([LABEL]);
    expect(keyring.canOpenCompanies()).toBe(true);
    expect(keyring.companyKeyReleasedFor(COMPANY)).toBeNull();
    expect(released).toEqual([]);
  });

  it('while the chain is still being read, holds Approve in the window and answers nothing', async () => {
    theService(await aWallet(), ACCOUNT);
    chain.carries.set(ACCOUNT, LABEL);
    chain.answered = 0;
    render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    await keyring.resumeSession(null);
    let settled = false;
    void keyring
      .openKeysWithWallet(WALLET, view, PAGE, COMPANY)
      .finally(() => {
        settled = true;
      })
      .catch(() => undefined);
    await waitFor(() => expect(document.querySelector('[data-company-check="checking"]')).not.toBeNull());
    const approve = theElement('[data-approve-window]', HTMLButtonElement);
    passkeyAnswers('cred-a');
    fireEvent.click(approve);
    await new Promise((r) => {
      setTimeout(r, 500);
    });
    /* RED WHEN: the window lets the keys be given before the wallet has read the company's account on the chain. */
    expect(approve.disabled).toBe(true);
    expect(mockUsePasskey).not.toHaveBeenCalled();
    expect([releases(), settled]).toEqual([[], false]);
  });

  it("after the passkey, answers nothing until the wallet's own read of the chain is done", async () => {
    theService(await aWallet(), ACCOUNT);
    chain.carries.set(ACCOUNT, LABEL);
    chain.answered = 1;
    const pressed = await pressOpen();
    await waitFor(() => expect(mockUsePasskey).toHaveBeenCalledTimes(1));
    await new Promise((r) => {
      setTimeout(r, 1500);
    });
    /* RED WHEN: the wallet answers while its own read is still running, giving the saved keys without the company the person opened. */
    expect([releases(), pressed.settled()]).toEqual([[], false]);
    expect(keyring.companyKeyReleasedFor(COMPANY)).toBeNull();
  });

  it('whose chain read fails, opens the saved keys and releases no company key', async () => {
    theService(await aWallet(), ACCOUNT);
    chain.carries.set(ACCOUNT, LABEL);
    chain.answered = 0;
    chain.then = 'fails';
    const { released } = await openTheCompany();
    /* RED WHEN: a chain read that fails releases the company's key, or keeps the saved keys from opening. */
    expect(keyring.canOpenCompanies()).toBe(true);
    expect(keyring.companyKeyReleasedFor(COMPANY)).toBeNull();
    expect(released).toEqual([]);
    expect(releases().map((m) => [m['company'], m['companyKey']])).toEqual([[null, null]]);
  });
});
