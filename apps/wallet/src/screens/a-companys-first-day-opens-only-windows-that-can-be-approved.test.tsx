// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.payroll.example/"}
import type * as MidnightIdentityModule from 'midnight-identity';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as CompanyLabelOnChainModule from '../chain/company-label-on-chain.js';
import { fieldOf } from '../chain/fields-read-off-unknown-values.js';
import { cleanup, render, waitFor } from '../testing/render.js';

/* Every window a company's first day opens can be approved when it opens. */

vi.hoisted(() => {
  process.env['VITE_APP_ORIGIN'] = 'https://app.payroll.example';
});

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));

/* What the chain says the account carries: set by each step to the company's account as it stands then. */
const chain = vi.hoisted(() => ({ carries: new Map<string, string>() }));
vi.mock('../chain/company-label-on-chain.js', async (real) => ({
  ...(await real<typeof CompanyLabelOnChainModule>()),
  labelOnAccount: async (account: string) => {
    const label = chain.carries.get(account);
    return label === undefined ? { of: 'no-account' } : { of: 'carries', label };
  }
}));

vi.mock('midnight-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof MidnightIdentityModule>();
  return { ...actual, verifyRegistration: vi.fn(), verifyAssertion: vi.fn() };
});

import { Buffer as PolyfillBuffer } from 'buffer/';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

import { newSecret } from 'midnight-identity/keys/derivation';
import type { Passkey } from 'midnight-identity/passkey/verify';
import { READY_PING } from 'midnight-identity/profile/channel';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { walletIdOf } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import * as creation from 'vaults-web-shared/company-creation.js';
import * as keyring from 'vaults-web-shared/keyring.js';
import { askWalletForAddressesAndBalances } from 'vaults-web-shared/wallet-records-key.js';
import type { Openable } from 'vaults-web-shared/wallet-sign-in.js';

import { nameWallet } from '../accounts/wallet-names.js';
import { App } from '../app.js';
import { forgetApprovalBeforeThePasskey } from '../framing.js';
import { SessionProvider } from '../session.js';
import { aFreshBrowser, aWalletHere, loadedAgain } from '../testing/wallets-here.js';

let browser: TestBrowser;

const PAGE = 'https://app.payroll.example';
const WALLET = 'https://identity.payroll.example';
const ADDRESS = 'mn_addr_test1qqqqqqqqqqqqqqqqqqqq';
const COMPANY = 'acc_0123456789ab';
const ACCOUNT = 'c0'.repeat(32);
const VAULT = 'd0'.repeat(32);
const LABEL = drawCompanyLabel();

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
const putWallet = async (): Promise<void> => {
  const secret = newSecret();
  await aWalletHere({ secret, passkeys: [passkeyFixture('cred-a')] });
  await nameWallet(walletIdOf(secret), 'Everyday');
};

/** The page's side of the window: it keeps the first ask the page's own code sends, and answers nothing. */
const isRecord = (m: unknown): m is Record<string, unknown> => typeof m === 'object' && m !== null;

function thePagesAsk(): { view: Openable; asked: Promise<Record<string, unknown>> } {
  let handler: ((e: MessageEvent) => void) | null = null;
  let got: (m: Record<string, unknown>) => void = () => undefined;
  const asked = new Promise<Record<string, unknown>>((r) => {
    got = r;
  });
  const tab = {
    postMessage: (m: unknown) => {
      if (isRecord(m)) got(m);
    },
    closed: false,
    close: () => undefined
  };
  const view = standIn<Openable>({
    open: () => tab,
    addEventListener: (_t: 'message', h: (e: MessageEvent) => void) => {
      handler = h;
      queueMicrotask(() =>
        handler?.(standIn<MessageEvent>({ origin: WALLET, source: tab, data: { schema: READY_PING } }))
      );
    },
    removeEventListener: () => {
      handler = null;
    },
    setTimeout: () => 0,
    clearTimeout: () => undefined
  });
  return { view, asked };
}

/** The service as a fresh page reads it: the company recorded, with its account once Finish has deployed it. */
const theService = (account: string | null): void => {
  globalThis.fetch = vi.fn<typeof fetch>(async (url, init) => {
    const route = `${String(init?.method ?? 'GET')} ${String(url)}`;
    const json = (status: number, b: unknown) => Response.json(b, { status });
    switch (route) {
      case `POST /api/accounts/${COMPANY}/unlock`:
        return json(200, { company: LABEL, account });
      case 'GET /api/me/keys':
        return json(200, { keyBundle: null, version: 0 });
      case 'GET /api/accounts':
        return json(200, []);
      default:
        return json(404, { error: `no route for ${route}` });
    }
  });
};

