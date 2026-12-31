// @vitest-environment jsdom
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromSecret, newSecret } from 'midnight-identity';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BalanceEnginesContext } from '../chain/balance-context.js';
import type { BalanceEngine } from '../chain/balance-state.js';
import { cleanup, fireEvent, render, screen } from '../testing/render.js';

/* On a network that gives no test money away, the home screen says nothing of a faucet. A network record with none
 * stands in for the real one. */

vi.mock('./network-words.js', () => ({ NETWORK_LABEL: 'Midnight Preprod', FAUCET_NAME: null }));

import { openReceive } from '../testing/receive-opened.js';
import { aFreshBrowser } from '../testing/wallets-here.js';
import { Home } from './home.js';

/* jsdom is its own realm; see `home.test.tsx` for why the polyfill. */
(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

beforeEach(async () => {
  cleanup();
  await aFreshBrowser();
});

describe('the home screen on a network with no faucet', () => {
  it('the Receive popup tells where ordinary transfers pay, and names no faucet', () => {
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    openReceive();
    const popup = document.querySelector('[role="dialog"]')!;
    /* RED WHEN the faucet sentence is shown whatever the record says. */
    expect(popup.textContent).toMatch(/Ordinary NIGHT transfers pay here\./);
    expect(popup.textContent).not.toMatch(/faucet/i);
  });

  it('the unshielded line is titled without the faucet', () => {
    const secret = newSecret();
    const syncs: BalanceEngine = (_identity, _account, tell) => {
      tell({ name: 'synced', night: 1_000_000n, asOf: Date.now(), others: {} });
      return () => undefined;
    };
    const inert: BalanceEngine = () => () => undefined;
    render(
      <BalanceEnginesContext.Provider value={{ shielded: inert, unshielded: syncs, dust: inert }}>
        <Home identity={identityFromSecret(secret)} secret={secret} />
      </BalanceEnginesContext.Provider>
    );
    fireEvent.click(screen.getByText('Check the balance'));
    /* RED WHEN the title names the faucet whatever the record says. */
    expect(screen.getByText('Unshielded NIGHT: ordinary transfers')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/faucet/i);
  });
});
