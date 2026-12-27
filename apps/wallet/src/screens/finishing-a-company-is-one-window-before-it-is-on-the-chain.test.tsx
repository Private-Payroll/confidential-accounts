// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.payroll.example/"}
import { IDBFactory } from 'fake-indexeddb';
import type * as MidnightIdentityModule from 'midnight-identity';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cleanup, render, waitFor } from '../testing/render.js';

/* The page's own second press, its ask handed to the whole wallet, mounted locked over real storage in a window the page
 * opened. Only the passkey call and its verification are stood in. */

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
  const actual = await importOriginal<typeof MidnightIdentityModule>();
  return { ...actual, verifyRegistration: vi.fn(), verifyAssertion: vi.fn() };
});

import { Buffer as PolyfillBuffer } from 'buffer/';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

import { newSecret } from 'midnight-identity/keys/derivation';
import type { Passkey } from 'midnight-identity/passkey/verify';
import { PROGRESS_SCHEMA, READY_PING } from 'midnight-identity/profile/channel';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import * as creation from 'vaults-web-shared/company-creation.js';
import * as keyring from 'vaults-web-shared/keyring.js';
import type { Openable } from 'vaults-web-shared/wallet-sign-in.js';

import { savePasskey, saveSecret, saveWalletName } from '../accounts/storage.js';
import { forgetOpenWallet } from '../accounts/wallets-held.js';
import { App } from '../app.js';
import { forgetApprovalBeforeThePasskey } from '../framing.js';
import { SessionProvider } from '../session.js';

/** A value the screen gave with no type of its own, read as the kind the test expects; every field used is then checked. */
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the one place a test names the type
const readAs = <T,>(value: unknown): T => value as T;

const PAGE = 'https://app.payroll.example';
const WALLET = 'https://identity.payroll.example';
const ADDRESS = 'mn_addr_test1qqqqqqqqqqqqqqqqqqqq';
const COMPANY = 'acc_0123456789ab';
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
  const id = await saveSecret(secret);
  saveWalletName(secret, 'Everyday');
  savePasskey(passkeyFixture('cred-a'), id);
};

/** The page's side of the window: it keeps the first ask the page's own code sends, and answers nothing. */
function thePagesAsk(): { view: Openable; asked: Promise<Record<string, unknown>> } {
  let handler: ((e: MessageEvent) => void) | null = null;
  let got: (m: Record<string, unknown>) => void = () => undefined;
  const asked = new Promise<Record<string, unknown>>((r) => {
    got = r;
  });
  const tab = {
    postMessage: (m: unknown) => {
      got(readAs<Record<string, unknown>>(m));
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

/** The service as a fresh page reads it at step 2: the company is recorded, its account not yet on the chain. */
const theServiceAtStepTwo = (): void => {
  globalThis.fetch = readAs<typeof fetch>(async (url: string, init?: RequestInit) => {
    const route = `${String(init?.method ?? 'GET')} ${url}`;
    const json = (status: number, b: unknown) => standIn<Response>({ ok: status < 400, status, json: async () => b });
    switch (route) {
      case `POST /api/accounts/${COMPANY}/unlock`:
        return json(200, { company: LABEL, account: null });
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
    if (readAs<{ schema?: unknown }>(message).schema === READY_PING && asking !== null) {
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

const realFetch = globalThis.fetch;
beforeEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  keyring.forgetLocally();
  localStorage.clear();
  (globalThis as { indexedDB?: unknown }).indexedDB = new IDBFactory();
  forgetOpenWallet();
  forgetApprovalBeforeThePasskey();
  asking = null;
  window.location.hash = '#/approve';
  Object.defineProperty(window, 'opener', { configurable: true, value: opener });
});

describe('finishing a company not yet on the chain', () => {
  it('opens the one Finish window, whose Approve can be pressed, and not a window that waits for the chain', async () => {
    await putWallet();
    theServiceAtStepTwo();
    keyring.signedInByAnotherScreen({
      user: { id: 'usr_a', email: null, name: 'Priya' },
      address: ADDRESS,
      created: true,
      session: {}
    });
    const page = thePagesAsk();
    void creation.finishCompanyInTheWallet(COMPANY, WALLET, {}, page.view).catch(() => undefined);
    asking = await page.asked;
    expect([asking['kind'], readAs<Record<string, unknown>>(asking['intent'])['name']]).toEqual([
      'act',
      'finish-company'
    ]);

    render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    await waitFor(() => expect(document.querySelector('[data-ask-window="act"]')).not.toBeNull());
    await waitFor(() =>
      expect(document.querySelector('[data-what-it-does], [data-act-shown], [data-shown-from]')).not.toBeNull()
    );
    /* RED WHEN: the window before the passkey holds the Finish action to a check of the company's account on the chain, which Finish itself deploys, so it can never be approved. */
    expect(document.querySelector('[data-no-account-yet]')).toBeNull();
    await waitFor(() =>
      expect(document.querySelector<HTMLButtonElement>('[data-approve-window]')!.disabled).toBe(false)
    );
  });

  it("still holds an action on a company named by its account to the chain's word, which this one cannot give", async () => {
    await putWallet();
    globalThis.fetch = (async () =>
      standIn<Response>({ ok: false, status: 503, json: async () => ({}) })) as typeof fetch;
    asking = {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'act',
      requester: { name: 'Payroll', rdns: 'example.payroll' },
      purpose: "To give your seat the keys to the company's vaults.",
      nonce: 'act-vault-keys',
      expiresAt: Date.now() + 20 * 60_000,
      progress: PROGRESS_SCHEMA,
      intent: { name: 'give-vault-keys', record: COMPANY, company: LABEL, account: 'c0'.repeat(32) }
    };
    render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    await waitFor(() => expect(document.querySelector('[data-ask-window="act"]')).not.toBeNull());
    await waitFor(() => expect(document.querySelector('[data-company-check="checking"]')).toBeNull());
    /* RED WHEN: the window lets an action on a company that names its account be approved without reading that account's label on the chain. */
    expect(document.querySelector('[data-company-section]')).not.toBeNull();
    expect(document.querySelector<HTMLButtonElement>('[data-approve-window]')!.disabled).toBe(true);
  });
});
