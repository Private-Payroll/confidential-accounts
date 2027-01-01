// @vitest-environment jsdom
/** A person's records saved to a file in Settings, and that file opened again, here and in an empty browser. */
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { Buffer as PolyfillBuffer } from 'buffer/';
import type { Secret } from 'midnight-identity';
import { newSecret, secretFromWords, splitSecret } from 'midnight-identity';
import { recordsFileOf, walletIdOf, WalletKinds } from 'midnight-identity/store';
import { PayrollKinds } from 'vaults-web-shared/kinds-in-the-wallets-store.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { placePieces } from '../accounts/pieces.js';
import { nameAccount, namesOf, nameWallet } from '../accounts/wallet-names.js';
import { App } from '../app.js';
import { day } from '../lib/day.js';
import { arrivingFromWords } from '../session/arriving.js';
import { aPasskeyThatAnswers } from '../testing/a-passkey-that-answers.js';
import { aSession, reachesPhase } from '../testing/open-session.js';
import { act, cleanup, fireEvent, render, screen, waitFor } from '../testing/render.js';
import { aFreshBrowser, aWalletHere, rowKept, rowPut } from '../testing/wallets-here.js';
import { SavedRecords } from './saved-records.js';
import { IfYouLoseIt } from './settings-backup.js';

/* jsdom is its own realm, where Node's `Buffer` fails the crypto libraries' `instanceof Uint8Array`. */
Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

/* No chain is read here: the companies have tests of their own. */
vi.mock('./companies-found-again.js', () => ({
  CompaniesFoundAgain: () => null,
  liveFind: () => new Promise<never>(() => undefined)
}));

beforeEach(async () => {
  await aFreshBrowser();
  vi.stubGlobal('PublicKeyCredential', class {});
  await aPasskeyThatAnswers();
});
afterEach(() => {
  cleanup();
  window.location.hash = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const page = (): string => document.body.textContent;
const PROFILE = {
  schema: 'midnight-identity/profile/v1',
  held: [{ id: 'a', about: 'name', says: { of: 'value', value: 'Priya' }, label: '', asserted: { by: 'wallet' } }],
  grants: [],
  updatedAt: 1
};

const aConversion = (txId: string, ended: string | null = null) => ({
  payment: txId,
  account: 0,
  request: { networkId: 'n', converter: 'c', kind: 'wrap', token: 't', amount: '6', to: 'us', nonce: txId },
  txIds: [txId],
  landsBy: 5,
  ended
});

/** An open wallet with names, details, places of pieces and one signed record. */
async function aFullWallet(secret: Secret): Promise<string> {
  const id = await aWalletHere({ secret, name: 'Company' });
  await walletStore().openRoot(id);
  await nameAccount(id, 1, 'Rent');
  await nameAccount(id, 2, 'Tax');
  const places = ['My own cloud drive', 'The safe at home'].map((label) => ({ label, holder: label }));
  const checked = { 'My own cloud drive': 'never', 'The safe at home': null } as const;
  await placePieces(secret, await splitSecret(secret, places, 2), checked);
  await rowPut(id, WalletKinds.profile, PROFILE);
  const conversion = {
    kind: WalletKinds.conversions,
    sub: ['n', 'wrap', 't'],
    value: aConversion('aa')
  };
  await walletStore()
    .of(id)
    .change([conversion], () => ({ put: [conversion], answer: undefined }));
  const signed = {
    kind: PayrollKinds.headers,
    sub: ['c', 's'],
    value: { iv: Uint8Array.of(1), body: Uint8Array.of(2) }
  };
  await walletStore()
    .of(id)
    .change([signed], () => ({ put: [signed], answer: undefined }));
  return id;
}

/** What the browser is given to download: its name and its bytes. */
function downloads(): { readonly name: string; readonly blob: Blob }[] {
  const given: { name: string; blob: Blob }[] = [];
  let last: Blob | null = null;
  URL.createObjectURL = (made) => {
    if (made instanceof Blob) last = made;
    return 'blob:file';
  };
  URL.revokeObjectURL = () => undefined;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    if (last !== null) given.push({ name: this.download, blob: last });
  });
  return given;
}
const choose = (file: File): void => {
  const input = document.querySelector('input[type="file"]');
  if (input === null) throw new Error('there is nowhere to choose a file');
  fireEvent.change(input, { target: { files: [file] } });
};
const fileOf = (bytes: Uint8Array): File => new File([Uint8Array.from(bytes)], 'a.midnight');

