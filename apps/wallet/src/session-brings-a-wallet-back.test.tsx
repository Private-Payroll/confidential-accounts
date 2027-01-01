// @vitest-environment jsdom
/** A wallet brought into a browser: its passkey first, then the wallet with it, and nothing changed until then. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { newSecret, secretFromWords, splitSecret } from 'midnight-identity';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import type { PieceSet } from 'midnight-identity/recovery/pieces';
import { pieceIsLost, walletIdOf, WalletKinds } from 'midnight-identity/store';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { canComeBack } from './accounts/can-come-back.js';
import { piecesOf, placePieces, usedPiecesAreGone } from './accounts/pieces.js';
import { walletNameOf } from './accounts/wallet-names.js';
import type { Session } from './session.js';
import { arrivingFromPieces, arrivingFromWords } from './session/arriving.js';
import { aPasskeyThatAnswers, type PasskeyThatAnswers, promptClosed } from './testing/a-passkey-that-answers.js';
import { aSession, reachesPhase } from './testing/open-session.js';
import { act, cleanup, fireEvent } from './testing/render.js';
import { aFreshBrowser, anotherTab, aWalletHere, rowEdited, rowKept } from './testing/wallets-here.js';
import { waysBackOf } from './testing/ways-back-of.js';

const MINUTE = 60_000;
const ROOT = secretFromWords(TEST_MNEMONIC);
const ID = walletIdOf(ROOT);

let browser: Awaited<ReturnType<typeof aFreshBrowser>>;
let authenticator: PasskeyThatAnswers;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  browser = await aFreshBrowser();
  vi.stubGlobal('PublicKeyCredential', class {});
  authenticator = await aPasskeyThatAnswers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const passes = (ms: number): void => act(() => void vi.advanceTimersByTime(ms));
const wordsArrive = (now: () => Session): void => act(() => now().arrives(arrivingFromWords(TEST_MNEMONIC)));
const passkeysOf = (id: string) =>
  walletStore()
    .passkeysOf(id)
    .map((p) => p.credentialId);
const text = (bytes?: Uint8Array): string => toBase64Url(bytes ?? new Uint8Array());
/** Whether two roots are one, said without printing either. */
const isTheRoot = (secret: Uint8Array): boolean => secret.every((byte, i) => byte === ROOT[i]);

describe('24 words typed into an empty browser', () => {
  it('open the same wallet, kept with its passkey and the mark that its words are had', async () => {
    const now = aSession();
    wordsArrive(now);
    expect(now().arriving).toEqual({ how: 'words', isHere: false, name: null, notMade: null });
    expect(walletStore().wallets()).toEqual([]);
    await act(() => now().finishArriving('Mine'));
    await reachesPhase(now, 'unlocked');
    const { phase } = now();
    expect(phase.name === 'unlocked' && isTheRoot(phase.secret)).toBe(true);
    expect(passkeysOf(ID)).toEqual(['made-1']);
    expect(walletNameOf(ID)).toBe('Mine');
    expect(await rowKept(ID, WalletKinds.words)).toEqual({ at: expect.any(Number) });
    expect(now().cameBack).toEqual({ how: 'words', walletId: ID, wasHere: false });
    act(() => now().lock());
    await reachesPhase(now, 'locked');
    await act(() => now().unlock());
    await reachesPhase(now, 'unlocked');
  });

  it('are asked for no second time when the passkey is cancelled, and leave the browser as it was', async () => {
    const now = aSession();
    wordsArrive(now);
    authenticator.makes.mockImplementationOnce(promptClosed);
    await act(() => now().finishArriving());
    /* RED WHEN: a wallet is kept that no passkey opens, or a person types 24 words twice. */
    expect(walletStore().wallets()).toEqual([]);
    expect(now().arriving).toMatchObject({ how: 'words', notMade: 'cancelled' });
    expect(now().phase.name).toBe('welcome');
    await act(() => now().finishArriving());
    await reachesPhase(now, 'unlocked');
  });

  it('are dropped after five minutes without a touch, and one touch gives five more', async () => {
    const now = aSession();
    wordsArrive(now);
    passes(4 * MINUTE);
    fireEvent.keyDown(document.body, { key: 'a' });
    passes(4 * MINUTE);
    expect(now().arriving).not.toBeNull();
    passes(MINUTE);
    /* RED WHEN: a wallet waits half brought back for whoever sits down next. */
    expect(now().arriving).toBeNull();
    expect(now().error).toMatch(/Nothing was kept/u);
  });

  it('dropped while the prompt was up open nothing when it is answered', async () => {
    const now = aSession();
    wordsArrive(now);
    let answer = (): void => undefined;
    const makes = authenticator.makes.getMockImplementation();
    authenticator.makes.mockImplementationOnce(async (asked) => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return makes?.(asked);
    });
    passes(4 * MINUTE);
    const finishing = now().finishArriving();
    await vi.waitFor(() => expect(authenticator.makes).toHaveBeenCalled());
    passes(MINUTE);
    answer();
    await act(() => finishing);
    /* RED WHEN: a prompt answered late opens a wallet that was put away. */
    expect(walletStore().wallets()).toEqual([]);
    expect(now().phase.name).toBe('welcome');
  });

  it('are kept with the passkey already made when the first try found no room', async () => {
    const now = aSession();
    wordsArrive(now);
    browser.fill('for-good');
    await act(() => now().finishArriving());
    expect(now().arriving).not.toBeNull();
    expect(walletStore().wallets()).toEqual([]);
    browser.fill('freed');
    await act(() => now().finishArriving());
    await reachesPhase(now, 'unlocked');
    /* RED WHEN: every try leaves another passkey that opens nothing in the person's list. */
    expect(authenticator.makes).toHaveBeenCalledOnce();
  });

  it('are kept though the browser was cleared while the prompt was up, and are never open without being kept', async () => {
    await aWalletHere({ name: 'Another', passkeys: [testPasskey('cred-9')] });
    const now = aSession();
    wordsArrive(now);
    const makes = authenticator.makes.getMockImplementation();
    authenticator.makes.mockImplementationOnce(async (asked) => {
      await browser.clearSiteData();
      return makes?.(asked);
    });
    await act(() => now().finishArriving());
    await reachesPhase(now, 'unlocked');
    /* RED WHEN: a wallet stays open in a browser that no longer holds it. */
    const later = anotherTab(browser);
    expect(isTheRoot(await later.openRoot(ID))).toBe(true);
    later.close();
  });
});

