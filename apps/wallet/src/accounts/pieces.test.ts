// @vitest-environment jsdom
/** Where the pieces of a wallet are, read back after damage: the home screen says "secured" on this record alone. */
import { newSecret, type Secret } from 'midnight-identity/keys/derivation';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import type { PieceSet, Placement } from 'midnight-identity/recovery/pieces';
import { readPieceHeader, splitSecret } from 'midnight-identity/recovery/pieces';
import { enoughLeft, WalletKinds } from 'midnight-identity/store';
import { beforeEach, describe, expect, it } from 'vitest';

import { aFreshBrowser, aWalletHere, rowKept, rowPut } from '../testing/wallets-here.js';
import { markPiece, piecesOf, placePieces, usedPiecesAreGone } from './pieces.js';

beforeEach(async () => {
  await aFreshBrowser();
});

const PLACEMENTS: readonly Placement[] = [
  { label: 'My Google account', holder: 'google:me' },
  { label: 'Printed card', holder: 'paper' },
  { label: 'Old laptop', holder: 'device:old' }
];
const VERIFICATION = { 'google:me': 1_000, paper: null, 'device:old': 'never' } as const;

interface Placed {
  readonly id: string;
  readonly secret: Secret;
  readonly set: PieceSet;
  readonly row: object;
}

const rowOf = (id: string): Promise<unknown> => rowKept(id, WalletKinds.pieces);

async function aSecuredWallet(): Promise<Placed> {
  const secret = newSecret();
  const id = await aWalletHere({ secret });
  const set = await splitSecret(secret, PLACEMENTS, 2);
  await placePieces(secret, set, VERIFICATION);
  const row = await rowOf(id);
  if (typeof row !== 'object' || row === null) throw new Error('nothing was written');
  return { id, secret, set, row };
}

/** Puts a row in the place of the plan, as damage would leave it, and reads the plan back. */
async function afterDamage(id: string, value: unknown): Promise<ReturnType<typeof piecesOf>> {
  await rowPut(id, WalletKinds.pieces, value);
  return piecesOf(id);
}

describe('placing the pieces', () => {
  it('rebuilds the wallet first, and dates it by its own clock', async () => {
    const before = Date.now();
    const { id } = await aSecuredWallet();
    const plan = piecesOf(id);
    expect([plan?.threshold, plan?.partial, plan?.superseded]).toEqual([2, false, []]);
    expect(plan?.pieces.map((p) => [p.holder, p.lastVerified])).toEqual([
      ['google:me', 1_000],
      ['paper', null],
      ['device:old', 'never']
    ]);
    expect(plan?.rebuiltAt).toBeGreaterThanOrEqual(before);
    expect(plan?.rebuiltAt).toBeLessThanOrEqual(Date.now());
  });

  it('writes nothing for pieces of another wallet, or a holder nothing is said of', async () => {
    const secret = newSecret();
    const id = await aWalletHere({ secret });
    await expect(placePieces(secret, await splitSecret(newSecret(), PLACEMENTS, 2), VERIFICATION)).rejects.toThrow();
    const own = await splitSecret(secret, PLACEMENTS, 2);
    await expect(placePieces(secret, own, { paper: null })).rejects.toThrow(/Nothing says whether/u);
    expect(await rowOf(id)).toBeUndefined();
  });

  it('never writes the pieces themselves', async () => {
    const { set, row } = await aSecuredWallet();
    const kept = JSON.stringify(row);
    for (const { bytes } of set.pieces) {
      for (const form of [
        toBase64Url(bytes),
        Buffer.from(bytes).toString('base64'),
        Buffer.from(bytes).toString('hex')
      ])
        expect(kept).not.toContain(form);
      expect(kept).not.toContain(JSON.stringify(Array.from(bytes)));
    }
  });

  it('keeps every older set listed, since its pieces still work', async () => {
    const { id, secret } = await aSecuredWallet();
    const second = [
      { label: 'New cloud', holder: 'cloud-two' },
      { label: 'New paper', holder: 'paper-two' }
    ];
    await placePieces(secret, await splitSecret(secret, second, 2), { 'cloud-two': 'never', 'paper-two': null });
    expect(piecesOf(id)?.superseded.map((set) => set.pieces.map((p) => p.holder))).toEqual([
      ['google:me', 'paper', 'device:old']
    ]);
    await placePieces(secret, await splitSecret(secret, PLACEMENTS, 2), VERIFICATION, { partial: true });
    expect(piecesOf(id)?.superseded).toHaveLength(2);
    expect(piecesOf(id)).toMatchObject({ partial: false, pieces: [{ holder: 'cloud-two' }, { holder: 'paper-two' }] });
  });

  it('keeps which cut it is and which piece each one is, and says so of none that was kept without', async () => {
    const { id, set, row } = await aSecuredWallet();
    const plan = piecesOf(id);
    expect(plan?.setId).toBe(set.setId);
    expect(new Set(plan?.pieces.map(({ which }) => which)).size).toBe(3);
    const { setId: _, ...before } = { setId: '', ...row, pieces: plan?.pieces.map(({ which: _w, ...rest }) => rest) };
    const read = await afterDamage(id, before);
    /* RED WHEN: a wallet secured before pieces could be marked is said to have no way back. */
    expect(read?.pieces).toHaveLength(3);
    expect(read?.setId).toBeUndefined();
    expect(enoughLeft(read)).toBe(true);
  });

  it('is of one wallet alone', async () => {
    const other = await aWalletHere();
    const { id } = await aSecuredWallet();
    // RED WHEN: one wallet's plan says that another is secured.
    expect([piecesOf(other), piecesOf(id)?.threshold]).toEqual([null, 2]);
  });
});

