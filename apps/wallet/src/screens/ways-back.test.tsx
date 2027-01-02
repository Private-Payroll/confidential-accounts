// @vitest-environment jsdom
/** What Home, Settings and a passkey that was not used say of how a wallet comes back when this browser is lost. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import type { Secret } from 'midnight-identity';
import { identityFromSecret, newSecret, splitSecret } from 'midnight-identity';
import type { Arrived } from 'midnight-identity/store';
import { walletIdOf, WalletKinds } from 'midnight-identity/store';
import { beforeEach, describe, expect, it } from 'vitest';

import { canComeBack } from '../accounts/can-come-back.js';
import { markPiece, piecesOf, placePieces } from '../accounts/pieces.js';
import { PasskeyNotUsed } from '../components/passkey-not-used.js';
import { day } from '../lib/day.js';
import { cleanup, fireEvent, render, screen, waitFor, within } from '../testing/render.js';
import { aFreshBrowser, aWalletHere, rowPut } from '../testing/wallets-here.js';
import { waysBackOf } from '../testing/ways-back-of.js';
import { Home } from './home.js';
import { IfYouLoseIt } from './settings-backup.js';
import { NoWayBackNote } from './settings-danger.js';

/* jsdom is its own realm, where Node's `Buffer` fails the crypto libraries' `instanceof Uint8Array`. */
Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

const AT = Date.UTC(2026, 11, 27, 12);
beforeEach(async () => {
  cleanup();
  await aFreshBrowser();
});

const here = async (arrived: Arrived = 'made'): Promise<{ readonly secret: Secret; readonly id: string }> => {
  const secret = newSecret();
  return { secret, id: await aWalletHere({ secret, arrived }) };
};
const says = (words: string): boolean => document.body.textContent.includes(words);
const linkTo = (name: string): string | null => screen.getByRole('link', { name }).getAttribute('href');
const NONE = 'This wallet has no way back yet.';
const threePieces = async (secret: Secret): Promise<void> => {
  const places = ['paper', 'cloud', 'sister'].map((holder) => ({ label: holder, holder }));
  await placePieces(secret, await splitSecret(secret, places, 2), { paper: null, cloud: 'never', sister: 'never' });
};
const home = (secret: Secret) => render(<Home identity={identityFromSecret(secret)} secret={secret} />);

describe('Home', () => {
  it('says that a wallet with no way back may be lost for good, and leads to both cures', async () => {
    const { secret } = await here();
    home(secret);
    expect(screen.getByText(NONE)).toBeTruthy();
    expect(
      says(
        'You may lose this money for good if you lose your passkey or this device, or if this browser’s data is cleared.'
      )
    ).toBe(true);
    const doors = [...(document.querySelector('[data-slot="alert"]')?.querySelectorAll('a') ?? [])];
    expect(doors.map((door) => [door.textContent, door.getAttribute('href')])).toEqual([
      ['Write down my words', `#/words/${walletIdOf(secret)}`],
      ['Make recovery pieces', '#/secure']
    ]);
    /* RED WHEN: a person is told that pieces are the only thing that brings a wallet back. */
    expect(says('Cut it into pieces and place them')).toBe(false);
  });

  it.each([
    ['its words are kept', WalletKinds.words],
    ['pieces brought it here', WalletKinds.piecesUsed]
  ])('warns no more once %s, in the tab that was open all along', async (_, kind) => {
    const { secret, id } = await here();
    home(secret);
    await rowPut(id, kind, { at: AT });
    await waitFor(() => expect(says(NONE)).toBe(false));
  });

  it('warns of a wallet from another device that came with no way back', async () => {
    const { secret } = await here('paired');
    home(secret);
    expect(screen.getByText(NONE)).toBeTruthy();
    expect(says('arrived from another device')).toBe(false);
  });
});

