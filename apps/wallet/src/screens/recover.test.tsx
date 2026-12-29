// @vitest-environment jsdom
import type * as Identity from 'midnight-identity';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { found } from '../testing/found.js';
import { cleanup, fireEvent, render, screen, waitFor } from '../testing/render.js';

/* Recovery, end to end: real pieces of a real split, through the real screen. Only the passkey ceremony is stood in
 * for. */

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));

vi.mock('midnight-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof Identity>();
  return { ...actual, verifyRegistration: vi.fn(), verifyAssertion: vi.fn() };
});

import { verifyRegistration } from 'midnight-identity';
import { createPasskey } from 'midnight-identity/browser';
import { newSecret } from 'midnight-identity/keys/derivation';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import type { Passkey } from 'midnight-identity/passkey/verify';
import type { PieceSet } from 'midnight-identity/recovery/pieces';
import { fingerprintOf, splitSecret } from 'midnight-identity/recovery/pieces';
import { walletIdOf } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { piecesOf, placePieces } from '../accounts/pieces.js';
import { beganAs, heldWallets, openWalletId } from '../accounts/wallets-held.js';
import type { RegistryFinder } from '../chain/private-registry-on-chain.js';
import { SessionProvider, useSession } from '../session.js';
import { aFreshBrowser, aWalletHere, loadedAgain, rowEdited, secretOf } from '../testing/wallets-here.js';
import { Recover } from './recover.js';

let browser: TestBrowser;

const mockCreatePasskey = vi.mocked(createPasskey);
const mockVerifyRegistration = vi.mocked(verifyRegistration);

const passkeyFixture = (credentialId: string): Passkey => ({
  credentialId,
  personHandle: 'person-1',
  publicKeySpki: new Uint8Array([1, 2, 3]),
  algorithm: -7,
  signCount: 0,
  provenBySignIn: false,
  rpId: 'localhost',
  syncsToACloud: false,
  backedUpNow: false,
  transports: []
});

const registrationFixture = {
  credentialId: 'cred-recovered',
  personHandle: 'cGVyc29uLTE',
  clientDataJSON: new Uint8Array(),
  authenticatorData: new Uint8Array(),
  publicKeySpki: new Uint8Array([1, 2, 3]),
  publicKeyAlgorithm: -7,
  transports: []
};

function Probe(): ReactNode {
  const session = useSession();
  return (
    <div data-testid="phase-probe">
      <span data-testid="phase">{session.phase.name}</span>
      <span data-testid="secret-fp">
        {session.phase.name === 'unlocked' ? toBase64Url(fingerprintOf(session.phase.secret)) : ''}
      </span>
      {/* What the PROVIDER holds, not what a sentence says — the
       * pieces-dropped claim is pinned against this, at the call site. */}
      <span data-testid="gathered-count">
        {session.recovery === null ? '-' : String(session.recovery.gathered.length)}
      </span>
    </div>
  );
}

/* The find a finished recovery runs, here asked of no chain: each identity it was asked for is kept. */
const findsAsked: unknown[] = [];
const find: RegistryFinder = async (identity) => {
  findsAsked.push(identity);
  return { of: 'no-registries', network: 'preprod' };
};

const mount = (): void => {
  findsAsked.length = 0;
  render(
    <SessionProvider>
      <Recover find={find} />
      <Probe />
    </SessionProvider>
  );
};

const addPiece = (set: PieceSet, index: number, holder?: string): void => {
  fireEvent.change(screen.getByLabelText("The piece's letters, from its card"), {
    target: { value: (toBase64Url(set.pieces[index]?.bytes ?? new Uint8Array()).match(/.{1,4}/g) ?? []).join(' ') }
  });
  fireEvent.change(screen.getByLabelText('Where this piece came from'), {
    target: { value: holder ?? set.pieces[index]?.placement.holder ?? `piece-${index}` }
  });
  fireEvent.click(screen.getByText('Add this piece'));
};

const PLACEMENTS = [
  { label: 'Cloud', holder: 'my cloud' },
  { label: 'Paper', holder: 'the safe' },
  { label: 'Person', holder: 'my sister' }
];

beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  browser = await aFreshBrowser();
});