it('are offered as a dated file, and Settings says the day and never that they are saved', async () => {
  const secret = newSecret();
  const id = await aFullWallet(secret);
  const given = downloads();
  render(<IfYouLoseIt secret={secret} />);
  /* RED WHEN: a signer decides not to save and was never told what else the file has. */
  expect(page()).toContain(
    'The file also holds what you signed for your companies and the deposits known for their vaults, and any conversion that has not ended.'
  );
  expect(page()).toContain('The words do not bring these back. The file does not bring your wallet back');
  expect(page()).not.toContain('Last file made on');
  fireEvent.click(screen.getByRole('button', { name: 'Save to a file' }));
  expect(await screen.findByText(new RegExp(`Last file made on ${day(Date.now())}`, 'u'))).toBeTruthy();
  expect(given.map(({ name }) => name)).toEqual([
    expect.stringMatching(/^midnight-wallet-records-\d{4}-\d\d-\d\d\.midnight$/u)
  ]);
  expect(await rowKept(id, WalletKinds.recordsOffered)).toEqual({ at: expect.any(Number) });
  /* RED WHEN: a person believes in a file that their browser may have refused. */
  expect(page()).toContain('This wallet cannot tell whether your browser kept it.');
  expect(screen.getByRole('link', { name: 'Open a saved file' }).getAttribute('href')).toBe('#/saved-records');
});