/* The window the page opened, delivering the page's ask whenever the wallet says it is listening. */
let asking: Record<string, unknown> | null = null;
const opener = {
  postMessage: (message: unknown) => {
    if (fieldOf(message, 'schema') === READY_PING && asking !== null) {
      const sending = asking;
      setTimeout(() => {
        const event = new Event('message');
        Object.defineProperties(event, {
          data: { value: sending },
          origin: { value: PAGE },
          source: { value: opener }
        });
        window.dispatchEvent(event);
      }, 0);
    }
  }
};

/** One window: the ask the page's call sends, shown by the locked wallet; what it is and whether Approve can be pressed. */
async function theWindowFor(
  call: (view: Openable) => Promise<unknown>
): Promise<{ kind: string; intent: string | null; approvable: boolean }> {
  cleanup();
  await loadedAgain(browser);
  forgetApprovalBeforeThePasskey();
  const page = thePagesAsk();
  void call(page.view).catch(() => undefined);
  asking = await page.asked;
  render(
    <SessionProvider>
      <App />
    </SessionProvider>
  );
  const kind = String(asking['kind']);
  await waitFor(() => expect(document.querySelector(`[data-ask-window="${kind}"]`)).not.toBeNull());
  await waitFor(() => expect(document.querySelector('[data-company-check="checking"]')).toBeNull());
  const approvable = await waitFor(() =>
    expect(document.querySelector<HTMLButtonElement>('[data-approve-window]')!.disabled).toBe(false)
  ).then(
    () => true,
    () => false
  );
  const intent = kind === 'act' ? String(fieldOf(asking['intent'], 'name')) : null;
  return { kind, intent, approvable };
}

const realFetch = globalThis.fetch;
beforeEach(async () => {
  cleanup();
  globalThis.fetch = realFetch;
  keyring.forgetLocally();
  browser = await aFreshBrowser();
  forgetApprovalBeforeThePasskey();
  chain.carries.clear();
  asking = null;
  window.location.hash = '#/approve';
  Object.defineProperty(window, 'opener', { configurable: true, value: opener });
  await putWallet();
  keyring.signedInByAnotherScreen({
    user: { id: 'usr_a', email: null, name: 'Priya' },
    address: ADDRESS,
    created: true,
    session: {}
  });
});

describe("a company's first day, each step from a fresh page", () => {
  it('Finish creating the company opens one window, the action, which can be approved before the account exists', async () => {
    theService(null);
    /* RED WHEN: a window step 2 opens cannot be approved while the company's account is not yet on the chain. */
    expect(await theWindowFor((view) => creation.finishCompanyInTheWallet(COMPANY, WALLET, {}, view))).toEqual({
      kind: 'act',
      intent: 'finish-company',
      approvable: true
    });
  });

  it('Create vault opens the saved keys, then the action on the company its account carries, each approvable', async () => {
    theService(ACCOUNT);
    chain.carries.set(ACCOUNT, LABEL);
    const named = { record: COMPANY, company: LABEL, account: ACCOUNT };
    /* RED WHEN: a window Create vault opens, after Finish has put the account on the chain, cannot be approved. */
    expect([
      await theWindowFor((view) => keyring.openKeysWithWallet(WALLET, view, PAGE)),
      await theWindowFor((view) =>
        keyring.actOnACompanyInTheWallet({ name: 'give-vault-keys', ...named }, WALLET, {}, view)
      ),
      await theWindowFor((view) =>
        keyring.actOnACompanyInTheWallet({ name: 'create-vault', ...named }, WALLET, {}, view)
      )
    ]).toEqual([
      { kind: 'keyring', intent: null, approvable: true },
      { kind: 'act', intent: 'give-vault-keys', approvable: true },
      { kind: 'act', intent: 'create-vault', approvable: true }
    ]);
  });

  it("the private deposit opens the account's addresses and balances, the company's keys, then the action, each approvable", async () => {
    theService(ACCOUNT);
    chain.carries.set(ACCOUNT, LABEL);
    /* RED WHEN: a window the private deposit opens, on a company and vault on the chain, cannot be approved. */
    expect([
      await theWindowFor((view) =>
        askWalletForAddressesAndBalances(view, WALLET, { atOrigin: PAGE, name: 'Payroll', rdns: 'example.payroll' })
      ),
      await theWindowFor((view) => keyring.companyKeysForVaults(COMPANY, WALLET, view, PAGE)),
      await theWindowFor((view) =>
        keyring.depositInTheWallet(
          {
            kind: 'private',
            record: COMPANY,
            company: companyLabelFrom(LABEL),
            account: accountAddressFrom(ACCOUNT),
            vault: VAULT,
            token: '00'.repeat(32),
            units: 5n,
            called: 'Payroll'
          },
          WALLET,
          {},
          view
        )
      )
    ]).toEqual([
      { kind: 'addresses-and-balances', intent: null, approvable: true },
      { kind: 'keyring', intent: null, approvable: true },
      { kind: 'act', intent: 'private-deposit', approvable: true }
    ]);
  });
});
