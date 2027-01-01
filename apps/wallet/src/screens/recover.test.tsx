// @vitest-environment jsdom
/** Getting a wallet back from its recovery pieces: real pieces of a real split, through the real screen. */
import { fromBase64Url, newSecret, splitSecret, toBase64Url } from 'midnight-identity';
import type { PieceSet } from 'midnight-identity/recovery/pieces';
import { fingerprintOf } from 'midnight-identity/recovery/pieces';
import { walletIdOf } from 'midnight-identity/store';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { piecesOf, placePieces } from '../accounts/pieces.js';
import { beganAs, heldWallets } from '../accounts/wallets-held.js';
import type { RegistryFinder } from '../chain/private-registry-on-chain.js';
import { aPasskeyThatAnswers, type PasskeyThatAnswers, promptClosed } from '../testing/a-passkey-that-answers.js';
import { aSession, reachesPhase } from '../testing/open-session.js';
import { cleanup, fireEvent, screen, waitFor } from '../testing/render.js';
import { aFreshBrowser, aWalletHere, loadedAgain, rowEdited, secretOf } from '../testing/wallets-here.js';
import { Recover } from './recover.js';

const PLACES = [
  { label: 'Cloud', holder: 'my cloud' },
  { label: 'Paper', holder: 'the safe' },
  { label: 'Person', holder: 'my sister' }
];
let browser: Awaited<ReturnType<typeof aFreshBrowser>>;
let authenticator: PasskeyThatAnswers;
/** The identities whose companies were looked for. */
let looked: unknown[];
const find: RegistryFinder = async (identity) => {
  looked.push(identity);
  return { of: 'no-registries', network: 'preprod' };
};
beforeEach(async () => {
  browser = await aFreshBrowser();
  vi.stubGlobal('PublicKeyCredential', class {});
  authenticator = await aPasskeyThatAnswers();
  looked = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const cut = (secret: Uint8Array): Promise<PieceSet> => splitSecret(secret, PLACES, 2);
const bytesOf = (set: PieceSet, at: number): Uint8Array => {
  const piece = set.pieces[at];
  if (piece === undefined) throw new Error('the set has fewer pieces than that');
  return piece.bytes;
};
const press = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name }));
};
const says = (words: string): boolean => document.body.textContent.includes(words);
const refusal = (): string => screen.getByRole('alert').textContent;
const opened = () => {
  const now = aSession(<Recover find={find} />);
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Recovery pieces' }), { button: 0 });
  return now;
};
/** Types a piece the way a card prints it, in groups of four. */
const enter = (bytes: Uint8Array, place: string): void => {
  fireEvent.change(screen.getByLabelText("The piece's letters, from its card"), {
    target: { value: (toBase64Url(bytes).match(/.{1,4}/g) ?? []).join(' ') }
  });
  fireEvent.change(screen.getByLabelText('Where this piece came from'), { target: { value: place } });
  press('Add this piece');
};
const enterTwo = async (secret: Uint8Array): Promise<void> => {
  const set = await cut(secret);
  enter(bytesOf(set, 0), 'my cloud');
  enter(bytesOf(set, 2), 'my sister');
};
const passkeysOf = (id: string) =>
  walletStore()
    .passkeysOf(id)
    .map(({ credentialId }) => credentialId);

describe('gathering pieces', () => {
  it('reads how many are needed off the pieces, and takes one back out', async () => {
    opened();
    const set = await cut(newSecret());
    enter(bytesOf(set, 0), 'my cloud');
    expect(says('1 of 2 pieces.')).toBe(true);
    enter(bytesOf(set, 2), 'my sister');
    expect(says('Enough pieces: 2 of the 2 needed are in.')).toBe(true);
    fireEvent.click(screen.getAllByRole('button', { name: 'Take it back out' })[0] ?? document.body);
    expect(says('1 of 2 pieces.')).toBe(true);
    expect(screen.getByRole('button', { name: 'Get it back' }).hasAttribute('disabled')).toBe(true);
  });

  it('counts two pieces from one place once, and says which one was replaced', async () => {
    opened();
    const set = await cut(newSecret());
    enter(bytesOf(set, 0), 'the safe');
    enter(bytesOf(set, 1), 'The Safe');
    expect(says('1 of 2 pieces.')).toBe(true);
    expect(says('That replaced the piece already entered from “the safe”')).toBe(true);
  });

  it('refuses a piece of another wallet, of another cut, and one that names another number', async () => {
    opened();
    const secret = newSecret();
    const set = await cut(secret);
    enter(bytesOf(set, 0), 'my cloud');
    enter(bytesOf(await cut(newSecret()), 1), 'the safe');
    expect(refusal()).toMatch(/from a DIFFERENT ACCOUNT/);
    enter(bytesOf(await cut(secret), 1), 'the safe');
    expect(refusal()).toMatch(/different cut of the same account/);
    const altered = Uint8Array.from(bytesOf(set, 1));
    altered[1] = 9;
    enter(altered, 'the safe');
    expect(refusal()).toMatch(/says 9 pieces are needed, and the piece already in says 2/);
    expect(says('1 of 2 pieces.')).toBe(true);
  });

  it('refuses letters that are no piece, and counts nothing', () => {
    opened();
    enter(new Uint8Array(10), 'the safe');
    expect(refusal()).toMatch(/a recovery piece is more than/);
    enter(fromBase64Url('AAAA'), 'the safe');
    expect(refusal()).not.toBe('');
    expect(screen.queryByText(/of \d+ pieces\./)).toBeNull();
  });

  it('drops every piece when it is told to, and says beforehand that they are nowhere else', async () => {
    const now = opened();
    expect(says('take your cards there')).toBe(true);
    enter(bytesOf(await cut(newSecret()), 0), 'my cloud');
    press('Drop these pieces');
    expect(now().recovery === null).toBe(true);
    expect(says('of 2 pieces')).toBe(false);
  });
});