describe('Settings, if you lose your passkey or this device', () => {
  const settings = (secret: Secret) => {
    render(<IfYouLoseIt secret={secret} />);
    return within(screen.getByRole('region', { name: 'If you lose your passkey or this device' }));
  };

  it('names every way, with none of them yet, and that another device is not one', async () => {
    const { secret, id } = await here();
    const section = settings(secret);
    expect(section.getByText(NONE)).toBeTruthy();
    expect(section.getByText('Not written down yet')).toBeTruthy();
    expect(section.getByText('None. People and places you choose each keep one')).toBeTruthy();
    expect(section.getByText('It gets this wallet and most of its records')).toBeTruthy();
    expect(['Write down my words', 'Make recovery pieces', 'Add'].map(linkTo)).toEqual([
      `#/words/${id}`,
      '#/secure',
      '#/offer-device'
    ]);
    expect(says('Another device does not count as a way back')).toBe(true);
    expect(says('Nothing can take a wallet off a device that has it.')).toBe(true);
  });

  it('says the day the words were checked, and what to do when the paper is lost or was seen', async () => {
    const { secret, id } = await here();
    await rowPut(id, WalletKinds.words, { at: AT });
    const section = settings(secret);
    expect(section.getByText('You can get this wallet back with your 24 words.')).toBeTruthy();
    expect(says(`Checked on ${day(AT)}`)).toBe(true);
    expect(section.getAllByText(/Checked on/u)).toHaveLength(1);
    expect(says('Lost the paper? Show them and write them down again.')).toBe(true);
    expect(says('If somebody may have seen them, send your money to a new wallet')).toBe(true);
    expect(linkTo('Show them')).toBe(`#/words/${id}`);
    expect(says(NONE)).toBe(false);
  });

  it('says how many pieces bring it back', async () => {
    const { secret } = await here();
    await threePieces(secret);
    const section = settings(secret);
    expect(section.getByText('You can get this wallet back with any 2 of your 3 recovery pieces.')).toBeTruthy();
  });

  it('says the day pieces brought it here, until the person no longer has them', async () => {
    const { secret, id } = await here('recovered');
    await rowPut(id, WalletKinds.piecesUsed, { at: AT });
    const section = settings(secret);
    expect(section.getByText(`Pieces brought this wallet here on ${day(AT)}`)).toBeTruthy();
    fireEvent.click(section.getByRole('button', { name: 'I no longer have them' }));
    /* RED WHEN: pieces that are gone keep a wallet from ever being said to have no way back. */
    expect(await section.findByText(NONE)).toBeTruthy();
    expect(waysBackOf(id).piecesUsed).toBeNull();
  });
});

