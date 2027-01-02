// @vitest-environment jsdom
/** Every way that a wallet is kept here also settles the name kept beside it. */
import { newSecret, offerPiece, splitSecret, startRecovery } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { walletNameOf } from './accounts/wallet-names.js';
import { heldWallets, openWalletId } from './accounts/wallets-held.js';
import type { Session } from './session.js';
import { arrivingFromPieces } from './session/arriving.js';
import { aPasskeyThatAnswers } from './testing/a-passkey-that-answers.js';
import { aSession, reachesPhase } from './testing/open-session.js';
import { act, cleanup } from './testing/render.js';
import { aFreshBrowser, aWalletHere } from './testing/wallets-here.js';

const GIVEN = 'Rent money';
const STRANGERS = 'Company';
const persist = vi.fn(() => Promise.resolve(true));

beforeEach(async () => {
  await aFreshBrowser();
  vi.stubGlobal('PublicKeyCredential', class {});
  await aPasskeyThatAnswers();
  persist.mockClear();
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { persist, persisted: () => Promise.resolve(false) }
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** What a wallet is kept as here, once `keeps` has been through with this name. */
type Keeps = (now: () => Session, name?: string) => Promise<void>;

const made: Keeps = async (now, name) => {
  await act(() => now().createAccount(name));
};
const cameWith =
  (secret = newSecret()): Keeps =>
  async (now, name) => {
    const set = await splitSecret(
      secret,
      ['my cloud', 'the safe', 'my sister'].map((holder) => ({ label: holder, holder })),
      2
    );
    let gathering = startRecovery({ id: 'a-test', threshold: 2, now: Date.now() });
    for (const { placement, bytes } of set.pieces.slice(0, 2))
      gathering = offerPiece(gathering, { holder: placement.holder, bytes }, Date.now());
    const root = await arrivingFromPieces(gathering);
    act(() => {
      now().arrives(root);
    });
    await act(() => now().finishArriving(name));
  };

describe.each([
  ['made here', made],
  ['brought here', cameWith()]
])('a wallet %s', (_how, keeps) => {
  it('is called what it was given', async () => {
    const now = aSession();
    await keeps(now, GIVEN);
    await reachesPhase(now, 'unlocked');
    expect(walletNameOf(openWalletId())).toBe(GIVEN);
  });

  it('given no name takes none from the wallet beside it', async () => {
    await aWalletHere({ name: STRANGERS });
    const now = aSession();
    await keeps(now);
    await reachesPhase(now, 'unlocked');
    expect(walletNameOf(openWalletId())).toBeNull();
    expect(heldWallets().map(({ id }) => walletNameOf(id))).toEqual(expect.arrayContaining([STRANGERS, null]));
  });
});

it.each([
  ['made here', made],
  ['brought here', cameWith()]
])('a wallet %s asks the browser to keep what it holds', async (_how, keeps) => {
  const now = aSession();
  await keeps(now);
  await reachesPhase(now, 'unlocked');
  /* RED WHEN: a browser short of space may clear a new wallet, its money and its seats, and was never asked not to. */
  expect(persist).toHaveBeenCalledTimes(1);
});

it.each([
  [GIVEN, GIVEN],
  [undefined, 'Before']
])('a wallet that arrives again, typed as %s, is called %s', async (typed, called) => {
  const secret = newSecret();
  await aWalletHere({ secret, name: 'Before' });
  const now = aSession();
  await cameWith(secret)(now, typed);
  await reachesPhase(now, 'unlocked');
  /* RED WHEN: the name typed for a wallet that is here already is dropped, or no name typed takes its name away. */
  expect(walletNameOf(walletIdOf(secret))).toBe(called);
});

it('two places keep a wallet that is new here, each with its name, and one keeps a wallet of here again', async () => {
  /* Read as text: another place that forgets the name shows up only here. */
  const fs = await import('node:fs/promises');
  const folder = 'apps/wallet/src/session';
  const files = ['apps/wallet/src/session.tsx', ...(await fs.readdir(folder)).map((name) => `${folder}/${name}`)];
  const source = (await Promise.all(files.map((file) => fs.readFile(file, 'utf8')))).join('\n');
  const count = (what: RegExp): number => source.match(what)?.length ?? 0;
  expect([count(/\.landWallet\(/gu), count(/namedAs\(walletName\)/gu)]).toEqual([3, 2]);
});
