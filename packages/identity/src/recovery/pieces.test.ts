import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { describe, expect, it } from 'vitest';

import { identityFromSecret, newSecret, secretFromWords, wordsFromSecret } from '../keys/derivation.js';
import type { Placement } from './pieces.js';
import {
  checkPlan,
  combinePieces,
  fingerprintOf,
  hasNoMargin,
  MAX_PIECES,
  proveRecoverable,
  RecoveryError,
  splitSecret,
  suggestDefault,
  warningsFor
} from './pieces.js';

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** That it threw, and threw the right thing: a bare try and catch also passes when nothing is thrown. */
const isRefusal = (thrown: unknown, code: string): void => {
  expect(thrown, 'expected this to be refused, and it was not').toBeInstanceOf(RecoveryError);
  expect(thrown).toMatchObject({ code });
};

const refusesAsync = async (what: () => Promise<unknown>, code: string): Promise<void> => {
  let thrown: unknown;
  try {
    await what();
  } catch (e) {
    thrown = e;
  }
  isRefusal(thrown, code);
};

/** A byte inside the SHARE, past the header, so the header stays honest. */
const damageShare = (piece: Uint8Array, at = 4): Uint8Array =>
  Uint8Array.from(piece, (b, i) => (i === 10 + at ? b ^ 0xff : b));

const refuses = (what: () => unknown, code: string): void => {
  let thrown: unknown;
  try {
    what();
  } catch (e) {
    thrown = e;
  }
  isRefusal(thrown, code);
};

const place = (label: string, holder: string, isThisDevice = false): Placement => ({
  label,
  holder,
  ...(isThisDevice ? { isThisDevice } : {})
});

const THREE: readonly Placement[] = [
  place('Your Google account', 'google:person@example.com'),
  place('Printed', 'paper'),
  place('My other laptop', 'device:laptop-2')
];

