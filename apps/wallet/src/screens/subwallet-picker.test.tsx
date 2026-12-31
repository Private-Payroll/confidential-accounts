// @vitest-environment jsdom
import { Buffer as PolyfillBuffer } from 'buffer/';
import type { Placement, Secret } from 'midnight-identity';
import { identityFromSecret, newSecret, splitSecret } from 'midnight-identity';
import { walletIdOf, WalletKinds } from 'midnight-identity/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { piecesOf, placePieces } from '../accounts/pieces.js';
import { nameAccount, namesOf, openAccount } from '../accounts/wallet-names.js';
import { PieceMap } from '../components/piece-map.js';
import { NETWORK } from '../config.js';
import { openReceive } from '../testing/receive-opened.js';
import { act, cleanup, fireEvent, render, screen, waitFor } from '../testing/render.js';
import { aFreshBrowser, aWalletHere, rowPut } from '../testing/wallets-here.js';
import { Home } from './home.js';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const NOTICE = 'This wallet has no way back yet.';

const barName = (container: HTMLElement): string | null =>
  container.querySelector('[data-wallet-name]')?.textContent ?? null;
const ownerName = (container: HTMLElement): string | null =>
  container.querySelector('.wallet-owner strong')?.textContent ?? null;
const hero = (container: HTMLElement): HTMLElement => container.querySelector<HTMLElement>('[data-hero]')!;

function closeReceive(): void {
  fireEvent.click(document.querySelector<HTMLElement>('[data-slot="dialog-close"]')!);
}
/** Open Receive, read, close, for the assertions that only need the value. */
function inReceive<T>(read: () => T): T {
  openReceive();
  const value = read();
  closeReceive();
  return value;
}

/* The SHIELDED short form, the popup shows two addresses, so the
 * helpers say which one they read rather than trusting document order. */
const shortAddress = (): string =>
  inReceive(() => document.querySelector('[data-addr="shielded"] .address-short')?.textContent ?? '');
const shortNightAddress = (): string =>
  inReceive(() => document.querySelector('[data-addr="unshielded"] .address-short')?.textContent ?? '');

const rows = (): readonly HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-wallet-row]')];

function openPicker(): void {
  fireEvent.click(screen.getByText('Switch wallet'));
  expect(rows().length).toBeGreaterThan(0);
}

function switchTo(label: string): void {
  openPicker();
  const row = rows().find((r) => r.textContent?.includes(label));
  expect(row).toBeTruthy();
  fireEvent.click(row!);
}

function renderHome(secret: Secret): ReturnType<typeof render> {
  return render(<Home identity={identityFromSecret(secret)} secret={secret} />);
}

const writeText = vi.fn(() => Promise.resolve());

beforeEach(async () => {
  cleanup();
  writeText.mockClear();
  await aFreshBrowser();
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    value: { writeText },
    configurable: true
  });
});

describe('the picker after unlock, and instant switching', () => {
  it('opens into the main wallet and says so on the address card', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    const { container } = renderHome(secret);
    expect(barName(container)).toBe('Main wallet');
    expect(ownerName(container)).toBe('Main wallet');
    expect(hero(container).getAttribute('data-account')).toBe('0');
  });

  it('switches instantly, and the screen visibly becomes another wallet', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    const { container } = renderHome(secret);
    const before = shortAddress();
    const beforeNight = shortNightAddress();
    const hueBefore = hero(container).style.getPropertyValue('--wallet-hue');

    switchTo('Subwallet 1');

    /* Not the same screen with different numbers on it: the name, the slot
     * frame's colour, the data-account and the address ALL change. */
    expect(barName(container)).toBe('Subwallet 1');
    expect(ownerName(container)).toBe('Subwallet 1');
    expect(hero(container).getAttribute('data-account')).toBe('1');
    expect(hero(container).style.getPropertyValue('--wallet-hue')).not.toBe(hueBefore);
    expect(shortAddress()).not.toBe(before);
    /* BOTH addresses become the other wallet's, an unshielded string left
     * behind on a switch is the pay-into-the-wrong-wallet failure. */
    expect(shortNightAddress()).not.toBe(beforeNight);
    /* And the switch is announced for a screen reader. */
    expect(screen.getByText('Now showing Subwallet 1')).toBeTruthy();
  });

  it('every subwallet is a different address, and the main wallet comes back unchanged', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    renderHome(secret);
    const main = shortAddress();
    const seen = new Set<string>([main]);
    for (const label of ['Subwallet 1', 'Subwallet 2', 'Subwallet 3']) {
      switchTo(label);
      seen.add(shortAddress());
    }
    expect(seen.size).toBe(4);
    switchTo('Main wallet');
    expect(shortAddress()).toBe(main);
  });
});

