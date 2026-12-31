// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.payroll.example/"}
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { messageFrom } from '../testing/a-message.js';
import { cleanup, render, screen, waitFor } from '../testing/render.js';

/** A window opened for a request in a browser with no wallet: the screen says so and offers to make one, and the
 * page that asked is told that a wallet listens. */

/* The page this wallet is built to answer: a window opened by any other page is answered nothing. */
vi.hoisted(() => {
  process.env['VITE_APP_ORIGIN'] = 'https://payroll.example';
});

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));

import { Buffer as PolyfillBuffer } from 'buffer/';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

import { newSecret } from 'midnight-identity/keys/derivation';
import type { Passkey } from 'midnight-identity/passkey/verify';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import { READY_PING } from 'midnight-identity/profile/channel';
import { openTheStore } from 'vaults-web-shared/the-wallets-store.js';

import { App } from '../app.js';
import { SessionProvider } from '../session.js';
import { aFreshBrowser, aWalletHere } from '../testing/wallets-here.js';
import { ApproveEntry } from './approve-entry.js';

const NOW = 1_755_000_000_000;
const ASKER = 'https://payroll.example';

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

/** What the page that opened this window would receive. */
let posted: { message: unknown; target: string }[] = [];

/** jsdom has no opener, and the opener is the entire conversation. */
const withAnOpener = (): void => {
  posted = [];
  Object.defineProperty(window, 'opener', {
    configurable: true,
    value: {
      postMessage: (message: unknown, target: string) => {
        posted.push({ message, target });
      }
    }
  });
};

beforeEach(async () => {
  cleanup();
  window.location.hash = '#/approve';
  await aFreshBrowser();
  withAnOpener();
});

const mount = (): void => {
  render(
    <SessionProvider>
      <App />
    </SessionProvider>
  );
};

describe('a window opened for a request, with no wallet in it', () => {
  it('SAYS SO, AND OFFERS TO MAKE ONE HERE', () => {
    /* The ordinary welcome says nothing of the page that waits behind this window. */
    mount();
    expect(screen.getByText('You have no wallet yet.')).toBeTruthy();
    expect(screen.getByText('Create your wallet')).toBeTruthy();
    expect(screen.queryByText('Your wallet on Midnight.')).toBeNull();
    /* And where the offer they were reading has gone: nowhere. */
    expect(screen.getByText(/still open behind this window/)).toBeTruthy();
  });

  it('BRINGS ONE HERE IN A TAB OF ITS OWN, SO THE ASK IS STILL WAITING', () => {
    mount();
    const links = ['Get it back', 'Add it from another device'].map((name) => screen.getByRole('link', { name }));
    /* RED WHEN: the way back takes the ask away, or is refused inside the page's frame. */
    expect(links.map((link) => [link.getAttribute('href'), link.getAttribute('target')])).toEqual([
      ['https://identity.payroll.example/#/recover', '_blank'],
      ['https://identity.payroll.example/#/add-device', '_blank']
    ]);
    expect(links.map((link) => link.getAttribute('rel'))).toEqual(['noopener noreferrer', 'noopener noreferrer']);
  });

  it('TELLS IT THE SAME WHERE THE WALLETS CANNOT BE READ, SINCE AN ASK MAY NEED NONE', async () => {
    openTheStore(() => {
      throw new DOMException('', 'SecurityError');
    });
    mount();
    await screen.findByText('This browser will not open your wallet');
    // RED WHEN: a page's ask waits for wallets that are not read, or cannot be
    expect(posted.map((p) => p.message)).toContainEqual({ schema: READY_PING });
  });

  it('AND TELLS THE ASKING PAGE A WALLET IS LISTENING, SO THE OFFER IS NOT LOST', () => {
    /* The page gives up after twenty seconds with no word. The word carries one constant, and goes only to the page
     * the wallet was built to answer. */
    mount();
    expect(posted.map((p) => p.message)).toContainEqual({ schema: READY_PING });
    /* RED WHEN: the ready ping goes to `*`, so any page that opened the wallet learns it is listening. */
    expect(posted.map((p) => p.target)).toEqual(posted.map(() => ASKER));
    expect(posted.map((p) => p.message)).toEqual(posted.map(() => ({ schema: READY_PING })));
  });

  it('AND A BROWSER THAT HAS A WALLET STILL GETS ITS OWN SCREEN, LISTENING TOO', async () => {
    /* A locked wallet tells the page too: its entry screen stays as it is. */
    await aWalletHere({ secret: newSecret(), passkeys: [passkeyFixture('cred-1')] });
    mount();
    await waitFor(() => {
      if (!screen.queryByText('Welcome back.')) throw new Error('waiting');
    });
    expect(screen.queryByText('You have no wallet yet.')).toBeNull();
    expect(posted.map((p) => p.message)).toContainEqual({ schema: READY_PING });
  });

  it('NAMES THE PAGE THAT ASKED BY THE ORIGIN THE BROWSER OBSERVED', async () => {
    /* The origin is a fact the browser filled in; the name is the page's own claim, and nothing here lets a person
     * weigh it. */
    const handlers: ((event: MessageEvent) => void)[] = [];
    const opener = {
      postMessage: () => {
        /* not read here */
      }
    };
    const view: ChannelWindow = {
      opener: opener as ChannelWindow['opener'],
      addEventListener: (_t, h) => {
        handlers.push(h);
      },
      removeEventListener: () => {
        /* torn down by cleanup */
      }
    };
    render(
      <SessionProvider>
        <ApproveEntry phase={{ name: 'welcome' }} entry={null} view={view} now={() => NOW} embedder={ASKER} />
      </SessionProvider>
    );
    for (const h of handlers) {
      h(
        messageFrom(opener, ASKER, {
          schema: 'midnight-identity/disclosure-request/v1',
          kind: 'sign-in',
          requester: { name: 'Something Else Entirely', rdns: 'example.payroll' },
          purpose: 'So we know it is you.',
          nonce: 'n1',
          expiresAt: NOW + 60_000
        })
      );
    }
    await waitFor(() => {
      if (!screen.queryByText(new RegExp(ASKER))) throw new Error('waiting');
    });
    expect(screen.queryByText(/Something Else Entirely/)).toBeNull();
  });
});
