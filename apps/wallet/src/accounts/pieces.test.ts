// @vitest-environment jsdom
/** Where the pieces of a wallet are, read back after damage: the home screen says "secured" on this record alone. */
import { newSecret, type Secret } from 'midnight-identity/keys/derivation';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import type { PieceSet, Placement } from 'midnight-identity/recovery/pieces';
import { splitSecret } from 'midnight-identity/recovery/pieces';
import { WalletKinds } from 'midnight-identity/store';
import { beforeEach, describe, expect, it } from 'vitest';

import { aFreshBrowser, aWalletHere, rowKept, rowPut } from '../testing/wallets-here.js';
import { piecesOf, placePieces } from './pieces.js';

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
    expect(kept).not.toContain(set.setId);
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
    expect(piecesOf(id)?.partial).toBe(true);
  });

  it('is of one wallet alone', async () => {
    const other = await aWalletHere();
    const { id } = await aSecuredWallet();
    // RED WHEN: one wallet's plan says that another is secured.
    expect([piecesOf(other), piecesOf(id)?.threshold]).toEqual([null, 2]);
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