describe('a wallet brought here while another is open', () => {
  it('waits, and never takes the place of the open one, which may be the last copy of it', async () => {
    const other = await aWalletHere({ passkeys: [authenticator.passkey], name: 'Another' });
    const now = aSession();
    wordsArrive(now);
    await act(() => now().unlock());
    await reachesPhase(now, 'unlocked');
    await browser
      .raw<object>('midnight-wallet', 'wallets', 'readonly', (s) => s.get(other))
      .then((row) =>
        browser.raw('midnight-wallet', 'wallets', 'readwrite', (s) => s.put({ ...row, key: undefined }, other))
      );
    await act(() => now().finishArriving());
    /* RED WHEN: finishing one wallet drops the root of another, whose kept copy no longer opens. */
    expect(authenticator.makes).not.toHaveBeenCalled();
    expect(now().phase.name).toBe('unlocked');
    expect(now().walletId).toBe(other);
    expect(now().arriving).not.toBeNull();
    act(() => now().lock());
    await reachesPhase(now, 'gone');
    /* It waits on a clock of its own, whatever becomes of the other. */
    passes(5 * MINUTE);
    expect(now().arriving).toBeNull();
  });

  it('is finished once that one is locked', async () => {
    await aWalletHere({ passkeys: [authenticator.passkey], name: 'Another' });
    const now = aSession();
    await act(() => now().unlock());
    await reachesPhase(now, 'unlocked');
    wordsArrive(now);
    act(() => now().lock());
    await reachesPhase(now, 'locked');
    await act(() => now().finishArriving());
    await reachesPhase(now, 'unlocked');
    expect(now().walletId).toBe(ID);
  });
});

describe('what may go wrong at the end', () => {
  it('the five minutes do not end while the wallet is being written', async () => {
    const now = aSession();
    wordsArrive(now);
    passes(4 * MINUTE);
    const store = walletStore();
    const lands = store.landWallet.bind(store);
    vi.spyOn(store, 'landWallet').mockImplementation(async (landing) => {
      await Promise.resolve();
      passes(2 * MINUTE);
      return lands(landing);
    });
    await act(() => now().finishArriving());
    await reachesPhase(now, 'unlocked');
    /* RED WHEN: a person whose wallet is here is told that nothing was kept, and types 24 words again. */
    expect(now().error).toBeNull();
    expect(now().cameBack).toMatchObject({ walletId: ID });
  });

  it('no passkey is made for a wallet that a newer version keeps here', async () => {
    await aWalletHere({ secret: ROOT });
    await rowEdited(browser, ID, { v: 99 });
    const now = aSession();
    wordsArrive(now);
    await act(() => now().finishArriving());
    /* RED WHEN: a passkey that opens nothing is left in the person's list. */
    expect(authenticator.makes).not.toHaveBeenCalled();
    expect(now().error).toMatch(/was updated/u);
    expect(now().arriving).not.toBeNull();
  });
});

