// @vitest-environment jsdom
import { newSecret } from 'midnight-identity/keys/derivation';
import type { Placement } from 'midnight-identity/recovery/pieces';
import { splitSecret } from 'midnight-identity/recovery/pieces';
import { beforeEach, describe, expect, it } from 'vitest';

import { placePieces } from '../accounts/pieces.js';
import { openWalletId } from '../accounts/wallets-held.js';
import { SessionProvider } from '../session.js';
import { cleanup, fireEvent, render, screen } from '../testing/render.js';
import { aFreshBrowser, aWalletHere } from '../testing/wallets-here.js';
import { Broken } from './broken.js';

/* The screen whose button forgets a wallet: where its pieces are must be copied first, and a wallet with none is
 * not left at a dead end. */

const PLACEMENTS: readonly Placement[] = [
  { label: 'My Google account', holder: 'google:me' },
  { label: 'Printed card', holder: 'paper' },
  { label: 'Old laptop', holder: 'device:old' }
];

const WHY = /the key that unlocks it is missing or does not fit/u;

const mount = (): void => {
  render(
    <SessionProvider>
      <Broken walletId={openWalletId()} code="unopenable" />
    </SessionProvider>
  );
};

beforeEach(async () => {
  cleanup();
  await aFreshBrowser();
});

describe('the broken screen with a piece map on record', () => {
  beforeEach(async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    await placePieces(secret, await splitSecret(secret, PLACEMENTS, 2), {
      'google:me': 'never',
      paper: null,
      'device:old': 'never'
    });
  });

  it('shows the map, with copy and download', () => {
    mount();
    expect(screen.getByText('Where your pieces are')).toBeTruthy();
    expect(screen.getByText('My Google account')).toBeTruthy();
    expect(screen.getByText('Copy this list')).toBeTruthy();
    expect(screen.getByText('Download it')).toBeTruthy();
  });

  it('finally live: the destructive door sits BEHIND the take-a-copy gate', () => {
    /* Nothing is forgotten until a copy of the list is said to be taken, and then only after a second yes. */
    mount();
    expect(screen.queryByText('Start over…')).toBeNull();
    expect(screen.queryByText('Forget this wallet')).toBeNull();
    fireEvent.click(screen.getByText('I have taken a copy of the list'));
    expect(screen.getByText('Start over…')).toBeTruthy();
    fireEvent.click(screen.getByText('Start over…'));
    expect(screen.getByText('Forget this wallet')).toBeTruthy();
    expect(screen.getByText(/Without one of them the\s+money is lost for good/)).toBeTruthy();
    fireEvent.click(screen.getByText('Keep it'));
    expect(screen.queryByText('Forget this wallet')).toBeNull();
  });

  it('says why it cannot be opened', () => {
    mount();
    expect(screen.getByText(WHY)).toBeTruthy();
  });
});

describe('the broken screen beside other wallets', () => {
  it('lists them, so one damaged wallet hides no healthy one', async () => {
    const [healthy] = [await aWalletHere({ name: 'Rent money' }), await aWalletHere({ name: 'Company' })];
    mount();
    /* RED WHEN: the only doors beside a damaged wallet are to recover it or to forget it. */
    expect(screen.getByText('Rent money')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Rent money|Open/ }));
    expect(openWalletId()).toBe(healthy);
  });
});

describe('the broken screen with nothing on record', () => {
  it('shows no map and no claim that one exists', () => {
    mount();
    expect(screen.queryByText('Where your pieces are')).toBeNull();
    expect(screen.queryByText(/the only note of where your pieces are/)).toBeNull();
  });

  it('offers start-over: nothing to destroy must mean a working door', () => {
    mount();
    expect(screen.getByText('Start over…')).toBeTruthy();
  });

  it('start-over is a second, explicit step that can be backed out of', () => {
    mount();
    /* No take-a-copy gate: there is no list to copy. */
    expect(screen.queryByText(/taken a copy of the list/)).toBeNull();
    fireEvent.click(screen.getByText('Start over…'));
    expect(screen.getByText('Forget this wallet')).toBeTruthy();
    expect(screen.getByText(/Without one of them the\s+money is lost for good/)).toBeTruthy();
    fireEvent.click(screen.getByText('Keep it'));
    expect(screen.queryByText('Forget this wallet')).toBeNull();
  });
});
