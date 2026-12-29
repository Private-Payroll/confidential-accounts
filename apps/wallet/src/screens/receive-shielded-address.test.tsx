// @vitest-environment jsdom
import { ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import { MidnightBech32m, ShieldedAddress, UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromSecret, newSecret } from 'midnight-identity';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { beforeEach, describe, expect, it } from 'vitest';

import { MAIN_ACCOUNT } from '../accounts/subwallets.js';
import { NETWORK } from '../config.js';
import { cleanup, fireEvent, render, screen, waitFor } from '../testing/render.js';
import { aFreshBrowser, loadedAgain } from '../testing/wallets-here.js';
import { Home } from './home.js';

let browser: TestBrowser;

/* jsdom is its own realm; see `home.test.tsx` for why the polyfill. */
(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

let clipboard: string[] = [];

beforeEach(async () => {
  cleanup();
  browser = await aFreshBrowser();
  clipboard = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        clipboard.push(text);
      }
    }
  });
});

/** Opens Receive and presses one of its copy controls; returns what was copied. */
async function copied(kind: 'shielded' | 'unshielded'): Promise<string> {
  const before = clipboard.length;
  fireEvent.click(screen.getByText(`Copy the ${kind} address`));
  await waitFor(() => expect(clipboard.length).toBe(before + 1));
  return clipboard[clipboard.length - 1]!;
}

describe('the shielded receiving address a wallet shows and copies', () => {
  it('decodes as a ShieldedAddress for THIS wallet, and is not the public address', async () => {
    const secret = newSecret();
    const identity = identityFromSecret(secret);
    render(<Home identity={identity} secret={secret} />);
    fireEvent.click(screen.getByText('Receive'));

    const shielded = await copied('shielded');
    const unshielded = await copied('unshielded');

    /* RED WHEN the shielded copy control is handed the public address: the
     * public string is `mn_addr_...` and does not decode as a shield-addr. */
    const decoded = MidnightBech32m.parse(shielded).decode(ShieldedAddress, NETWORK);

    /* RED WHEN: the address is built from any key but the main wallet's own zswap key, derived here and not by the screen's helper. */
    const keys = ZswapSecretKeys.fromSeed(identity.moneyAt(MAIN_ACCOUNT).zswap);
    expect(decoded.coinPublicKey.toHexString()).toBe(keys.coinPublicKey);
    expect(decoded.encryptionPublicKey.toHexString()).toBe(keys.encryptionPublicKey);

    /* RED WHEN both copy controls are handed the same string. */
    expect(shielded).not.toBe(unshielded);
    /* And the other one really is the public kind, so the two are not merely
     * different but different in kind. */
    expect(() => MidnightBech32m.parse(unshielded).decode(UnshieldedAddress, NETWORK)).not.toThrow();
    expect(() => MidnightBech32m.parse(unshielded).decode(ShieldedAddress, NETWORK)).toThrow();

    /* RED WHEN the full address a person reads differs from the one copied. */
    const full = document.querySelector('[data-addr="shielded"] .address-full');
    expect(full?.textContent).toBe(shielded);
  });

  it('says only what a private payment hides, and that a public mint shows its amount', () => {
    /* RED WHEN: it no longer says what a private payment hides, or that a public mint to the address shows its amount. */
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    fireEvent.click(screen.getByText('Receive'));
    const says = document.querySelector('[data-addr="shielded"]')?.textContent ?? '';
    expect(says).toMatch(/A private payment to this address hides its amount on the chain/u);
    expect(says).toMatch(/A public mint to it shows its amount/u);
    expect(says).not.toMatch(/Amounts and parties stay hidden on the chain/u);
  });

  it("in a subwallet, is that subwallet's own address, not the main wallet's", async () => {
    /* RED WHEN: another wallet's address is shown than the one that is open, and coins land where nobody is looking. */
    const secret = newSecret();
    const identity = identityFromSecret(secret);
    render(<Home identity={identity} secret={secret} />);
    fireEvent.click(screen.getByText('Switch wallet'));
    const row = [...document.querySelectorAll<HTMLElement>('[data-wallet-row]')].find((r) =>
      r.textContent?.includes('Subwallet 1')
    );
    expect(row).toBeTruthy();
    fireEvent.click(row!);
    fireEvent.click(screen.getByText('Receive'));
    const shielded = await copied('shielded');
    const decoded = MidnightBech32m.parse(shielded).decode(ShieldedAddress, NETWORK);
    const slot = ZswapSecretKeys.fromSeed(identity.moneyAt(1).zswap);
    const main = ZswapSecretKeys.fromSeed(identity.moneyAt(MAIN_ACCOUNT).zswap);
    expect(decoded.coinPublicKey.toHexString()).toBe(slot.coinPublicKey);
    expect(decoded.coinPublicKey.toHexString()).not.toBe(main.coinPublicKey);
  });

  it('is a different address for a different wallet', async () => {
    /* RED WHEN: two wallets show one address. */
    const first = newSecret();
    render(<Home identity={identityFromSecret(first)} secret={first} />);
    fireEvent.click(screen.getByText('Receive'));
    const a = await copied('shielded');
    cleanup();
    await loadedAgain(browser);

    const second = newSecret();
    render(<Home identity={identityFromSecret(second)} secret={second} />);
    fireEvent.click(screen.getByText('Receive'));
    const b = await copied('shielded');

    expect(a).not.toBe(b);
    const keysB = ZswapSecretKeys.fromSeed(identityFromSecret(second).moneyAt(MAIN_ACCOUNT).zswap);
    expect(MidnightBech32m.parse(b).decode(ShieldedAddress, NETWORK).coinPublicKey.toHexString()).toBe(
      keysB.coinPublicKey
    );
  });
});