describe('cutting a secret into pieces and putting it back', () => {
  it('rebuilds the SAME secret, and therefore the same wallet', async () => {
    const secret = secretFromWords(TEST_MNEMONIC);
    const set = await splitSecret(secret, THREE, 2);
    const rebuilt = await combinePieces([set.pieces[0]!.bytes, set.pieces[2]!.bytes]);
    expect(hex(rebuilt) === hex(secret)).toBe(true);

    /* The thing that actually matters: the money comes back too. */
    expect(hex(identityFromSecret(rebuilt).money.zswap) === hex(identityFromSecret(secret).money.zswap)).toBe(true);
  });

  it('gives back the WORDS, which is the whole reason the small number is split', async () => {
    const secret = secretFromWords(TEST_MNEMONIC);
    const set = await splitSecret(secret, THREE, 2);
    const rebuilt = await combinePieces([set.pieces[1]!.bytes, set.pieces[2]!.bytes]);
    expect(wordsFromSecret(rebuilt).join(' ') === TEST_MNEMONIC).toBe(true);
  });

  it('works from EVERY minimum-sized combination, not just the one somebody tried', async () => {
    const secret = newSecret();
    const set = await splitSecret(secret, THREE, 2);
    const [a, b, c] = [set.pieces[0]!.bytes, set.pieces[1]!.bytes, set.pieces[2]!.bytes];
    for (const subset of [
      [a, b],
      [a, c],
      [b, c],
      [a, b, c]
    ]) {
      expect(hex(await combinePieces(subset)) === hex(secret)).toBe(true);
    }
  });

  it('REFUSES BELOW THE THRESHOLD rather than returning a wrong answer', async () => {
    /* The number needed travels on each piece: too few would otherwise combine into another, well-formed wallet. */
    const secret = newSecret();
    const set = await splitSecret(secret, THREE, 3);
    await refusesAsync(() => combinePieces([set.pieces[0]!.bytes]), 'not-enough-pieces');
    await refusesAsync(() => combinePieces([set.pieces[0]!.bytes, set.pieces[1]!.bytes]), 'not-enough-pieces');
    /* All three, and it is right. */
    expect(hex(await combinePieces(set.pieces.map((p) => p.bytes))) === hex(secret)).toBe(true);
  });

  it('REFUSES PIECES FROM TWO DIFFERENT SETS', async () => {
    /* Pieces of an older set often lie in the same folder; mixed, the maths gives an answer and no error. */
    const one = await splitSecret(newSecret(), THREE, 2);
    const two = await splitSecret(newSecret(), THREE, 2);
    await refusesAsync(() => combinePieces([one.pieces[0]!.bytes, two.pieces[1]!.bytes]), 'pieces-from-different-sets');
  });

  it('refuses a piece that is not one, or is from a future format', async () => {
    const set = await splitSecret(newSecret(), THREE, 2);
    await refusesAsync(() => combinePieces([new Uint8Array(4), set.pieces[1]!.bytes]), 'not-a-piece');
    const future = Uint8Array.from(set.pieces[0]!.bytes);
    future[0] = 9;
    await refusesAsync(() => combinePieces([future, set.pieces[1]!.bytes]), 'not-a-piece');
  });

  it('REFUSES A REBUILT ANSWER THAT IS NOT THE ACCOUNT, the silent one', async () => {
    /* The header is whole and the share is damaged, so only the fingerprint can catch it. */
    const set = await splitSecret(newSecret(), THREE, 2);
    await refusesAsync(() => combinePieces([damageShare(set.pieces[0]!.bytes), set.pieces[1]!.bytes]), 'wrong-secret');
  });

  it('RECOVERS FROM ANY WORKING SUBSET, not just the first pieces offered', async () => {
    /* Which pieces come first must not decide whether the wallet opens. */
    const secret = newSecret();
    const four = [...THREE, place('A hardware key', 'yubikey:1')];
    const set = await splitSecret(secret, four, 2);
    const bytes = set.pieces.map((p) => p.bytes);
    const damaged = [damageShare(bytes[0]!), bytes[1]!, bytes[2]!, bytes[3]!];

    expect(hex(await combinePieces(damaged)) === hex(secret)).toBe(true);
    /* And in every order, because nothing here depends on one. */
    expect(hex(await combinePieces([...damaged].reverse())) === hex(secret)).toBe(true);
    expect(hex(await combinePieces([damaged[3]!, damaged[1]!])) === hex(secret)).toBe(true);

    /* The search tries every pair, yet two pieces with one altered can never make the secret. */
    await refusesAsync(() => combinePieces([damaged[0]!, damaged[1]!]), 'wrong-secret');
  });

  it('REFUSES TWO SETS CUT FROM THE SAME ACCOUNT — which is the ordinary case', async () => {
    /* Both sets carry the same fingerprint, for it names the secret; the id made for each set tells them apart. */
    const secret = newSecret();
    const first = await splitSecret(secret, THREE, 2);
    const second = await splitSecret(secret, THREE, 2);
    expect(first.fingerprint).toBe(second.fingerprint);
    expect(first.setId).not.toBe(second.setId);
    await refusesAsync(
      () => combinePieces([first.pieces[0]!.bytes, second.pieces[1]!.bytes]),
      'pieces-from-different-sets'
    );
  });

  it('REFUSES MORE PIECES THAN IT EVER CUTS, because the search is C(n,k)', async () => {
    /* A header can be forged and the search grows with every piece, so this number is what keeps it short. */
    const set = await splitSecret(newSecret(), THREE, 2);
    const many = Array.from({ length: MAX_PIECES + 1 }, () => set.pieces[0]!.bytes);
    await refusesAsync(() => combinePieces(many), 'too-many-pieces');

    /* And the cap itself is still allowed. */
    const wide = Array.from({ length: MAX_PIECES }, (_, i) => place(`p${i}`, `holder-${i}`));
    const big = await splitSecret(newSecret(), wide, 2);
    await expect(combinePieces(big.pieces.slice(0, MAX_PIECES).map((p) => p.bytes))).resolves.toBeTruthy();
  });

  it('refuses a piece claiming a threshold this library never writes', async () => {
    const set = await splitSecret(newSecret(), THREE, 2);
    for (const claimed of [0, 1, 17, 255]) {
      const forged = Uint8Array.from(set.pieces[0]!.bytes);
      forged[1] = claimed;
      await refusesAsync(() => combinePieces([forged, set.pieces[1]!.bytes]), 'not-a-piece');
    }
  });

  it('carries a fingerprint that identifies the secret without revealing it', async () => {
    const secret = newSecret();
    const set = await splitSecret(secret, THREE, 2);
    expect(set.fingerprint).toBe(hex(fingerprintOf(secret)));
    expect(set.fingerprint).toHaveLength(16);
    /* Eight bytes, one-way, and nothing of the secret is in it. */
    expect(hex(secret).includes(set.fingerprint)).toBe(false);
    expect((await splitSecret(newSecret(), THREE, 2)).fingerprint).not.toBe(set.fingerprint);
    /* And the same secret always fingerprints the same, so a re-cut set is
     * recognisably the same account. */
    expect((await splitSecret(secret, THREE, 3)).fingerprint).toBe(set.fingerprint);
  });

  it('keeps the placement with the piece, so a set knows where its pieces went', async () => {
    const set = await splitSecret(newSecret(), THREE, 2);
    expect(set.pieces.map((p) => p.placement.label)).toEqual(THREE.map((p) => p.label));
    expect(set.threshold).toBe(2);
    expect(Object.isFrozen(set)).toBe(true);
  });
});