describe('the slots always exist and are always offered', () => {
  it('offers five up front and every one of the ten behind “Show more”, named or not', async () => {
    /* The recovery story: a fresh browser, the secret just rebuilt, NO names
     * anywhere, and subwallet 7 with money in it must be reachable. */
    const secret = newSecret();
    await aWalletHere({ secret });
    renderHome(secret);
    openPicker();
    expect(rows()).toHaveLength(1 + 5);

    fireEvent.click(screen.getByText('Show every slot'));
    const all = rows();
    expect(all).toHaveLength(1 + 10);
    /* RED WHEN: a slot that may hold money is not offered. */
    expect(all.map((r) => r.getAttribute('data-account'))).toEqual([
      '0',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10'
    ]);
  });

  it('the tenth slot works like the first', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    const { container } = renderHome(secret);
    openPicker();
    fireEvent.click(screen.getByText('Show every slot'));
    const last = rows().find((r) => r.getAttribute('data-account') === '10');
    fireEvent.click(last!);
    expect(barName(container)).toBe('Subwallet 10');
    expect(shortAddress()).toMatch(new RegExp(`^mn_shield-addr_${NETWORK}1`));
  });
});

describe('names are decoration, and they travel with the address', () => {
  it('renaming shows on the bar, the picker, the address card, and empties back to the slot', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    const { container } = renderHome(secret);
    switchTo('Subwallet 1');

    fireEvent.click(screen.getByLabelText('Name this wallet'));
    fireEvent.change(screen.getByLabelText('A name for subwallet 1'), {
      target: { value: '  Client money  ' }
    });
    fireEvent.click(screen.getByText('Save the name'));
    await waitFor(() => expect(screen.queryByText('Save the name')).toBeNull());

    expect(barName(container)).toBe('Client money');
    expect(ownerName(container)).toBe('Client money');
    /* The slot's own identity stays visible next to the person's name. */
    expect(screen.getAllByText('subwallet 1').length).toBeGreaterThan(0);

    openPicker();
    expect(rows().some((r) => r.textContent?.includes('Client money'))).toBe(true);
    fireEvent.click(rows().find((r) => r.textContent?.includes('Client money'))!);

    /* An empty name is not a deleted wallet: the slot falls back to its own
     * fixed name and stays exactly where it was. */
    fireEvent.click(screen.getByLabelText('Rename this wallet'));
    fireEvent.change(screen.getByLabelText('A name for subwallet 1'), {
      target: { value: '' }
    });
    fireEvent.click(screen.getByText('Save the name'));
    await waitFor(() => expect(screen.queryByText('Save the name')).toBeNull());
    expect(barName(container)).toBe('Subwallet 1');
  });

  it('the name is in the copy confirmation and the reveal, not only on the card', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    renderHome(secret);
    switchTo('Subwallet 2');
    fireEvent.click(screen.getByLabelText('Name this wallet'));
    fireEvent.change(screen.getByLabelText('A name for subwallet 2'), {
      target: { value: 'Rent' }
    });
    fireEvent.click(screen.getByText('Save the name'));
    await waitFor(() => expect(screen.queryByText('Save the name')).toBeNull());

    openReceive();
    fireEvent.click(screen.getByText('Copy the shielded address'));
    /* The slot goes with the name, since two may share one, and the kind too, since two addresses can be copied. */
    expect(await screen.findByText('Copied: the shielded address of Rent (subwallet 2)')).toBeTruthy();

    fireEvent.click(document.querySelector('[data-addr="shielded"] details summary')!);
    expect(screen.getByText(/The full shielded address of Rent \(subwallet 2\):/)).toBeTruthy();
    /* And what went to the clipboard is the full address shown in the
     * reveal: the name decorates, the address is the value. */
    const full = document.querySelector('[data-addr="shielded"] .address-full')?.textContent;
    expect(writeText).toHaveBeenCalledWith(full);
    expect(full).toMatch(new RegExp(`^mn_shield-addr_${NETWORK}1`));

    /* The unshielded block holds the same rule for ITS string. */
    fireEvent.click(screen.getByText('Copy the unshielded address'));
    expect(await screen.findByText('Copied: the unshielded address of Rent (subwallet 2)')).toBeTruthy();
    const unshielded = document.querySelector('[data-addr="unshielded"] .address-full')?.textContent;
    expect(writeText).toHaveBeenCalledWith(unshielded);
    expect(unshielded).toMatch(new RegExp(`^mn_addr_${NETWORK}1`));
  });

  it('opens into the last-used wallet next time', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    const first = renderHome(secret);
    switchTo('Subwallet 3');
    expect(barName(first.container)).toBe('Subwallet 3');
    first.unmount();

    const second = renderHome(secret);
    expect(barName(second.container)).toBe('Subwallet 3');
  });
});