describe('a wallet whose pieces are in', () => {
  it('is open after its new passkey, with a record of where the pieces are and nothing said of when it was made', async () => {
    const secret = newSecret();
    const id = walletIdOf(secret);
    const now = opened();
    await enterTwo(secret);
    press('Get it back');
    expect(await screen.findByText('Your pieces are right.')).toBeTruthy();
    expect(now().recovery === null).toBe(true);
    /* RED WHEN: a tab closed right after leaves a wallet whose home says that it has no way back. */
    let atFirst: number | undefined;
    const stop = walletStore().subscribe(() => {
      if (walletStore().wallets().length > 0) atFirst ??= piecesOf(id)?.pieces.length ?? 0;
    });
    press('Make a passkey');
    await reachesPhase(now, 'unlocked');
    stop();
    expect(atFirst).toBe(2);
    const { phase } = now();
    expect(phase.name === 'unlocked' && fingerprintOf(phase.secret)).toEqual(fingerprintOf(secret));
    expect(passkeysOf(id)).toEqual(['made-1']);
    expect(says('Your wallet is back on this device.')).toBe(true);
    await waitFor(() => expect(looked).toHaveLength(1));
    const record = piecesOf(id);
    expect(record).toMatchObject({ partial: true, threshold: 2 });
    expect(record?.pieces.map((p) => p.holder).sort()).toEqual(['my cloud', 'my sister']);
    expect(record?.pieces.every((p) => typeof p.lastVerified === 'number')).toBe(true);
    expect([beganAs(id, 'made'), beganAs(id, 'paired')]).toEqual([null, null]);
  });

  it('asks for no piece again when the passkey is cancelled, and keeps nothing until there is one', async () => {
    const secret = newSecret();
    const now = opened();
    await enterTwo(secret);
    press('Get it back');
    await screen.findByText('Your pieces are right.');
    authenticator.makes.mockImplementationOnce(promptClosed);
    press('Make a passkey');
    expect(await screen.findByText('Your passkey was not made. Nothing changed.')).toBeTruthy();
    expect(heldWallets()).toEqual([]);
    expect(looked).toEqual([]);
    press('Make a passkey');
    await reachesPhase(now, 'unlocked');
    expect(Buffer.from(await secretOf(walletIdOf(secret))).equals(secret)).toBe(true);
  });

  it('stays to be tried again when the browser has no room, and is kept once it has', async () => {
    const now = opened();
    await enterTwo(newSecret());
    press('Get it back');
    await screen.findByText('Your pieces are right.');
    browser.fill('for-good');
    press('Make a passkey');
    expect(await screen.findByText(/browser has no space left/)).toBeTruthy();
    expect(says('Your wallet is back')).toBe(false);
    browser.fill('freed');
    press('Make a passkey');
    await reachesPhase(now, 'unlocked');
    expect(authenticator.makes).toHaveBeenCalledTimes(1);
  });

  it('that would not open here is put right by its own pieces', async () => {
    const secret = newSecret();
    const id = await aWalletHere({ secret, passkeys: [testPasskey('cred-old')] });
    await rowEdited(browser, id, { root: new Uint8Array(48) });
    await expect(secretOf(id).then(() => 'opened')).rejects.toThrow();
    const now = opened();
    await enterTwo(secret);
    press('Get it back');
    expect(await screen.findByText(/This wallet is already in this browser/)).toBeTruthy();
    press('Make a passkey');
    await reachesPhase(now, 'unlocked');
    await loadedAgain(browser);
    /* RED WHEN: the key that opens nothing is kept, so that a person's own pieces cannot let them in. */
    expect(Buffer.from(await secretOf(id)).equals(secret)).toBe(true);
    expect(passkeysOf(id)).toEqual(['cred-old', 'made-1']);
  });

  it('is kept beside the wallet that is here, which stays as it was', async () => {
    const here = newSecret();
    const hereId = await aWalletHere({ secret: here, passkeys: [testPasskey('cred-old')] });
    await placePieces(here, await cut(here), { 'my cloud': 'never', 'the safe': null, 'my sister': 'never' });
    const itsPieces = piecesOf(hereId);
    const other = newSecret();
    const now = opened();
    await enterTwo(other);
    press('Get it back');
    expect(await screen.findByText(/nothing here is replaced/)).toBeTruthy();
    press('Make a passkey');
    await reachesPhase(now, 'unlocked');
    expect(heldWallets()).toHaveLength(2);
    expect(Buffer.from(await secretOf(walletIdOf(other))).equals(other)).toBe(true);
    expect(Buffer.from(await secretOf(hereId)).equals(here)).toBe(true);
    expect([piecesOf(hereId), passkeysOf(hereId)]).toEqual([itsPieces, ['cred-old']]);
    expect(piecesOf(walletIdOf(other))?.superseded ?? []).toEqual([]);
  });
});