describe('a piece that is lost', () => {
  it('is marked with its day, counts for nothing, and may be found again', async () => {
    const { id } = await aSecuredWallet();
    const [drive, paper] = piecesOf(id)?.pieces ?? [];
    if (drive === undefined || paper === undefined) throw new Error('no pieces were written down');
    await markPiece(id, drive, true);
    expect(piecesOf(id)?.pieces[0]?.mark).toEqual({ lost: true, at: expect.any(Number) });
    expect(enoughLeft(piecesOf(id))).toBe(true);
    await markPiece(id, paper, true);
    /* RED WHEN: a set with one piece left is still said to bring the wallet back. */
    expect(enoughLeft(piecesOf(id))).toBe(false);
    await markPiece(id, paper, false);
    expect(piecesOf(id)?.pieces[1]?.mark).toEqual({ lost: false, at: expect.any(Number) });
    expect(enoughLeft(piecesOf(id))).toBe(true);
  });

  it('lets an older set that can rebuild the wallet take the place of one that no longer can, whichever way that is said', async () => {
    const { id, secret } = await aSecuredWallet();
    const older = piecesOf(id);
    const fresh = await splitSecret(secret, PLACEMENTS.slice(0, 2), 2);
    const which = fresh.pieces.map(({ bytes }) => readPieceHeader(bytes).which);
    const cutsAgain = (): Promise<void> => placePieces(secret, fresh, VERIFICATION);
    await cutsAgain();
    expect(piecesOf(id)?.setId).toBe(fresh.setId);
    for (const piece of piecesOf(id)?.pieces ?? []) await markPiece(id, piece, true);
    /* RED WHEN: pieces marked lost one by one leave the wallet with no way back, though an older set still brings it back. */
    expect(piecesOf(id)).toMatchObject({ setId: older?.setId, superseded: [{ setId: fresh.setId }] });
    expect(enoughLeft(piecesOf(id))).toBe(true);
    const kept = await rowOf(id);
    /* RED WHEN: the same plan, met again in a file or from a device, puts the set with too few left back in force. */
    for (const [here, coming] of [
      [older, kept],
      [kept, older],
      [kept, kept]
    ] as const)
      expect(WalletKinds.pieces.meet(here, coming)).toMatchObject({ setId: older?.setId });
    await rowPut(id, WalletKinds.pieces, older);
    await cutsAgain();
    await rowPut(id, WalletKinds.piecesUsed, { at: 1, setId: fresh.setId, which });
    await usedPiecesAreGone(id);
    expect(piecesOf(id)).toMatchObject({ setId: older?.setId, superseded: [{ setId: fresh.setId }] });
  });

  it('of a set that was put away is found again, and the set takes its place back where the newer one has too few', async () => {
    const { id, secret } = await aSecuredWallet();
    const older = piecesOf(id);
    for (const piece of older?.pieces.slice(0, 2) ?? []) await markPiece(id, piece, true);
    await placePieces(secret, await splitSecret(secret, PLACEMENTS.slice(0, 2), 2), VERIFICATION);
    for (const piece of piecesOf(id)?.pieces ?? []) await markPiece(id, piece, true);
    const [away] = piecesOf(id)?.superseded ?? [];
    const [lost] = away?.pieces ?? [];
    if (away === undefined || lost === undefined) throw new Error('no set was put away');
    expect(enoughLeft(piecesOf(id))).toBe(false);
    await markPiece(id, lost, false, away);
    /* RED WHEN: a wallet whose lost card turned up is still said to have no way back. */
    expect(piecesOf(id)).toMatchObject({
      setId: older?.setId,
      pieces: [{ mark: { lost: false } }, { mark: { lost: true } }, {}]
    });
    expect(enoughLeft(piecesOf(id))).toBe(true);
  });

  it('is marked also in a plan kept without the names of its pieces', async () => {
    const { id, row } = await aSecuredWallet();
    const kept = piecesOf(id);
    const { setId: _, ...old } = { setId: '', ...row, pieces: kept?.pieces.map(({ which: _w, ...rest }) => rest) };
    const [first] = (await afterDamage(id, old))?.pieces ?? [];
    if (first === undefined) throw new Error('the older plan was not read');
    await markPiece(id, first, true);
    expect(piecesOf(id)?.pieces.map((p) => p.mark?.lost)).toEqual([true, undefined, undefined]);
  });
});