describe('recovery on a machine that never had the account', () => {
  it('gathers real pieces, reads the threshold OFF them, finishes, and unlocks the SAME account', async () => {
    const secret = newSecret();
    const set = await splitSecret(secret, PLACEMENTS, 2);
    mockCreatePasskey.mockResolvedValue(registrationFixture);
    mockVerifyRegistration.mockResolvedValue(passkeyFixture('cred-recovered'));
    mount();

    addPiece(set, 0);
    /* One piece in — and the need came off the piece itself. */
    expect(screen.getByText('1 of 2 pieces.')).toBeTruthy();

    addPiece(set, 2);
    expect(screen.getByText(/Enough pieces — 2 of the 2 needed are in\./)).toBeTruthy();

    /* RED WHEN: a tab closed right after the landing leaves a recovered wallet that home calls not secured. */
    let atFirst: number | undefined;
    const stop = walletStore().subscribe(() => {
      if (walletStore().wallets().length > 0) atFirst ??= piecesOf(walletIdOf(secret))?.pieces.length ?? 0;
    });
    fireEvent.click(screen.getByText('Put the account back on this machine'));
    await waitFor(() => expect(screen.getByTestId('phase').textContent).toBe('unlocked'));
    stop();
    expect(atFirst).toBe(2);
    /* THE account, not an account: the unlocked identity derives from the
     * secret the pieces were cut from. */
    expect(screen.getByTestId('secret-fp').textContent).toBe(toBase64Url(fingerprintOf(secret)));
    /* The gate was re-established with a fresh credential for this machine. */
    expect(
      walletStore()
        .passkeysOf(openWalletId())
        .map((p) => p.credentialId)
    ).toEqual(['cred-recovered']);
    /* And the completed screen claims what happened, pieces dropped — by design —
     * including the ceremony's own outcome as its own fact. */
    expect(screen.getByText(/The account is back\./)).toBeTruthy();
    expect(screen.getByText(/A new passkey opens it here\./)).toBeTruthy();
    /* RED WHEN: a recovery that opened the wallet does not look for the companies its own entries name, once. */
    expect(await screen.findByText(/lists no registry to find your companies in/)).toBeTruthy();
    expect(findsAsked).toHaveLength(1);

    /* The landing wrote where the pieces are: the holders as the person named them, marked as perhaps not all. */
    const record = piecesOf(walletIdOf(secret));
    expect(record).not.toBeNull();
    expect(record?.partial).toBe(true);
    expect(record?.threshold).toBe(2);
    expect(record?.pieces.map((p) => p.holder).sort()).toEqual(['my cloud', 'my sister'].sort());
    /* Used a moment ago is the strongest freshness there is — a date, not a
     * guess about whether the home can be asked. */
    for (const piece of record?.pieces ?? []) {
      expect(typeof piece.lastVerified).toBe('number');
    }
  });

  /* A wallet put back from its pieces is older than this browser, so no date is given as when it was made. */
  it('a recovery stamps NOTHING — the account is older than this browser', async () => {
    const secret = newSecret();
    const set = await splitSecret(secret, PLACEMENTS, 2);
    mockCreatePasskey.mockResolvedValue(registrationFixture);
    mockVerifyRegistration.mockResolvedValue(passkeyFixture('cred-recovered'));
    mount();

    addPiece(set, 0);
    addPiece(set, 2);
    fireEvent.click(screen.getByText('Put the account back on this machine'));
    await waitFor(() => expect(screen.getByTestId('phase').textContent).toBe('unlocked'));

    expect([beganAs(walletIdOf(secret), 'made'), beganAs(walletIdOf(secret), 'paired')]).toEqual([null, null]);
  });

  it('tells the person whose last piece is elsewhere to carry the CARDS', () => {
    /* A recovery is held in memory alone, so it can only be finished where its pieces were gathered. */
    mount();
    expect(screen.getByText(/take your cards/)).toBeTruthy();
    expect(screen.getByText(/this half-finished recovery cannot travel/)).toBeTruthy();
  });

  it('two pieces from the same holder count once', async () => {
    const secret = newSecret();
    const set = await splitSecret(secret, PLACEMENTS, 2);
    mount();
    addPiece(set, 0, 'same-holder');
    addPiece(set, 1, 'same-holder');
    /* Replaced, not added: still one. */
    expect(screen.getByText('1 of 2 pieces.')).toBeTruthy();
  });

  it('a piece from a DIFFERENT ACCOUNT is refused at the door, in the library’s words', async () => {
    const secretA = newSecret();
    const setA = await splitSecret(secretA, PLACEMENTS, 2);
    const setB = await splitSecret(newSecret(), PLACEMENTS, 2);
    mount();
    addPiece(setA, 0);
    fireEvent.change(screen.getByLabelText("The piece's letters, from its card"), {
      target: { value: toBase64Url(setB.pieces[1]?.bytes ?? new Uint8Array()) }
    });
    fireEvent.change(screen.getByLabelText('Where this piece came from'), {
      target: { value: 'the safe' }
    });
    fireEvent.click(screen.getByText('Add this piece'));
    /* Refused when it is offered, in the library's own words, and never counted towards enough. */
    expect(document.querySelector('.error')?.textContent ?? '').toMatch(/from a DIFFERENT ACCOUNT/);
    expect(screen.getByText('1 of 2 pieces.')).toBeTruthy();
    expect(screen.queryByText('Put the account back on this machine')).toBeNull();
    expect(screen.getByTestId('phase').textContent).not.toBe('unlocked');
    expect(heldWallets()).toEqual([]);
  });

  it('a piece from a DIFFERENT CUT of the same account is named as exactly that', async () => {
    /* The rules keep superseded sets alive by design, so this is the ordinary
     * mix-up: old and new cards from the same drawer. */
    const secretA = newSecret();
    const setOld = await splitSecret(secretA, PLACEMENTS, 2);
    const setNew = await splitSecret(secretA, PLACEMENTS, 2);
    mount();
    addPiece(setNew, 0);
    fireEvent.change(screen.getByLabelText("The piece's letters, from its card"), {
      target: { value: toBase64Url(setOld.pieces[1]?.bytes ?? new Uint8Array()) }
    });
    fireEvent.change(screen.getByLabelText('Where this piece came from'), {
      target: { value: 'the safe' }
    });
    fireEvent.click(screen.getByText('Add this piece'));
    expect(document.querySelector('.error')?.textContent ?? '').toMatch(/different cut of the same account/);
    expect(screen.getByText('1 of 2 pieces.')).toBeTruthy();
  });

  it('garbage that is not a piece gets a sentence, not a crash', () => {
    mount();
    fireEvent.change(screen.getByLabelText("The piece's letters, from its card"), {
      target: { value: '!!!not-a-piece!!!' }
    });
    fireEvent.click(screen.getByText('Add this piece'));
    expect(document.querySelector('.error')?.textContent ?? '').not.toBe('');
  });

  it('cancelling drops the gathered pieces — every one — and offers a clean start', async () => {
    const secret = newSecret();
    const set = await splitSecret(secret, PLACEMENTS, 2);
    mount();
    addPiece(set, 0);
    expect(screen.getByTestId('gathered-count').textContent).toBe('1');
    fireEvent.click(screen.getByText(/Stop this recovery/));
    expect(screen.getByText('This recovery was stopped.')).toBeTruthy();
    expect(screen.getByText(/pieces it had gathered were\s+dropped/)).toBeTruthy();
    /* Read off what the provider holds, not off the sentence: a recovery that kept its bytes would be red. */
    expect(screen.getByTestId('gathered-count').textContent).toBe('0');
    fireEvent.click(screen.getByText('Start a new recovery'));
    expect(screen.getByText('Recover an account.')).toBeTruthy();
  });

  it('a cancelled ceremony after the rebuild leaves the account LANDED, behind the doorway phase', async () => {
    const secret = newSecret();
    const set = await splitSecret(secret, PLACEMENTS, 2);
    mockCreatePasskey.mockRejectedValue(new Error('the passkey was not created — it was cancelled, or it timed out.'));
    mount();
    addPiece(set, 0);
    addPiece(set, 1);
    fireEvent.click(screen.getByText('Put the account back on this machine'));
    await waitFor(() => expect(screen.getByTestId('phase').textContent).toBe('account-no-passkey'));
    /* The recovered secret is sealed on this machine despite the cancelled
     * gate — the doorway screen's adopt button finishes the job. */
    expect(await secretOf(walletIdOf(secret))).toEqual(secret);

    /* The screen says that one step is left, why it failed, and where to go on. */
    expect(screen.getByText(/one step left/)).toBeTruthy();
    expect(screen.queryByText(/A new passkey opens it here/)).toBeNull();
    /* RED WHEN: the companies are looked for before this machine can open the wallet. */
    expect(findsAsked).toEqual([]);
    expect(screen.getByText(/it was cancelled, or it timed out\./)).toBeTruthy();
    expect(screen.getByText(/Make a new passkey for this wallet/)).toBeTruthy();
  });

  it('the landing itself retires the OLD passkey record, not the ceremony', async () => {
    /* RED WHEN: a cancelled prompt leaves the wallet behind the passkey it had before, which may be gone for good. */
    const secret = newSecret();
    await aWalletHere({ secret, passkeys: [passkeyFixture('cred-old')] });
    const set = await splitSecret(secret, PLACEMENTS, 2);
    mockCreatePasskey.mockRejectedValue(new Error('cancelled at the sheet.'));
    mount();
    addPiece(set, 0);
    addPiece(set, 1);
    fireEvent.click(screen.getByText('Put the account back on this machine'));
    /* The doorway, in EVERY browser — not `locked` behind a stale credential. */
    await waitFor(() => expect(screen.getByTestId('phase').textContent).toBe('account-no-passkey'));
    expect(walletStore().passkeysOf(openWalletId())).toEqual([]);
  });

  it('a landing that cannot store says so, and the recovery is NOT spent', async () => {
    /* A browser that could not keep the wallet must not say that it is back, nor refuse the next try. */
    const secret = newSecret();
    const set = await splitSecret(secret, PLACEMENTS, 2);
    mount();
    addPiece(set, 0);
    addPiece(set, 1);
    browser.fill('for-good');
    fireEvent.click(screen.getByText('Put the account back on this machine'));
    /* The storage sentence, on THIS screen's error line — and the screen is
     * still the gathering screen, because nothing completed. */
    expect(await screen.findByText(/browser has no space left/)).toBeTruthy();
    expect(screen.queryByText(/The account is back/)).toBeNull();
    expect(screen.getByText(/Enough pieces/)).toBeTruthy();

    /* Storage returns; the SAME press finishes the SAME session. */
    browser.fill('freed');
    mockCreatePasskey.mockResolvedValue(registrationFixture);
    mockVerifyRegistration.mockResolvedValue(passkeyFixture('cred-recovered'));
    fireEvent.click(screen.getByText('Put the account back on this machine'));
    await waitFor(() => expect(screen.getByTestId('phase').textContent).toBe('unlocked'));
    expect(screen.getByTestId('secret-fp').textContent).toBe(toBase64Url(fingerprintOf(secret)));
  });

  it('withdrawing a piece steps the count back', async () => {
    const secret = newSecret();
    const set = await splitSecret(secret, PLACEMENTS, 2);
    mount();
    addPiece(set, 0);
    addPiece(set, 1);
    fireEvent.click(found(screen.getAllByText('Take it back out')[0]));
    expect(screen.getByText('1 of 2 pieces.')).toBeTruthy();
  });
});

