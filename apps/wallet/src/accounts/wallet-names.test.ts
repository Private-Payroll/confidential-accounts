// @vitest-environment jsdom
/** What a person calls a wallet and its accounts, and which account is open. */
import { newSecret } from 'midnight-identity/keys/derivation';
import { splitSecret } from 'midnight-identity/recovery/pieces';
import { OF_THE_BROWSER, WalletKinds } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aFreshBrowser, anotherTab, aWalletHere, loadedAgain, rowKept, rowPut } from '../testing/wallets-here.js';
import { piecesOf, placePieces } from './pieces.js';
import { WALLET_ACCOUNTS } from './subwallets.js';
import {
  nameAccount,
  namedAs,
  namesIn,
  namesOf,
  nameWallet,
  openAccount,
  openAccountOf,
  walletNameOf
} from './wallet-names.js';
import { heldWallets } from './wallets-held.js';

const NOT_OFFERED = [11, 12, 99, -1, 1.5];
const REFUSED = /is not a wallet this interface offers/u;

let browser: TestBrowser;
beforeEach(async () => {
  browser = await aFreshBrowser();
});

const saved = (id: string): Promise<unknown> => rowKept(id, WalletKinds.names);

describe('the name of a wallet', () => {
  it('is kept for that wallet alone, and is there after a reload', async () => {
    const [a, b] = [await aWalletHere(), await aWalletHere()];
    await nameWallet(b, 'Company');
    expect([walletNameOf(a), walletNameOf(b)]).toEqual([null, 'Company']);
    await nameWallet(a, '  Rent money  ');
    await loadedAgain(browser);
    expect([walletNameOf(a), walletNameOf(b)]).toEqual(['Rent money', 'Company']);
  });

  it('lands with the wallet, and an empty name takes it away', async () => {
    const id = await aWalletHere({ name: ' Mine ' });
    expect(walletNameOf(id)).toBe('Mine');
    await nameWallet(id, '   ');
    expect(walletNameOf(id)).toBeNull();
  });

  it('reads damage as no names, and can be named again', async () => {
    const id = await aWalletHere({ name: 'Mine' });
    for (const value of ['not a row', [], {}, null, { wallet: 7, accounts: 'x', lastUsed: 'y' }, { wallet: ' ' }]) {
      await rowPut(id, WalletKinds.names, value);
      expect(namesOf(id), JSON.stringify(value)).toEqual({ wallet: null, accounts: {}, lastUsed: 0 });
    }
    await nameWallet(id, 'Mine again');
    expect(walletNameOf(id)).toBe('Mine again');
  });

  it('is nothing for a wallet that is not here, and goes with a wallet that is forgotten', async () => {
    const secret = newSecret();
    expect(walletNameOf('nobody')).toBeNull();
    const [id, other] = [await aWalletHere({ secret, name: 'Mine' }), await aWalletHere({ name: 'Other' })];
    await walletStore().forgetWallet(id);
    await aWalletHere({ secret });
    // RED WHEN: a name outlives its wallet and dresses the next one, or another wallet's goes with it.
    expect([walletNameOf(id), walletNameOf(other)]).toEqual([null, 'Other']);
  });
});

describe('the accounts of a wallet', () => {
  it('opens and names every account offered, and refuses any other with nothing written', async () => {
    const id = await aWalletHere();
    for (const account of WALLET_ACCOUNTS) {
      openAccount(id, account);
      expect(openAccountOf(id)).toBe(account);
      await nameAccount(id, account, `slot ${account}`);
    }
    const before = await saved(id);
    // RED WHEN: an account no picker shows is written, so the record says one account and the screen shows another.
    for (const account of NOT_OFFERED) {
      expect(() => openAccount(id, account), String(account)).toThrow(REFUSED);
      await expect(nameAccount(id, account, 'Savings'), String(account)).rejects.toThrow(REFUSED);
    }
    expect(await saved(id)).toEqual(before);
    expect(namesOf(id).accounts).toEqual(Object.fromEntries(WALLET_ACCOUNTS.map((n) => [String(n), `slot ${n}`])));
  });

  it('keeps one wallet’s names off another’s accounts, and an empty name takes one off', async () => {
    const [a, b] = [await aWalletHere(), await aWalletHere()];
    await nameAccount(b, 3, 'Savings');
    expect(namesOf(a).accounts).toEqual({});
    await nameAccount(b, 3, '');
    expect(namesOf(b).accounts).toEqual({});
  });

  it('opens an account though nothing can be saved', async () => {
    const id = await aWalletHere();
    const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    browser.fill('for-good');
    openAccount(id, 2);
    await walletStore()
      .of(OF_THE_BROWSER)
      .read([{ kind: WalletKinds.openLast }]);
    expect(openAccountOf(id)).toBe(2);
    await vi.waitFor(() =>
      expect(said).toHaveBeenCalledWith('Which account was open last was not saved.', expect.anything())
    );
    browser.fill('freed');
    said.mockRestore();
  });
});

describe('two tabs', () => {
  it('each change something, and neither undoes the other', async () => {
    const secret = newSecret();
    const id = await aWalletHere({ secret, name: 'Before' });
    const other = anotherTab(browser);
    await other.ready();
    const row = { kind: WalletKinds.names };
    const set = await splitSecret(
      secret,
      [
        { label: 'Card', holder: 'paper' },
        { label: 'Disk', holder: 'disk' }
      ],
      2
    );
    // RED WHEN: a tab writes back the names it was showing, and what another tab saved meanwhile is gone.
    await Promise.all([
      nameWallet(id, 'Rent money'),
      other.of(id).change([row], ([found]) => {
        const now = namesIn(found);
        return { put: [{ ...row, value: { ...now, accounts: { ...now.accounts, 2: 'Savings' } } }], answer: undefined };
      }),
      placePieces(secret, set, { paper: null, disk: null }),
      nameAccount(id, 3, 'Payroll')
    ]);
    await loadedAgain(browser);
    expect(namesOf(id)).toMatchObject({ wallet: 'Rent money', accounts: { 2: 'Savings', 3: 'Payroll' } });
    expect(piecesOf(id)?.pieces).toHaveLength(2);
  });

  it('show a wallet that landed in the other at once, with its name', async () => {
    const other = anotherTab(browser);
    await other.ready();
    const id = await other.landWallet({
      root: newSecret(),
      arrived: 'made',
      passkeys: [testPasskey('cred-2')],
      records: namedAs('Company'),
      seen: []
    });
    await vi.waitFor(() => expect(heldWallets().map((w) => w.id)).toContain(id));
    // RED WHEN: a wallet stands in the list with no name for a moment.
    expect(walletNameOf(id)).toBe('Company');
  });
});