describe('the rules, all of which refuse rather than warn', () => {
  it('refuses a threshold of one — that is not a threshold, it is copies', () => {
    refuses(() => checkPlan(THREE, 1), 'threshold-of-one');
    refuses(() => checkPlan(THREE, 0), 'threshold-of-one');
    refuses(() => checkPlan(THREE, -1), 'threshold-of-one');
  });

  it('refuses a threshold nobody could ever reach', () => {
    refuses(() => checkPlan(THREE, 4), 'threshold-above-count');
    refuses(() => checkPlan(THREE, 99), 'threshold-above-count');
  });

  it('refuses fewer than two pieces, and more than the cap', () => {
    refuses(() => checkPlan([THREE[0]!], 2), 'too-few-pieces');
    refuses(() => checkPlan([], 2), 'too-few-pieces');
    const many = Array.from({ length: MAX_PIECES + 1 }, (_, i) => place(`p${i}`, `holder-${i}`));
    refuses(() => checkPlan(many, 2), 'too-many-pieces');
    expect(() => checkPlan(many.slice(0, MAX_PIECES), 2)).not.toThrow();
  });

  it('REFUSES TWO PIECES BEHIND THE SAME HOLDER, however differently they are labelled', () => {
    /* Two entries may look like two places and be one: who opens that account opens both. */
    const collide = [
      place('My Google Drive', 'google:person@example.com'),
      place('Backup folder', 'GOOGLE:Person@Example.com'),
      place('Printed', 'paper')
    ];
    refuses(() => checkPlan(collide, 2), 'holders-collide');
    expect(() => checkPlan(collide, 2)).toThrow(/Backup folder/u);
  });

  it('refuses a placement that does not say who controls it', () => {
    const vague = [place('Somewhere', '  '), place('Printed', 'paper'), THREE[2]!];
    refuses(() => checkPlan(vague, 2), 'holders-collide');
  });

  it('refuses a secret of the wrong length, including the 64-byte seed', async () => {
    await expect(splitSecret(new Uint8Array(64), THREE, 2).then(() => 'split')).rejects.toMatchObject({
      code: 'secret-wrong-length'
    });
    await expect(splitSecret(new Uint8Array(16), THREE, 2).then(() => 'split')).rejects.toMatchObject({
      code: 'secret-wrong-length'
    });
  });

  it("names N-of-N rather than refusing it, because it is somebody's own choice", () => {
    expect(hasNoMargin(2, 2)).toBe(true);
    expect(hasNoMargin(3, 3)).toBe(true);
    expect(hasNoMargin(3, 2)).toBe(false);
    /* Allowed — the warning is the product's job, not a refusal. */
    expect(() => checkPlan(THREE, 3)).not.toThrow();
  });

  it('WARNS about N-of-N, rather than that being a sentence in a document', () => {
    /* This is the function a screen asks. */
    expect(warningsFor(THREE, 2)).toHaveLength(0);
    const warned = warningsFor(THREE, 3);
    expect(warned.map((w) => w.kind)).toEqual(['no-margin']);
    expect(warned[0]!.says).toMatch(/gone|spare/u);
  });

  it('WARNS when a piece a HOST holds is one nobody could do without', () => {
    /* A piece is necessary when all are needed; the wallet would then hang on the host that holds it. */
    const withHost = [place('A password I remember', 'host:payroll'), place('Printed', 'paper')];
    const kinds = warningsFor(withHost, 2, 'host:payroll').map((w) => w.kind);
    expect(kinds).toContain('host-holds-a-necessary-piece');

    /* Three pieces, two needed: ours is no longer in every combination. */
    const roomy = [...withHost, place('My other laptop', 'device:laptop-2')];
    expect(warningsFor(roomy, 2, 'host:payroll')).toHaveLength(0);

    /* And a set with no host piece at all is never warned about on this count. */
    expect(warningsFor(THREE, 3, 'host:payroll').map((w) => w.kind)).toEqual(['no-margin']);
  });
});