describe('the landing over what is already here', () => {
  const gatherReady = async (): Promise<void> => {
    const other = newSecret();
    const set = await splitSecret(other, PLACEMENTS, 2);
    addPiece(set, 0);
    addPiece(set, 1);
    await screen.findByText(/Enough pieces/);
  };

  it('a clean browser: the finish is one button, and says nothing is replaced', async () => {
    mount();
    await gatherReady();
    expect(screen.getByText('Put the account back on this machine')).toBeTruthy();
    expect(screen.getByText(/Nothing is stored in this browser, so nothing is replaced/)).toBeTruthy();
    expect(screen.queryByText(/already holds a wallet/)).toBeNull();
  });

  /* A recovery adds a wallet beside the one that is here, so nothing has to be confirmed. */
  it('a browser already holding a wallet: one button, and it says what is here is kept', async () => {
    const existing = newSecret();
    await aWalletHere({ secret: existing, passkeys: [] });
    await placePieces(existing, await splitSecret(existing, PLACEMENTS, 2), {
      'my cloud': 'never',
      'the safe': null,
      'my sister': 'never'
    });
    mount();
    await gatherReady();

    /* The one-click primary button is here, for every landing. */
    expect(screen.getByText('Put the account back on this machine')).toBeTruthy();
    /* And the danger apparatus is gone, because the danger is. */
    expect(screen.queryByText('Replace the wallet stored here…')).toBeNull();
    expect(screen.queryByText(/destroyed for good/)).toBeNull();
    expect(screen.queryByText(/This replaces/)).toBeNull();

    /* What is here is NAMED, and the sentence says it stays — before the
     * ceremony, which is what the change asks for. */
    expect(screen.getByText(/This browser already holds one wallet/)).toBeTruthy();
    expect(screen.getByText(/Nothing stored here is replaced/)).toBeTruthy();
  });

  it('A WALLET HERE THAT WILL NOT OPEN IS PUT RIGHT BY ITS OWN PIECES, with a new passkey', async () => {
    const secret = newSecret();
    const id = await aWalletHere({ secret, passkeys: [passkeyFixture('cred-old')] });
    /* Damaged so that its key opens nothing. */
    await rowEdited(browser, id, { root: new Uint8Array(48) });
    await expect(secretOf(id)).rejects.toThrow();
    mockCreatePasskey.mockResolvedValue(registrationFixture);
    mockVerifyRegistration.mockResolvedValue(passkeyFixture('cred-recovered'));
    mount();
    const set = await splitSecret(secret, PLACEMENTS, 2);
    addPiece(set, 0);
    addPiece(set, 1);
    await screen.findByText(/Enough pieces/);
    fireEvent.click(screen.getByText('Put the account back on this machine'));
    await waitFor(() => expect(screen.getByTestId('phase').textContent).toBe('unlocked'));
    await loadedAgain(browser);
    /* RED WHEN: the row that would not open is kept, so the person's own pieces cannot let them in. */
    expect(await secretOf(id)).toEqual(secret);
    expect(heldWallets()).toHaveLength(1);
    expect(
      walletStore()
        .passkeysOf(id)
        .map((p) => p.credentialId)
    ).toEqual(['cred-recovered']);
  });

  it('THE LANDING ADDS A WALLET: the one that was here still opens afterwards', async () => {
    const existing = newSecret();
    const existingSlot = await aWalletHere({ secret: existing, passkeys: [] });
    await placePieces(existing, await splitSecret(existing, PLACEMENTS, 2), {
      'my cloud': 'never',
      'the safe': null,
      'my sister': 'never'
    });
    const existingMap = piecesOf(existingSlot);

    mockCreatePasskey.mockResolvedValue(registrationFixture);
    mockVerifyRegistration.mockResolvedValue(passkeyFixture('cred-recovered'));
    mount();

    const other = newSecret();
    const set = await splitSecret(other, PLACEMENTS, 2);
    addPiece(set, 0);
    addPiece(set, 1);
    await screen.findByText(/Enough pieces/);
    fireEvent.click(screen.getByText('Put the account back on this machine'));
    await waitFor(() => expect(screen.getByTestId('phase').textContent).toBe('unlocked'));

    /* TWO WALLETS, and the recovered one is the one that is open. */
    expect(heldWallets()).toHaveLength(2);
    const recoveredSlot = found(heldWallets().find((w) => w.id !== existingSlot)).id;
    expect(await secretOf(recoveredSlot)).toEqual(other);

    /* The wallet that was here still opens to its own secret, and where its pieces are is untouched. */
    expect(await secretOf(existingSlot)).toEqual(existing);
    expect(piecesOf(existingSlot)).toEqual(existingMap);
    expect(piecesOf(walletIdOf(other))?.superseded ?? []).toHaveLength(0);
  });
});

