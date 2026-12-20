/** A seat's copy of a change's pay key, opened for the page only by the seat's wallet, and asked of it only when allowed. */
import type { PayKeyCopyHandedIn } from 'midnight-identity/profile/request';
import { describe, expect, it } from 'vitest';

import { type Hex, toHex } from '../../../src/core/crypto.js';
import { newNonceSecret } from '../../../src/midnight/company-nonce-secret.js';
import { sealPayKeyTo } from '../../../src/midnight/on-chain-seal.js';
import type { OwnPayKeyOpener } from '../../../src/midnight/pay-key-wraps.js';
import { aSeat } from '../../../src/testing/a-seat-that-opens-its-own-copy.js';
import { CompanyKeyNotOpened } from './company-key-here.js';
import { payKeyReleasedHere, releasedPayKeyOpener } from './own-copy-opened.js';
import { SavedKeysDidNotOpen } from './saved-keys-refused.js';

const ACCOUNT = 'ac'.repeat(32) as Hex;
const SEAT = aSeat(7);
const KEY = newNonceSecret();
const sealedFor = (key: Hex): Hex =>
  toHex(sealPayKeyTo({ account: ACCOUNT, seat: SEAT.seat as Hex, key, sealingKey: SEAT.sealingKey }));
const COPY = { seat: SEAT.seat, sealed: sealedFor(KEY) };
/* What the seat's wallet answers for the copies asked: each one it opens, by the copy. */
const walletOpens = (asked: readonly PayKeyCopyHandedIn[]): Record<string, string> =>
  Object.fromEntries(
    asked.flatMap((c) => {
      const key = SEAT.payKeyAt(ACCOUNT)(c.sealed as Hex);
      return key === null ? [] : [[c.sealed, key]];
    })
  );

describe("a seat's copy of a pay key on the page", () => {
  it('is opened with what the wallet already released on this visit, without asking it again', async () => {
    let asked = 0;
    const key = await payKeyReleasedHere(COPY, {
      held: () => releasedPayKeyOpener([COPY], walletOpens([COPY])),
      ask: async () => {
        asked += 1;
      }
    });
    /* RED WHEN: a copy the wallet already opened asks the wallet again, opening its window on every read. */
    expect([key, asked]).toStrictEqual([KEY, 0]);
  });

  it('is refused by name when nothing was released and the wallet may not be asked', async () => {
    /* RED WHEN: a quiet read of a copy not released is read as a copy that does not open. */
    await expect(payKeyReleasedHere(COPY, { held: () => undefined, ask: null })).rejects.toThrow(CompanyKeyNotOpened);
  });

  it("asks the wallet once with this seat's copy as a pay-key copy, and opens it with what the wallet then released", async () => {
    let held: OwnPayKeyOpener | undefined;
    const handed: PayKeyCopyHandedIn[] = [];
    const key = await payKeyReleasedHere(COPY, {
      held: () => held,
      ask: async (copies) => {
        handed.push(...copies);
        held = releasedPayKeyOpener(copies, walletOpens(copies));
      }
    });
    /* RED WHEN: the copy is handed in as anything but this seat's sealed pay key, so the wallet opens nothing. */
    expect(handed).toStrictEqual([{ seat: SEAT.seat, sealed: COPY.sealed }]);
    expect(key).toBe(KEY);
  });
});

describe('the pay keys the wallet released to the page', () => {
  it('opens only a copy the page asked for', () => {
    const other = sealedFor(newNonceSecret());
    const open = releasedPayKeyOpener([COPY], walletOpens([COPY]));
    /* RED WHEN: the opener answers for a copy the page never asked the wallet about. */
    expect([open(COPY.sealed), open(other)]).toStrictEqual([KEY, null]);
  });

  it('takes nothing from a wallet that gives a pay key the page did not ask for', () => {
    const other = { seat: SEAT.seat, sealed: sealedFor(newNonceSecret()) };
    /* RED WHEN: a key for a copy not asked is kept beside the ones asked. */
    expect(() => releasedPayKeyOpener([COPY], walletOpens([COPY, other]))).toThrow(SavedKeysDidNotOpen);
  });
});