describe('the suggested default', () => {
  it('never counts the device it is being created on', () => {
    /* The device in hand is the likeliest thing to be lost, so counting it leaves no spare. */
    const available = [place('This laptop', 'device:laptop-1', true), ...THREE];
    const suggested = suggestDefault(available);
    expect(suggested.threshold).toBe(2);
    expect(suggested.placements).toHaveLength(3);
    expect(suggested.placements.some((p) => p.isThisDevice)).toBe(false);
    expect(hasNoMargin(suggested.placements.length, suggested.threshold)).toBe(false);
  });

  it('refuses to suggest anything when there are not three other places', () => {
    const thin = [place('This laptop', 'device:laptop-1', true), THREE[0]!, THREE[1]!];
    expect(() => suggestDefault(thin)).toThrow(RecoveryError);
  });

  it('produces a set that actually works', async () => {
    const available = [place('This laptop', 'device:laptop-1', true), ...THREE];
    const { placements, threshold } = suggestDefault(available);
    const secret = newSecret();
    const set = await splitSecret(secret, placements, threshold);
    await expect(proveRecoverable(secret, set)).resolves.toBeUndefined();
  });
});

describe('proving it works before saying it does', () => {
  it('accepts a set that rebuilds the account from every minimum subset', async () => {
    const secret = newSecret();
    const set = await splitSecret(secret, THREE, 2);
    await expect(proveRecoverable(secret, set)).resolves.toBeUndefined();
  });

  it('IS RUN BY `splitSecret` ITSELF, not by whoever remembers to ask', async () => {
    /* What `splitSecret` gives has been proved, and the same proof refuses a set with a damaged piece. */
    const secret = newSecret();
    const set = await splitSecret(secret, THREE, 2);
    /* Everything that comes out of the door has already been proved. */
    await expect(proveRecoverable(secret, set)).resolves.toBeUndefined();
    /* And the proof is genuinely reached: a corrupted set is refused by it. */
    await expect(
      proveRecoverable(secret, {
        ...set,
        pieces: set.pieces.map((p, i) => (i === 0 ? { ...p, bytes: damageShare(p.bytes) } : p))
      })
    ).rejects.toThrow(RecoveryError);
  });

  it('REFUSES a set where one piece has been corrupted', async () => {
    /* One bad piece of three still leaves a pair that works, so trying one pair would call the set safe. */
    const secret = newSecret();
    const set = await splitSecret(secret, THREE, 2);
    const damaged = {
      ...set,
      pieces: set.pieces.map((p, i) => (i === 1 ? { ...p, bytes: damageShare(p.bytes) } : p))
    };
    await expect(proveRecoverable(secret, damaged)).rejects.toThrow(RecoveryError);
  });

  it('REFUSES a set built from a different secret than the one being secured', async () => {
    const set = await splitSecret(newSecret(), THREE, 2);
    await expect(proveRecoverable(newSecret(), set)).rejects.toMatchObject({ code: 'wrong-secret' });
  });

  it('checks every combination, which is what a single-subset check would miss', async () => {
    /* Four of the ten combinations still work here, so a check that stopped at the first would pass. */
    const five: Placement[] = Array.from({ length: 5 }, (_, i) => place(`p${i}`, `holder-${i}`));
    const secret = newSecret();
    const set = await splitSecret(secret, five, 3);
    const damaged = {
      ...set,
      pieces: set.pieces.map((p, i) => (i === 4 ? { ...p, bytes: damageShare(p.bytes, 11) } : p))
    };
    const good = [set.pieces[0]!.bytes, set.pieces[1]!.bytes, set.pieces[2]!.bytes];
    expect(hex(await combinePieces(good)) === hex(secret)).toBe(true);
    await expect(proveRecoverable(secret, damaged)).rejects.toThrow(RecoveryError);
  });
});