describe('what the door refuses to count, at the screen', () => {
  const typePiece = (bytes: Uint8Array, from: string): void => {
    fireEvent.change(screen.getByLabelText("The piece's letters, from its card"), {
      target: { value: toBase64Url(bytes) }
    });
    fireEvent.change(screen.getByLabelText('Where this piece came from'), {
      target: { value: from }
    });
    fireEvent.click(screen.getByText('Add this piece'));
  };

  it('a blob the library cannot read is refused in its words, and moves nothing', () => {
    mount();
    typePiece(new Uint8Array(10), 'the safe');
    expect(document.querySelector('.error')?.textContent ?? '').toMatch(/a recovery piece is more than/);
    /* No progress card appeared — nothing was counted. */
    expect(screen.queryByText(/of \d+ pieces\./)).toBeNull();
  });

  it('a piece that disagrees about the threshold is refused BY NAME and the number stands', async () => {
    const secret = newSecret();
    const set = await splitSecret(secret, PLACEMENTS, 2);
    mount();
    addPiece(set, 0);
    expect(screen.getByText('1 of 2 pieces.')).toBeTruthy();

    /* A real piece with only its threshold changed, so that check is the one that refuses. */
    const altered = Uint8Array.from(set.pieces[1]?.bytes ?? new Uint8Array());
    altered[1] = 9;
    typePiece(altered, 'the safe');
    expect(document.querySelector('.error')?.textContent ?? '').toMatch(
      /says 9 pieces are needed, and the piece already in says 2/
    );
    /* Never "2 of 9": the agreed number describes the pieces that are in. */
    expect(screen.getByText('1 of 2 pieces.')).toBeTruthy();
    expect(screen.queryByText(/of 9 pieces/)).toBeNull();
  });

  it('a replacement says which piece it replaced', async () => {
    const secret = newSecret();
    const set = await splitSecret(secret, PLACEMENTS, 2);
    mount();
    addPiece(set, 0, 'same-holder');
    addPiece(set, 1, 'Same-Holder');
    expect(screen.getByText('1 of 2 pieces.')).toBeTruthy();
    expect(screen.getByText(/That replaced the piece already entered from “same-holder”/)).toBeTruthy();
  });
});
