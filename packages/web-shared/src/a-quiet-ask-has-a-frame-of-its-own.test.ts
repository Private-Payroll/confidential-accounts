// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { mountWalletFrame, walletFrameState } from './wallet-frame.js';
import { walletQuietlyInThisPage } from './wallet-quiet-frame.js';

const nothing = (): void => undefined;

afterEach(() => {
  mountWalletFrame(null);
});

describe('the wallet asked for public facts, in a frame nobody sees', () => {
  it('OPENS a hidden frame of its own for each ask, never the frame the person sees, and takes it away when the ask ends', () => {
    const seen: string[] = [];
    mountWalletFrame((url) => {
      seen.push(url);
      return { contentWindow: null, remove: nothing, addEventListener: nothing };
    });
    const quiet = walletQuietlyInThisPage({
      addEventListener: nothing,
      removeEventListener: nothing,
      setTimeout: () => 0,
      clearTimeout: nothing
    });
    const one = quiet.open('https://wallet.example/?ask=1#/approve', 'n')!;
    const two = quiet.open('https://wallet.example/?ask=2#/approve', 'n')!;
    /* RED WHEN: a holders ask shows the wallet, or navigates the frame a person may be reading another ask in. */
    expect(walletFrameState()).toBe('away');
    expect(seen).toEqual([]);
    /* RED WHEN: two quiet asks share one frame, so the second cuts the first off. */
    const made = [...document.querySelectorAll('iframe')];
    expect(made).toHaveLength(2);
    expect(made[0]!.src).toBe('https://wallet.example/?ask=1#/approve');
    expect(made[1]!.src).toBe('https://wallet.example/?ask=2#/approve');
    /* RED WHEN: the frame can be seen, focused or read out by assistive technology. */
    expect(
      made.every(
        (f) =>
          f.hidden &&
          f.getAttribute('aria-hidden') === 'true' &&
          f.getAttribute('tabindex') === '-1' &&
          f.style.display === 'none'
      )
    ).toBe(true);
    /* RED WHEN: an ask listens for its answer from another ask's frame. */
    expect(one.messageSource).toBe(made[0]!.contentWindow);
    expect(two.messageSource).toBe(made[1]!.contentWindow);
    one.close!();
    /* RED WHEN: an ask that ended leaves its frame, holding a live wallet, in the page. */
    expect(made[0]!.isConnected).toBe(false);
    expect(one.closed).toBe(true);
    expect(made[1]!.isConnected).toBe(true);
    expect(two.closed).toBe(false);
  });
});