describe('a plan that cannot be trusted never says that a wallet is secured', () => {
  it.each([0, -1, 1.5, '2', null, undefined, Number.NaN, 4])('refuses threshold %j', async (threshold) => {
    const { id, row } = await aSecuredWallet();
    expect(await afterDamage(id, { ...row, threshold })).toBeNull();
  });

  it.each(['yesterday', null, undefined, Number.NaN])('refuses the date %j', async (rebuiltAt) => {
    const { id, row } = await aSecuredWallet();
    expect(await afterDamage(id, { ...row, rebuiltAt })).toBeNull();
  });

  const piece = (label: string, holder: string, lastVerified: unknown = null): object => ({
    label,
    holder,
    lastVerified
  });
  it.each([
    [7],
    [null],
    [[]],
    [{ length: 3 }],
    [[null]],
    [['garbage']],
    [[{ label: 'x' }]],
    [[piece('  ', 'paper'), piece('b', 'b')]],
    [[piece('a', 'a', 'soon'), piece('b', 'b')]],
    [[{ label: 'a', holder: 'a', lastVerified: null, mark: 'lost' }, piece('b', 'b')]],
    [[piece('Drive A', 'google:me'), piece('Drive B', 'google:me')]],
    [[piece('Drive A', 'google:me'), piece('Drive B', 'google:me'), piece('Paper', 'paper')]]
  ])('refuses the pieces %j', async (pieces) => {
    const { id, row } = await aSecuredWallet();
    expect(await afterDamage(id, { ...row, threshold: 2, pieces })).toBeNull();
  });

  it('refuses one piece that would do alone, and older sets that are damaged', async () => {
    const { id, row } = await aSecuredWallet();
    expect(await afterDamage(id, { ...row, threshold: 1, pieces: [piece('Only place', 'google:me')] })).toBeNull();
    for (const superseded of [7, [{}], [{ threshold: 9, pieces: [], rebuiltAt: 1, supersededAt: 1 }]])
      expect(await afterDamage(id, { ...row, superseded })).toBeNull();
  });

  it.each([['not a plan'], [42], [null], [[]]])('refuses %j in its place, and can be placed again', async (value) => {
    const { id, secret, set } = await aSecuredWallet();
    expect(await afterDamage(id, value)).toBeNull();
    await placePieces(secret, set, VERIFICATION);
    expect(piecesOf(id)?.threshold).toBe(2);
  });
});