it('are not said to be offered where the wallet could not read them', async () => {
  const secret = newSecret();
  const id = await aFullWallet(secret);
  walletStore().closeRoot(id);
  const given = downloads();
  render(<IfYouLoseIt secret={secret} />);
  fireEvent.click(screen.getByRole('button', { name: 'Save to a file' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(given).toEqual([]);
  expect(await rowKept(id, WalletKinds.recordsOffered)).toBeUndefined();
});

it('come back into an empty browser after the words, and the page says what came and what may be missing', async () => {
  const root = secretFromWords(TEST_MNEMONIC);
  await aFullWallet(root);
  const { bytes } = await recordsFileOf(walletStore(), root);
  await aFreshBrowser();
  window.location.hash = '#/recover';
  const now = aSession(<App />);
  act(() => {
    now().arrives(arrivingFromWords(TEST_MNEMONIC));
  });
  await act(() => now().finishArriving());
  await reachesPhase(now, 'unlocked');
  expect(page()).toContain('If you saved your records to a file, open it here.');
  fireEvent.click(screen.getByRole('link', { name: 'Open a saved file' }));
  expect(await screen.findByRole('button', { name: 'Choose the file' })).toBeTruthy();
  choose(fileOf(bytes));
  /* RED WHEN: a wallet brought back by its words has no names and no way to give them back. */
  expect(await screen.findByRole('heading', { name: 'Your records are here.' })).toBeTruthy();
  const id = walletIdOf(root);
  expect(namesOf(id)).toMatchObject({ wallet: 'Company', accounts: { 1: 'Rent', 2: 'Tax' } });
  expect(await rowKept(id, WalletKinds.profile)).toEqual(PROFILE);
  expect(page()).toContain(`From the file of ${day(Date.now())}.`);
  expect(page()).toContain('This wallet and 2 subwallets');
  expect(page()).toContain('Taken from the file');
  expect(page()).toContain(`Where your recovery pieces were on ${day(Date.now())}`);
  expect(page()).toContain('My own cloud drive, The safe at home. Any 2 of 2 bring the wallet back');
  expect(page()).toContain('Records you signed for your companies1 added');
  /* RED WHEN: a conversion on its way is not known of in the browser that the file brought back, and is made again there. */
  expect(page()).toContain('Conversions that had not ended1 added');
  expect(page()).toContain('What changed after that day is not in the file.');
  fireEvent.click(screen.getByRole('link', { name: 'Go to your wallet' }));
  await waitFor(() => expect(now().cameBack).toBeNull());
});

it('that are here already are kept, and the page says so', async () => {
  const secret = newSecret();
  const id = await aFullWallet(secret);
  const { bytes } = await recordsFileOf(walletStore(), secret);
  await nameWallet(id, 'Renamed');
  render(<SavedRecords secret={secret} />);
  choose(fileOf(bytes));
  await screen.findByRole('heading', { name: 'Your records are here.' });
  /* RED WHEN: a person is told that details came from a file that were left out of it. */
  expect(page()).toContain('Not taken from the file: you already have details here, and they were kept');
  expect(page()).toContain('Not taken from the file: you already have these names here, and they were kept');
  expect(page()).toContain('All of them were here already');
  expect(namesOf(id).wallet).toBe('Renamed');
});

it('that were taken beside what was written since, or that are not the same here, are told as that', async () => {
  const secret = newSecret();
  const id = await aFullWallet(secret);
  const { bytes } = await recordsFileOf(walletStore(), secret);
  await rowPut(id, WalletKinds.profile, { ...PROFILE, held: [], updatedAt: 9 });
  const signed = { kind: PayrollKinds.headers, sub: ['c', 's'], value: 'does not open' };
  await walletStore()
    .of(id)
    .change([signed], () => ({ put: [signed], answer: undefined }));
  render(<SavedRecords secret={secret} />);
  choose(fileOf(bytes));
  await screen.findByRole('heading', { name: 'Your records are here.' });
  expect(await rowKept(id, WalletKinds.profile)).toEqual({ ...PROFILE, updatedAt: 9 });
  expect(page()).toContain('Your detailsAdded where you had none here');
  /* RED WHEN: a record that is damaged here is said to be the good one of the file. */
  expect(page()).toContain('1 is not the same here as in the file, and the one here was kept');
  expect(page()).not.toContain('Records you signed for your companiesAll of them were here already');
});

it('say so where a conversion of the file is not kept, since another is on its way here', async () => {
  const secret = newSecret();
  const id = await aFullWallet(secret);
  const { bytes } = await recordsFileOf(walletStore(), secret);
  const row = { kind: WalletKinds.conversions, sub: ['n', 'wrap', 't'], value: aConversion('bb') };
  await walletStore()
    .of(id)
    .change([row], () => ({ put: [row], answer: undefined }));
  render(<SavedRecords secret={secret} />);
  choose(fileOf(bytes));
  await screen.findByRole('heading', { name: 'Your records are here.' });
  /* RED WHEN: a conversion that may still land is known to nobody, and the page says that it was here already. */
  expect(page()).toContain('1 more conversion may be on its way.');
  expect(page()).not.toContain('Conversions that had not ended');
});

it('that a file does not hold are not said to be here', async () => {
  const secret = newSecret();
  await walletStore().openRoot(await aWalletHere({ secret }));
  const { bytes } = await recordsFileOf(walletStore(), secret);
  render(<SavedRecords secret={secret} />);
  choose(fileOf(bytes));
  expect(await screen.findByRole('heading', { name: 'This file holds no records.' })).toBeTruthy();
  expect(page()).not.toContain('Your records are here.');
});

it('of another wallet are refused by its name, and any other file in words that say what to do', async () => {
  const theirs = newSecret();
  await aFullWallet(theirs);
  const { bytes } = await recordsFileOf(walletStore(), theirs);
  const secret = newSecret();
  await walletStore().openRoot(await aWalletHere({ secret, name: 'Mine' }));
  render(<SavedRecords secret={secret} />);
  choose(fileOf(bytes));
  /* RED WHEN: somebody with two wallets is told only that the file is no good. */
  expect(
    await screen.findByText(/This file is of another wallet, “Company”\. Open that wallet, then open the file/u)
  ).toBeTruthy();
  choose(new File(['a letter'], 'a letter'));
  expect(await screen.findByText(/This is not a file of a wallet’s records\./u)).toBeTruthy();
  choose(fileOf(bytes.slice(0, 20)));
  await waitFor(() => expect(page()).toContain('This is not a file of a wallet’s records.'));
  const mine = (await recordsFileOf(walletStore(), secret)).bytes;
  choose(fileOf(mine.slice(0, -1)));
  expect(await screen.findByText(/This file is damaged and cannot be read\./u)).toBeTruthy();
  expect(page()).not.toContain('Your records are here.');
});

it('that are only where the pieces are draw no empty list beside them', async () => {
  const secret = newSecret();
  await aWalletHere({ secret });
  await walletStore().openRoot(walletIdOf(secret));
  const places = ['My own cloud drive', 'The safe at home'].map((label) => ({ label, holder: label }));
  const checked = Object.fromEntries(places.map(({ holder }) => [holder, 'never' as const]));
  await placePieces(secret, await splitSecret(secret, places, 2), checked);
  const { bytes } = await recordsFileOf(walletStore(), secret);
  render(<SavedRecords secret={secret} />);
  choose(fileOf(bytes));
  expect(await screen.findByText(/Where your recovery pieces were on/u)).toBeTruthy();
  /* RED WHEN: a person looks at an empty box and wonders what did not load. */
  expect([...document.querySelectorAll('[data-slot="card"]')].filter((card) => card.textContent === '')).toEqual([]);
  expect(document.querySelectorAll('[data-slot="card"]')).toHaveLength(1);
});