describe('another account’s record is not this one’s', () => {
  it('neither names nor the last-used slot carry over to a different secret', async () => {
    const stranger = await aWalletHere();
    await nameAccount(stranger, 3, 'Savings');
    openAccount(stranger, 3);

    const mine = newSecret();
    const { container } = renderHome(mine);
    expect(barName(container)).toBe('Main wallet');
    openPicker();
    expect(rows().some((r) => r.textContent?.includes('Savings'))).toBe(false);
  });

  it('a damaged record is an absence, never a dead end: names are losable by design', async () => {
    const secret = newSecret();
    await rowPut(await aWalletHere({ secret }), WalletKinds.names, 'not names');
    const { container } = renderHome(secret);
    expect(barName(container)).toBe('Main wallet');
    /* And the wallet works on: renaming writes a fresh record. */
    switchTo('Subwallet 1');
    fireEvent.click(screen.getByLabelText('Name this wallet'));
    fireEvent.change(screen.getByLabelText('A name for subwallet 1'), {
      target: { value: 'Groceries' }
    });
    fireEvent.click(screen.getByText('Save the name'));
    await waitFor(() => expect(screen.queryByText('Save the name')).toBeNull());
    expect(barName(container)).toBe('Groceries');
  });
});

describe('securing is about the secret, and the screen says so', () => {
  const PLACEMENTS: readonly Placement[] = [
    { label: 'My Google account', holder: 'google:me' },
    { label: 'Printed card', holder: 'paper' },
    { label: 'Old laptop', holder: 'device:old' }
  ];

  it('the tick stays one tick, per secret, never per subwallet, and says it covers them all', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    await placePieces(secret, await splitSecret(secret, PLACEMENTS, 2), {
      'google:me': 'never',
      paper: null,
      'device:old': 'never'
    });
    renderHome(secret);
    switchTo('Subwallet 1');
    /* On a subwallet, the SAME record shows: the tick is a fact about the
     * secret, and switching wallets must not flicker it. */
    expect(screen.getByText('This wallet has recovery pieces')).toBeTruthy();
    expect(screen.getByText(/These pieces cover every subwallet too/)).toBeTruthy();
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});

describe('two wallets, one name, on the screen', () => {
  async function nameCurrent(value: string): Promise<void> {
    fireEvent.click(screen.getByLabelText('Name this wallet'));
    const input = screen.getByPlaceholderText(/Subwallet \d+/);
    fireEvent.change(input, { target: { value } });
    fireEvent.click(screen.getByText('Save the name'));
    await waitFor(() => expect(screen.queryByText('Save the name')).toBeNull());
  }

  it('the copy confirmation tells them apart by slot', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    renderHome(secret);

    switchTo('Subwallet 1');
    await nameCurrent('Savings');
    openReceive();
    fireEvent.click(screen.getByText('Copy the shielded address'));
    expect(await screen.findByText('Copied: the shielded address of Savings (subwallet 1)')).toBeTruthy();
    const first = document.querySelector('[data-addr="shielded"] .address-full')?.textContent ?? '';
    closeReceive();

    switchTo('Subwallet 2');
    await nameCurrent('Savings');
    openReceive();
    fireEvent.click(screen.getByText('Copy the shielded address'));
    expect(await screen.findByText('Copied: the shielded address of Savings (subwallet 2)')).toBeTruthy();
    expect(document.querySelector('[data-addr="shielded"] .address-full')?.textContent).not.toBe(first);
  });

  it('the owner line on the card carries the slot whenever the name is personal', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    const { container } = renderHome(secret);
    switchTo('Subwallet 1');
    await nameCurrent('Savings');
    const ownerRow = container.querySelector('.wallet-owner');
    expect(ownerRow?.textContent).toContain('Savings');
    expect(ownerRow?.textContent).toContain('subwallet 1');
  });
});

