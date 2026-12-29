import { createHash } from 'node:crypto';

import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords } from 'midnight-identity/keys/derivation';
import type { Hex } from 'vaults-core/core/crypto.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it } from 'vitest';

import { FOUNDING_SEAT, foundingSeatOf } from './founding-seat.js';
import { type SeatAt, seatAt } from './seat-at.js';

/* Recorded on these inputs from identity keys worked out outside this code: a changed output is a seat its company does not have. */
const CO_A = companyLabelFrom('co_dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8');
const CO_B = companyLabelFrom('co_54ef954a25aefff8e1675af10a852ef29d5de5c63a51b64b978bf7bd0eaeca4e');
const identity = identityFromWords(TEST_MNEMONIC);
const C = MidnightCommitments;
const ALL = String(C.allVaults()).toLowerCase() as Hex;
const NONE = String(C.noVault()).toLowerCase() as Hex;

/** A taken seat as the seating keeps it. */
const asTaken = (s: SeatAt) => ({
  n: s.n,
  signingSecret: s.signingSecret,
  wrappingSecret: s.wrappingSecret,
  blinding: s.blinding,
  scope: s.scope,
  leaf: s.leaf,
  leafAtAll: s.leafAtAll,
  opening: { publicKey: s.publicKey, scope: s.scope, blinding: s.blinding, walletKey: s.walletKey, salt: s.salt }
});
const sorted = (v: unknown): unknown =>
  v === null || typeof v !== 'object'
    ? v
    : Object.fromEntries(
        Object.entries(v)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([k, inner]) => [k, sorted(inner)])
      );
const digest = (v: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(sorted(v)))
    .digest('hex');

describe('ONE SEAT DERIVATION', () => {
  it('makes the recorded seat on every recorded input', async () => {
    /* RED WHEN: any part of a seat (a secret, the salt, the blinding, a leaf, a public key or the wallet key) is made differently. */
    const derive: Record<string, ReturnType<typeof asTaken>> = {};
    for (const [name, label] of [
      ['A', CO_A],
      ['B', CO_B]
    ] as const) {
      for (const [where, scope] of [
        ['all', ALL],
        ['none', NONE]
      ] as const) {
        for (const n of [0, 1, 7]) derive[`${name}/${where}/${n}`] = asTaken(seatAt(identity, label, n, scope, C));
      }
    }
    const founding = { A: await foundingSeatOf(identity, CO_A), B: await foundingSeatOf(identity, CO_B) };
    expect(founding.A.leaf).toBe('54693c4108c3de876ea73e644eb07f09054d540b34f48225ceb5def7a7922d81');
    expect(founding.A.publicKey).toBe('c8c9a040f80716314b3b1680303cb2fe50cce1da8a37fc6fb3949635e9f6b468');
    expect(derive['A/none/1']?.leafAtAll).toBe('5ff4bc5776be3dddb0a20c69166852eae65f79a04571cdfb3a01cfec2be675da');
    expect(digest({ founding, derive })).toBe('ae36d4bc82094874b5e5ec98a2d9d1b63dc68e981586afa045cbc019f934d752');
  });

  it('is the founding seat at seat 0 over every vault', async () => {
    /* RED WHEN: the founding seat is made by its own derivation again, or at another seat or scope. */
    const s = seatAt(identity, CO_A, FOUNDING_SEAT, ALL, C);
    const { n: _n, leafAtAll, ...rest } = s;
    expect(leafAtAll).toBe(s.leaf);
    expect(await foundingSeatOf(identity, CO_A)).toEqual(rest);
  });

  it("draws a seat's leaf at its own scope, and at every vault beside it", () => {
    /* RED WHEN: the leaf ignores its scope, or the every-vault leaf is the scope's. */
    const none = seatAt(identity, CO_A, 1, NONE, C);
    const all = seatAt(identity, CO_A, 1, ALL, C);
    expect(none.leaf).not.toBe(all.leaf);
    expect(none.leafAtAll).toBe(all.leaf);
    expect(seatAt(identity, CO_A, 2, ALL, C).signingSecret).not.toBe(all.signingSecret);
  });
});