describe('a wallet that is here already', () => {
  it('brought back by its words keeps its name, its records and its older passkeys, and gets the new one', async () => {
    await aWalletHere({ secret: ROOT, passkeys: [testPasskey('cred-8')], name: 'Mine' });
    const now = aSession();
    wordsArrive(now);
    expect(now().arriving?.isHere).toBe(true);
    await act(() => now().finishArriving());
    await reachesPhase(now, 'unlocked');
    /* RED WHEN: a lost passkey is cured by losing something else. */
    expect(passkeysOf(ID)).toEqual(['cred-8', 'made-1']);
    expect(walletNameOf(ID)).toBe('Mine');
    expect(walletStore().wallets()).toHaveLength(1);
  });

  it('is brought back beside another, which stays as it was', async () => {
    const other = await aWalletHere({ name: 'Other', passkeys: [testPasskey('cred-8')] });
    const now = aSession();
    wordsArrive(now);
    await act(() => now().finishArriving());
    await reachesPhase(now, 'unlocked');
    expect(passkeysOf(other)).toEqual(['cred-8']);
  });
});

describe('recovery pieces', () => {
  const places = ['Drive', 'Safe', 'Sister', 'Bank'].map((label) => ({ label, holder: label.toLowerCase() }));
  /** Brings the wallet back by these of its pieces, called something else than when they were cut. */
  const backBy = async (now: () => Session, set: PieceSet, ...which: readonly number[]): Promise<void> => {
    for (const at of which)
      act(() => {
        now().offerRecoveryPiece(text(set.pieces[at]?.bytes), `card ${at}`);
      });
    const { recovery } = now();
    if (recovery === null) throw new Error('no piece was taken');
    const root = await arrivingFromPieces(recovery);
    act(() => {
      now().dropPieces();
      now().arrives(root);
    });
    await act(() => now().finishArriving());
    await reachesPhase(now, 'unlocked');
  };

  it('leave the day they were used and which they were, which says that this wallet can come back', async () => {
    const set = await splitSecret(ROOT, places, 2);
    const now = aSession();
    await backBy(now, set, 0, 1);
    expect(await rowKept(ID, WalletKinds.piecesUsed)).toEqual({
      at: expect.any(Number),
      setId: set.setId,
      which: [expect.any(Number), expect.any(Number)]
    });
    expect(piecesOf(ID)).toMatchObject({ setId: set.setId, threshold: 2, partial: true });
    expect(canComeBack(waysBackOf(ID))).toBe('yes');
  });

  it('that are gone after two recoveries leave no way back, and the second asks again', async () => {
    const set = await splitSecret(ROOT, places, 2);
    const seen = { drive: 'never', safe: 'never', sister: 'never', bank: 'never' } as const;
    await aWalletHere({ secret: ROOT, passkeys: [testPasskey('cred-8')] });
    await placePieces(ROOT, set, seen);
    const now = aSession();
    await backBy(now, set, 0, 1);
    await usedPiecesAreGone(ID);
    expect(piecesOf(ID)?.pieces.map((piece) => pieceIsLost(piece))).toEqual([true, true, false, false]);
    expect(canComeBack(waysBackOf(ID))).toBe('yes');
    act(() => now().lock());
    await reachesPhase(now, 'locked');
    await backBy(now, set, 2, 3);
    await usedPiecesAreGone(ID);
    /* RED WHEN: a person who has lost all four pieces is told that two of them bring the wallet back. */
    expect(canComeBack(waysBackOf(ID))).toBe('no');
    expect(piecesOf(ID)?.pieces.map(({ holder }) => holder)).toEqual(['drive', 'safe', 'sister', 'bank']);
  });
});