describe('a piece that is lost', () => {
  const rowOf = (place: string) => {
    const row = screen.getByText(place).closest('[data-piece]');
    if (!(row instanceof HTMLElement)) throw new Error('that piece has no row');
    return within(row);
  };
  const press = (place: string, name: string): void => {
    fireEvent.click(rowOf(place).getByRole('button', { name }));
  };

  it('is said by its place with no passkey, and takes the way back away once too few are left', async () => {
    const { secret } = await here();
    await threePieces(secret);
    render(<IfYouLoseIt secret={secret} />);
    press('paper', 'This piece is lost');
    expect(await rowOf('paper').findByText(`Marked lost on ${day(Date.now())}`)).toBeTruthy();
    /* RED WHEN: the green line counts a piece that the row under it says is lost. */
    expect(says('You can get this wallet back with any 2 of your recovery pieces. You have 2.')).toBe(true);
    expect(says('A lost piece still works for whoever finds it, even after you make new pieces.')).toBe(true);
    press('cloud', 'This piece is lost');
    /* RED WHEN: somebody with one piece in three is told that they can come back. */
    expect(await screen.findByText(NONE)).toBeTruthy();
    expect(screen.getByText('Not enough left')).toBeTruthy();
    expect(screen.getByText('Any 2 of 3 bring the wallet back. You have 1.')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Make a new set' })).toHaveLength(2);
    press('cloud', 'I found it');
    await waitFor(() => expect(says(NONE)).toBe(false));
    expect(rowOf('cloud').getByText(`Found on ${day(Date.now())}`)).toBeTruthy();
  });

  it('of a set that was put away has the button to say that it was found, and only a lost one has it', async () => {
    const { secret, id } = await here();
    await threePieces(secret);
    const [paper] = piecesOf(id)?.pieces ?? [];
    if (paper === undefined) throw new Error('no pieces were written down');
    await markPiece(id, paper, true);
    const places = ['bank', 'aunt'].map((holder) => ({ label: holder, holder }));
    await placePieces(secret, await splitSecret(secret, places, 2), { bank: null, aunt: 'never' });
    render(<IfYouLoseIt secret={secret} />);
    /* RED WHEN: a lost piece of an older set can never be said to be found. */
    expect(screen.getAllByRole('button', { name: 'I found it' })).toHaveLength(1);
    press('paper', 'I found it');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'I found it' })).toBeNull());
    expect(piecesOf(id)?.superseded[0]?.pieces[0]?.mark?.lost).toBe(false);
  });

  it('is shown as lost at Home too, which warns again', async () => {
    const { secret, id } = await here();
    await threePieces(secret);
    for (const piece of (piecesOf(id)?.pieces ?? []).slice(0, 2)) await markPiece(id, piece, true);
    home(secret);
    expect(screen.getByText(NONE)).toBeTruthy();
    /* RED WHEN: Home offers a first set to somebody whose Settings offer a new one, or offers one thing twice. */
    expect(screen.getAllByRole('link', { name: 'Make a new set' })).toHaveLength(1);
    expect(screen.queryByRole('link', { name: 'Make recovery pieces' })).toBeNull();
    /* RED WHEN: Home ticks a set that can no longer rebuild the wallet. */
    expect(says('This wallet has recovery pieces')).toBe(false);
  });

  it('that brought the wallet here, all of them, is said with one press', async () => {
    const { secret, id } = await here('recovered');
    const places = ['paper', 'cloud'].map((holder) => ({ label: holder, holder }));
    const set = await splitSecret(secret, places, 2);
    await placePieces(secret, set, { paper: AT, cloud: AT }, { partial: true });
    const which = piecesOf(id)?.pieces.map((piece) => piece.which);
    await rowPut(id, WalletKinds.piecesUsed, { at: AT, setId: set.setId, which });
    render(<IfYouLoseIt secret={secret} />);
    expect(canComeBack(waysBackOf(id))).toBe('yes');
    fireEvent.click(screen.getByRole('button', { name: 'I no longer have them' }));
    expect(await screen.findByText(NONE)).toBeTruthy();
    expect(waysBackOf(id).piecesUsed).toBeNull();
    expect(canComeBack(waysBackOf(id))).toBe('no');
  });
});

describe('before a wallet is forgotten', () => {
  const note = (id: string): string => {
    cleanup();
    render(<NoWayBackNote walletId={id} />);
    return document.body.textContent;
  };

  it('says whether it can come back, by what this browser knows', async () => {
    const { id } = await here();
    expect(note(id)).toContain('forgetting it loses the money in every account');
    expect(linkTo('Write down its 24 words first')).toBe(`#/words/${id}`);
    await rowPut(id, WalletKinds.words, { at: AT });
    expect(note(id)).toContain('Your 24 words bring this wallet back, with every account in it.');
    const other = await here();
    await threePieces(other.secret);
    expect(note(other.id)).toContain('Your recovery pieces bring this wallet back');
    expect(note((await here('paired')).id)).toContain('This browser has no record that you kept this wallet’s words');
  });
});

describe('a passkey that was not used', () => {
  const MORE = 'Without that passkey this wallet cannot send or show its words.';
  it('says what else that may mean where nothing else brings the wallet back, and only there', async () => {
    const { id } = await here();
    render(<PasskeyNotUsed nothingWas="sent" walletId={id} />);
    expect(says('Your passkey was not used, so nothing was sent.')).toBe(true);
    expect(says(MORE)).toBe(true);
    await rowPut(id, WalletKinds.words, { at: AT });
    await waitFor(() => expect(says(MORE)).toBe(false));
  });
});