describe('the sheet is a snapshot, and renaming says so, the honest half (a)', () => {
  const PLACEMENTS: readonly Placement[] = [
    { label: 'My Google account', holder: 'google:me' },
    { label: 'Printed card', holder: 'paper' },
    { label: 'Old laptop', holder: 'device:old' }
  ];
  const VERIFICATION = { 'google:me': 'never', paper: null, 'device:old': 'never' } as const;

  it('renaming on a SECURED account warns the printed sheet is out of date, with the way to reprint', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    await placePieces(secret, await splitSecret(secret, PLACEMENTS, 2), VERIFICATION);
    renderHome(secret);
    switchTo('Subwallet 1');
    fireEvent.click(screen.getByLabelText('Name this wallet'));
    fireEvent.change(screen.getByLabelText('A name for subwallet 1'), {
      target: { value: 'Invoices' }
    });
    fireEvent.click(screen.getByText('Save the name'));
    await waitFor(() => expect(screen.queryByText('Save the name')).toBeNull());

    expect(screen.getByText(/printed sheet of pieces is now out of date/)).toBeTruthy();
    const reprint = screen.getByText('Reprint it from the securing screen.');
    expect(reprint.getAttribute('href')).toBe('#/secure');
  });

  it('renaming on an UNSECURED account says nothing about a sheet that does not exist', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    renderHome(secret);
    switchTo('Subwallet 1');
    fireEvent.click(screen.getByLabelText('Name this wallet'));
    fireEvent.change(screen.getByLabelText('A name for subwallet 1'), {
      target: { value: 'Invoices' }
    });
    fireEvent.click(screen.getByText('Save the name'));
    await waitFor(() => expect(screen.queryByText('Save the name')).toBeNull());
    expect(screen.queryByText(/out of date/)).toBeNull();
  });

  /** The list as its button copies it. */
  const copied = async (id: string, names = {}): Promise<string> => {
    const plan = piecesOf(id);
    if (plan === null) throw new Error('no plan was written down');
    const written = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: written } });
    render(<PieceMap setup={plan} names={names} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy this list' }));
    await waitFor(() => expect(written).toHaveBeenCalledOnce());
    return written.mock.calls[0]?.[0] ?? '';
  };

  it('the copied list carries the names, their fixed slots, and that it is a snapshot', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    await placePieces(secret, await splitSecret(secret, PLACEMENTS, 2), VERIFICATION);
    await nameAccount(walletIdOf(secret), 1, 'Client money');
    await nameAccount(walletIdOf(secret), 0, 'Everything');
    const sheet = await copied(walletIdOf(secret), namesOf(walletIdOf(secret)).accounts);
    expect(sheet).toContain('Wallet names on this account');
    expect(sheet).toContain('- Main wallet: “Everything”');
    expect(sheet).toContain('- Subwallet 1: “Client money”');
    expect(sheet).toContain('This sheet is a snapshot');
    expect(sheet).toContain('print it again');
    /* And piece bytes are still nowhere near it. */
    expect(sheet).not.toMatch(/[A-Za-z0-9_-]{40,}/);
  });

  it('the copied list says nothing about names where none were given', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    await placePieces(secret, await splitSecret(secret, PLACEMENTS, 2), VERIFICATION);
    expect(await copied(walletIdOf(secret))).not.toContain('Wallet names');
  });
});

describe('the confirmation is about the value that was copied', () => {
  it('switching wallets clears a live confirmation instead of relabelling it', async () => {
    /* RED WHEN: a switch made while "Copied" still shows puts the new wallet's name on the old wallet's address. */
    const secret = newSecret();
    await aWalletHere({ secret });
    renderHome(secret);
    openReceive();
    fireEvent.click(screen.getByText('Copy the shielded address'));
    expect(await screen.findByText('Copied: the shielded address of Main wallet')).toBeTruthy();

    act(() => {
      openAccount(walletIdOf(secret), 2);
    });
    expect(screen.queryByText(/Copied: the/)).toBeNull();
    expect(screen.getByText('Copy the shielded address')).toBeTruthy();
  });
});
