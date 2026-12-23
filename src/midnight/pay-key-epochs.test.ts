/** A company's pay keys reached from one epoch's key through the chain's links. */
import { fieldShaped } from 'midnight-identity/profile/field-key';
import { type PayKeyEpoch, pureCircuits as P } from 'vaults-contracts/account';
import { fromHex, type Hex, randomBytes, toHex } from 'vaults-core/core/crypto.js';
import { payKeyLinkedFrom, payKeyLinkOf } from 'vaults-core/midnight/pay-key-commitment.js';
import { earlierPayKeyOf, PayKeyNotOnTheChain, payKeysWalkedBack } from 'vaults-core/midnight/pay-key-epochs.js';
import { anAccountLedger } from 'vaults-web-shared/testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { describe, expect, it } from 'vitest';

const aKey = (): Hex => toHex(fieldShaped(randomBytes(32)));

const chainOf = (keys: readonly Hex[], earlier: (at: number) => Uint8Array | null = () => null) => {
  const entries = keys.map((k, e): PayKeyEpoch => ({
    commitment: P.payKeyCommitmentOf(fromHex(k)),
    earlier: earlier(e) ?? (e === 0 ? new Uint8Array(32) : P.sealedEarlierOf(fromHex(keys[e - 1]!), fromHex(k)))
  }));
  return anAccountLedger({
    payKeyEpochs: {
      member: (e: bigint) => e >= 0n && e < BigInt(entries.length),
      lookup: (e: bigint) => entries[Number(e)]!
    }
  });
};

describe("a company's pay keys on the chain", () => {
  it('reaches every earlier key from the newest, each checked against its epoch', () => {
    const keys = [aKey(), aKey(), aKey()];
    const walked = payKeysWalkedBack(chainOf(keys), P, { epoch: 2, key: keys[2]! });
    /* RED WHEN: a link is not opened with the later key (broken: the walk copied the later key down). */
    expect([...walked.entries()].sort(([a], [b]) => a - b)).toStrictEqual(keys.map((k, e) => [e, k]));
  });

  it('refuses a key that does not open the commitment its epoch holds', () => {
    const keys = [aKey(), aKey()];
    /* RED WHEN: the held key is taken without its check (broken: the first check skipped). */
    expect(() => payKeysWalkedBack(chainOf(keys), P, { epoch: 1, key: aKey() })).toThrow(
      new PayKeyNotOnTheChain(1, 'does not open the commitment the chain holds for it')
    );
  });

  it('refuses a link that opens to another key, naming the epoch it should have reached', () => {
    const keys = [aKey(), aKey(), aKey()];
    const chain = chainOf(keys, (e) => (e === 2 ? P.sealedEarlierOf(fromHex(aKey()), fromHex(keys[2]!)) : null));
    /* RED WHEN: an opened link is used unchecked (broken: earlierPayKeyOf without its check). */
    expect(() => payKeysWalkedBack(chain, P, { epoch: 2, key: keys[2]! })).toThrow(
      new PayKeyNotOnTheChain(1, 'does not open the commitment the chain holds for it')
    );
  });

  it('says what is wrong with the key in plain words and keeps the epoch to itself', () => {
    const keys = [aKey(), aKey()];
    let caught: unknown;
    try {
      payKeysWalkedBack(chainOf(keys), P, { epoch: 1, key: aKey() });
    } catch (e) {
      caught = e;
    }
    // RED WHEN: the refusal names the epoch in its words again, or no longer carries it.
    expect(caught).toMatchObject({ epoch: 1, message: expect.not.stringMatching(/epoch/u) });
  });

  it('never opens a link below epoch 0', () => {
    const keys = [aKey()];
    /* RED WHEN: epoch 0's empty link is opened (broken: the epoch 0 refusal removed). */
    expect(() => earlierPayKeyOf(chainOf(keys), P, 0, keys[0]!)).toThrow(
      new PayKeyNotOnTheChain(0, 'is the first, and no key comes before it')
    );
    expect([...payKeysWalkedBack(chainOf(keys), P, { epoch: 0, key: keys[0]! }).keys()]).toStrictEqual([0]);
  });

  it('refuses an epoch the chain does not hold', () => {
    /* RED WHEN: an epoch past the newest is walked (broken: the member check removed). */
    expect(() => payKeysWalkedBack(chainOf([aKey()]), P, { epoch: 1, key: aKey() })).toThrow(
      new PayKeyNotOnTheChain(1, 'is not on the chain')
    );
  });

  it('links a change of the key to the pay key it replaces exactly as the chain keeps that link', () => {
    const [earlier, key] = [aKey(), aKey()];
    const link = payKeyLinkOf(earlier, key);
    /* RED WHEN: the link is made another way than the account's own circuit (broken: its two keys swapped). */
    expect(link).toBe(toHex(P.sealedEarlierOf(fromHex(earlier), fromHex(key))));
    expect(payKeyLinkedFrom(link, key)).toBe(earlier);
    /* RED WHEN: the link opens under a key that is not the later one. */
    expect(payKeyLinkedFrom(link, aKey())).not.toBe(earlier);
  });
});
