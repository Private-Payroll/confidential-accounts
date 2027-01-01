// @vitest-environment jsdom
/** Whether a person could get their wallet back in an empty browser, from the rows this browser keeps of it. */
import { newSecret } from 'midnight-identity';
import type { Arrived } from 'midnight-identity/store';
import { WalletKinds } from 'midnight-identity/store';
import { beforeEach, describe, expect, it } from 'vitest';

import { aFreshBrowser, aWalletHere, rowPut } from '../testing/wallets-here.js';
import { waysBackOf } from '../testing/ways-back-of.js';
import { canComeBack } from './can-come-back.js';

beforeEach(async () => {
  await aFreshBrowser();
});

const plan = (threshold: number, holders: readonly string[]) => ({
  threshold,
  rebuiltAt: 1,
  partial: false,
  superseded: [],
  pieces: holders.map((holder) => ({ label: holder, holder, lastVerified: null }))
});
const here = (arrived: Arrived): Promise<string> => aWalletHere({ secret: newSecret(), arrived });
const answer = (id: string) => canComeBack(waysBackOf(id));

describe('a wallet can come back', () => {
  it.each([
    ['once its words were shown to be kept', WalletKinds.words, { at: 5 }],
    ['once its pieces are placed', WalletKinds.pieces, plan(2, ['drive', 'safe', 'sister'])],
    ['when pieces brought it here', WalletKinds.piecesUsed, { at: 5 }]
  ])('%s', async (_, kind, value) => {
    const id = await here('made');
    /* RED WHEN: a person whose wallet is lost with this browser is told nothing. */
    expect(answer(id)).toBe('no');
    await rowPut(id, kind, value);
    expect(answer(id)).toBe('yes');
  });
});

it('once pieces brought it here, by their plan where there is one, and by their day alone where there is none', async () => {
  const id = await here('recovered');
  await rowPut(id, WalletKinds.piecesUsed, { at: 5 });
  const lost = { ...plan(2, ['drive', 'safe']) };
  await rowPut(id, WalletKinds.pieces, {
    ...lost,
    pieces: lost.pieces.map((p) => ({ ...p, mark: { lost: true, at: 9 } }))
  });
  /* RED WHEN: pieces that were used once count for ever, also after each of them is marked lost. */
  expect(answer(id)).toBe('no');
});

describe('it is not said to come back', () => {
  it.each([
    ['a mark that cannot be read', WalletKinds.words, 'nonsense'],
    ['a mark of no day', WalletKinds.words, {}],
    ['a plan that does not stand up', WalletKinds.pieces, plan(3, ['drive', 'safe'])]
  ])('by %s', async (_, kind, value) => {
    const id = await here('made');
    await rowPut(id, kind, value);
    /* RED WHEN: a tick is drawn from something nobody could use. */
    expect(answer(id)).toBe('no');
  });

  it('because a passkey is copied to a cloud, or because another device sent it', async () => {
    expect(answer(await here('recovered'))).toBe('no');
    /* RED WHEN: a wallet that came with no way back is said to have one somewhere, and its person does nothing. */
    expect(answer(await here('paired'))).toBe('no');
  });
});

it('a paired wallet whose words are then kept is known to come back', async () => {
  const id = await here('paired');
  await rowPut(id, WalletKinds.words, { at: 5 });
  expect(waysBackOf(id)).toMatchObject({ words: 5, piecesUsed: null, pieces: null });
  expect(answer(id)).toBe('yes');
});