describe('another passkey for the open wallet', () => {
  const opened = async (): Promise<() => Session> => {
    await aWalletHere({ secret: ROOT, passkeys: [authenticator.passkey] });
    const now = aSession();
    await act(() => now().unlock());
    await reachesPhase(now, 'unlocked');
    return now;
  };

  it('is made only after one that it has', async () => {
    const now = await opened();
    await act(() => now().makeAnotherPasskey());
    /* RED WHEN: somebody at an open wallet gives it a passkey of their own. */
    expect(authenticator.makes).not.toHaveBeenCalled();
    authenticator.prompt.mockImplementationOnce(promptClosed);
    expect(await act(() => now().allowAnotherPasskey())).toBe(false);
    await act(() => now().makeAnotherPasskey());
    expect(authenticator.makes).not.toHaveBeenCalled();

    expect(await act(() => now().allowAnotherPasskey())).toBe(true);
    await act(() => now().makeAnotherPasskey());
    expect(passkeysOf(ID)).toEqual(['cred-1', 'made-1']);
    /* The device is told of the ones it has, so that it makes another and none in their place. */
    expect(authenticator.makes.mock.lastCall?.[0].publicKey.excludeCredentials).toHaveLength(1);
    await act(() => now().makeAnotherPasskey());
    expect(authenticator.makes).toHaveBeenCalledOnce();
  });

  it('is not made once the wallet was locked in between', async () => {
    const now = await opened();
    await act(() => now().allowAnotherPasskey());
    act(() => now().lock());
    await reachesPhase(now, 'locked');
    await act(() => now().unlock());
    await reachesPhase(now, 'unlocked');
    await act(() => now().makeAnotherPasskey());
    expect(authenticator.makes).not.toHaveBeenCalled();
    expect(passkeysOf(ID)).toEqual(['cred-1']);
  });
});

describe('the proof for another passkey', () => {
  const allowed = async (): Promise<() => Session> => {
    await aWalletHere({ secret: ROOT, passkeys: [authenticator.passkey] });
    const now = aSession();
    await act(() => now().unlock());
    await reachesPhase(now, 'unlocked');
    expect(await act(() => now().allowAnotherPasskey())).toBe(true);
    expect(now().mayMakeAnother).toBe(true);
    return now;
  };
  const isGone = async (now: () => Session): Promise<void> => {
    expect(now().mayMakeAnother).toBe(false);
    await act(() => now().makeAnotherPasskey());
    /* RED WHEN: whoever comes to the open wallet later gives it a passkey of their own, on a proof its owner left behind. */
    expect(authenticator.makes).not.toHaveBeenCalled();
    expect(passkeysOf(ID)).toEqual(['cred-1']);
  };

  it('lasts a minute, however much the wallet is used', async () => {
    const now = await allowed();
    passes(MINUTE - 1_000);
    expect(now().mayMakeAnother).toBe(true);
    fireEvent.keyDown(document.body, { key: 'a' });
    passes(2_000);
    await isGone(now);
  });

  it('goes with the tab', async () => {
    const now = await allowed();
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    hidden.mockRestore();
    await isGone(now);
  });

  it('that comes after it was given up is not kept', async () => {
    const now = await allowed();
    act(() => now().dropAnotherPasskey());
    await isGone(now);
    let answer = (): void => undefined;
    const uses = authenticator.prompt.getMockImplementation();
    authenticator.prompt.mockImplementationOnce(async (ask) => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return uses?.(ask);
    });
    const asking = now().allowAnotherPasskey();
    await vi.waitFor(() => expect(authenticator.prompt).toHaveBeenCalledTimes(3));
    act(() => now().dropAnotherPasskey());
    answer();
    await act(() => asking);
    await isGone(now);
  });
});

it('a passkey asked again serves within a minute, whatever it was asked for', async () => {
  await aWalletHere({ secret: ROOT, passkeys: [authenticator.passkey] });
  const now = aSession();
  await act(() => now().unlock());
  await reachesPhase(now, 'unlocked');
  const proved = await act(() => now().askAgain('send'));
  passes(MINUTE + 1);
  /* RED WHEN: a proof that waited somewhere sends for whoever finds it. */
  expect(() => proved?.use('send', ID)).toThrow(/nothing was done/u);
});

it('a passkey is made for a new wallet, for one that arrives, and for an open one that proved its own, and nowhere else', () => {
  const src = import.meta.dirname;
  const names = (word: RegExp): readonly string[] =>
    readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.tsx?$/u.test(name) && !/\.test(-support)?\./u.test(name) && !name.startsWith('testing'))
      .filter((name) => word.test(readFileSync(join(src, name), 'utf8')))
      .sort();
  /* RED WHEN: a later screen makes a passkey for a wallet that somebody left locked. */
  expect(names(/\bcreatePasskey\b/u)).toEqual(['session/passkey-made.ts']);
  expect(names(/\bmakePasskey\b/u)).toEqual([
    'session/another-passkey.ts',
    'session/landing.ts',
    'session/passkey-made.ts',
    'session/recovering.ts'
  ]);
  expect(names(/\bnew RootNotKept\b/u)).toEqual(['session/arriving.ts']);
});

it('nothing but words, pieces and another device makes a root that arrives', () => {
  const now = aSession();
  // @ts-expect-error -- a screen that holds a wallet's root has no root that arrives
  const notOne = (): void => now().arrives({ how: 'device', secret: newSecret(), records: [] });
  expect(notOne).toBeTypeOf('function');
});
