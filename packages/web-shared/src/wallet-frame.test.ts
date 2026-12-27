import { READY_PING } from 'midnight-identity/profile/channel';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FrameElement } from './wallet-frame.js';
import {
  closeWalletFrame,
  mountWalletFrame,
  onWalletFrame,
  WALLET_FRAME_ALLOW,
  walletFrameState,
  walletInThisPage
} from './wallet-frame.js';
import { askWallet } from './wallet-sign-in.js';

// The frame host without a browser: a handle's messages come from the frame's window, closing it empties and hides the
// frame, and a newer ask that takes the frame closes the handle before it.

const nothing = (): void => undefined;

const aFrame = () => {
  const posted: { message: unknown; target: string }[] = [];
  const contentWindow = {
    postMessage: (message: unknown, target: string) => {
      posted.push({ message, target });
    }
  };
  const element: FrameElement & { focused: number } = {
    src: '',
    contentWindow,
    focused: 0,
    focus() {
      this.focused += 1;
    }
  };
  return { element, contentWindow, posted };
};

const aPage = () => ({
  addEventListener: nothing,
  removeEventListener: nothing,
  setTimeout: () => 0,
  clearTimeout: nothing
});

afterEach(() => {
  closeWalletFrame();
  mountWalletFrame(null);
});

describe('the wallet in this page', () => {
  it('delegates to the frame a passkey and copying, and nothing else', () => {
    /* RED WHEN: the frame may do more than the wallet needs, or the wallet's Copy beside an invitation's link is refused by the browser. */
    expect(WALLET_FRAME_ALLOW).toBe('publickey-credentials-get; publickey-credentials-create; clipboard-write');
  });

  it('REFUSES to open with no frame mounted, rather than handing back something to wait on', () => {
    expect(walletInThisPage(aPage()).open('https://wallet.example/?ask=1#/approve', 'n')).toBeNull();
    expect(walletFrameState()).toBe('away');
  });

  it('OPENS by pointing the frame at the wallet and showing it; messages come FROM the frame window', () => {
    const { element, contentWindow, posted } = aFrame();
    mountWalletFrame(element);
    const seen: string[] = [];
    const stop = onWalletFrame((state) => seen.push(state));
    const handle = walletInThisPage(aPage()).open('https://wallet.example/?ask=1#/approve', 'n')!;
    expect(element.src).toBe('https://wallet.example/?ask=1#/approve');
    expect(walletFrameState()).toBe('asking');
    expect(seen).toEqual(['asking']);
    expect(handle.messageSource).toBe(contentWindow);
    expect(handle.closed).toBe(false);
    handle.postMessage({ hello: 1 }, 'https://wallet.example');
    expect(posted).toEqual([{ message: { hello: 1 }, target: 'https://wallet.example' }]);
    handle.focus?.();
    expect(element.focused).toBe(1);
    stop();
  });

  it('CLOSING empties the frame and hides it - a hidden frame holding a live wallet is not closed', () => {
    const { element } = aFrame();
    mountWalletFrame(element);
    const handle = walletInThisPage(aPage()).open('https://wallet.example/?ask=1#/approve', 'n')!;
    handle.close?.();
    expect(element.src).toBe('about:blank');
    expect(walletFrameState()).toBe('away');
    expect(handle.closed).toBe(true);
  });

  it('an OLDER ask closing late does not put away the newer one a person is reading', () => {
    const { element } = aFrame();
    mountWalletFrame(element);
    const host = walletInThisPage(aPage());
    const first = host.open('https://wallet.example/?ask=1#/approve', 'n')!;
    const second = host.open('https://wallet.example/?ask=2#/approve', 'n')!;
    expect(first.closed, 'a handle a newer ask replaced is not still open').toBe(true);
    first.leftToRead?.();
    /* RED WHEN: an older ask ending late says a newer one, still under way, is over. */
    expect(walletFrameState()).toBe('asking');
    first.close?.();
    expect(walletFrameState()).toBe('asking');
    expect(element.src).toBe('https://wallet.example/?ask=2#/approve');
    expect(second.closed).toBe(false);
  });

  it('UNMOUNTING the frame takes the wallet with it', () => {
    const { element } = aFrame();
    mountWalletFrame(element);
    const handle = walletInThisPage(aPage()).open('https://wallet.example/?ask=1#/approve', 'n')!;
    mountWalletFrame(null);
    expect(walletFrameState()).toBe('away');
    expect(handle.closed).toBe(true);
  });
});

describe('an ask, spoken through the frame', () => {
  it("HEARS the frame's own window, posts the ask to it, and takes its answer - and nothing else", async () => {
    const WALLET = 'https://identity.payroll.example';
    const { element, contentWindow, posted } = aFrame();
    mountWalletFrame(element);
    const handlers: ((e: MessageEvent) => void)[] = [];
    const page = {
      ...aPage(),
      addEventListener: (_t: 'message', h: (e: MessageEvent) => void) => {
        handlers.push(h);
      }
    };
    const say = (source: unknown, data: unknown, origin = WALLET) =>
      handlers.forEach((h) =>
        h(Object.defineProperty(new MessageEvent('message', { origin, data }), 'source', { value: source }))
      );

    const asked = askWallet(walletInThisPage(page), WALLET, { schema: 'an-ask' });
    /* a window that is not the frame's, at the wallet's origin, is not the wallet */
    say({ postMessage: nothing }, { schema: READY_PING });
    expect(posted).toEqual([]);
    say(contentWindow, { schema: READY_PING });
    expect(posted).toEqual([{ message: { schema: 'an-ask' }, target: WALLET }]);
    say(contentWindow, { schema: 'an-answer' });
    expect(await asked).toEqual({ schema: 'an-answer' });
    /* and the wallet is put away once it has answered */
    expect(walletFrameState()).toBe('away');
    expect(element.src).toBe('about:blank');
  });
});

describe("the product's journeys default to the wallet in this page", () => {
  it("SIGNING IN with no window handed in points THIS PAGE'S frame at the wallet, and opens no window", async () => {
    const { element } = aFrame();
    mountWalletFrame(element);
    const opened: string[] = [];
    vi.stubGlobal('window', {
      ...aPage(),
      location: { origin: 'https://app.payroll.example' },
      open: (u: string) => {
        opened.push(u);
        return null;
      }
    });
    vi.stubGlobal('fetch', () => new Promise(nothing));
    try {
      const keyring = await import('./keyring.js');
      void keyring.signInWithWallet('https://identity.payroll.example').catch(nothing);
      expect(element.src).toMatch(/^https:\/\/identity\.payroll\.example\/\?ask=\d+#\/approve$/);
      expect(opened, 'a window was opened instead').toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
