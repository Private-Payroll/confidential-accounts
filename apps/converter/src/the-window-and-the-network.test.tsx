// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { KitProvider, languagesFrom } from 'vaults-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { shownNetwork } from '../network-setting.js';
import { WalletWindow } from './components/wallet-window.js';
import english from './locales/en.json';
import { draw } from './testing/stand-ins.js';

/** What the wallet's window says once its action is over, and what the page says of the network it was built for. */

const frame = vi.hoisted(() => ({ state: 'asking' }));
vi.mock('vaults-web-shared/wallet-frame.js', () => ({
  framesIn: () => () => null,
  mountWalletFrame: () => undefined,
  onWalletFrame: () => () => undefined,
  walletFrameState: () => frame.state,
  closeWalletFrame: () => undefined
}));

afterEach(cleanup);

describe("the wallet's window", () => {
  /* RED WHEN: a window whose action has ended still asks for an approval. */
  it('once the action is over, says to read and close it', () => {
    frame.state = 'over';
    const languages = languagesFrom({ './locales/en.json': english });
    render(createElement(KitProvider, { languages }, createElement(WalletWindow, { onClose: () => undefined })));
    screen.getByRole('dialog', { name: 'Your wallet is done' });
    screen.getByText('Read what it says, then close it.');
  });
});

describe('the network the page is built for', () => {
  /* RED WHEN: a build where money is real shows the test list, or the badge of a test network. */
  it('is read, and never typed', () => {
    expect(shownNetwork('preprod')).toEqual({
      test: true,
      label: 'Midnight Preprod',
      listPath: '/tokens/preprod.json'
    });
    expect(shownNetwork('mainnet')).toMatchObject({ test: false, listPath: null });
    expect(shownNetwork('preview')).toMatchObject({ test: true, listPath: null });
  });

  /* RED WHEN: the page links to a list it does not serve, or calls real money test tokens. */
  it('with real money and no list shows neither badge nor link', () => {
    draw({ network: { test: false, label: 'Midnight', listPath: null } });
    expect(screen.queryByRole('link', { name: 'The token list' })).toBeNull();
    expect(screen.queryByText(/test tokens/u)).toBeNull();
  });
});
