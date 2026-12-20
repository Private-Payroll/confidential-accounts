/** A seat's sealed copy of a vault's secret, and the vault's earlier secrets, read off the vault's own ledger. */
import { describe, expect, it } from 'vitest';

import { pureCircuits as V } from '../../contracts/managed-vault/contract/index.js';
import { fromHex, type Hex, toHex } from '../core/crypto.js';
import { sealingKeyPairOf, sealSecretCopy } from './on-chain-seal.js';
import { openSecretCopy } from './on-chain-seal-opened.js';
import {
  type CopiesLedger,
  copyOnTheChain,
  readersCopyOnTheChain,
  secretsWalkedBack
} from './secret-copies-on-the-chain.js';

const VAULT = 'ab'.repeat(32) as Hex;
const SECRET = `${'5e'.repeat(31)}00` as Hex;
const EARLIER = `${'4d'.repeat(31)}00` as Hex;
/* Two seats, each by its leaf and the sealing key it would publish. */
const SEATS = [1, 2].map((n) => ({
  seat: toHex(new Uint8Array(32).fill(0xa0 + n)),
  keys: sealingKeyPairOf(new Uint8Array(32).fill(n))
}));
const B = SEATS[1]!;

/* A ledger map over hex keys, in the compiled ledger's own shape. */
const aMap = <T>(m: Map<string, T>) => ({
  isEmpty: () => m.size === 0,
  size: () => BigInt(m.size),
  member: (k: Uint8Array) => m.has(toHex(k)),
  lookup: (k: Uint8Array) => m.get(toHex(k))!,
  [Symbol.iterator]: () => [...m].map(([k, v]): [Uint8Array, T] => [fromHex(k as Hex), v])[Symbol.iterator]()
});

/* The copies as writeSecretCopy writes them: one entry per seat at its place, and the count under the commitment. */
function written(secret: Hex, copies: Map<string, Uint8Array[]>, counts: Map<string, bigint>): Uint8Array {
  const commitment = V.secretCommitmentOf(fromHex(VAULT), fromHex(secret));
  SEATS.forEach((s, place) =>
    copies.set(
      toHex(V.copyKeyOf(commitment, fromHex(s.seat), BigInt(place))),
      sealSecretCopy({ vault: VAULT, secret, reader: s.seat as Hex, sealingKey: s.keys.publicKey })
    )
  );
  counts.set(toHex(commitment), BigInt(SEATS.length));
  return commitment;
}

const opened = (parts: Uint8Array[] | null) =>
  openSecretCopy({ vault: VAULT, parts: parts!, reader: B.seat as Hex, sealingSecret: B.keys.secretKey });

describe("a seat's sealed copy on the vault's ledger", () => {
  it("is found with the seat's leaf and the commitment alone, and opens from there with that seat's key", () => {
    const copies = new Map<string, Uint8Array[]>();
    const counts = new Map<string, bigint>();
    const commitment = toHex(written(SECRET, copies, counts)) as Hex;
    const ledger = { copies: aMap(copies), copiesCount: aMap(counts) };
    /* RED WHEN: the seat cannot get the secret back from the chain with its own leaf and key alone. */
    expect(opened(copyOnTheChain(ledger, V, { commitment, reader: B.seat as Hex }))).toBe(SECRET);
    expect(copyOnTheChain(ledger, V, { commitment, reader: 'c9'.repeat(32) as Hex })).toBeNull();
  });

  it('is read under the commitment the vault holds now, or the one whose copies were last all written, within its count', () => {
    const copies = new Map<string, Uint8Array[]>();
    const counts = new Map<string, bigint>();
    const earlier = written(EARLIER, copies, counts);
    const now = written(SECRET, copies, counts);
    const ledger = {
      nonceCommitment: now,
      copiesWritten: earlier,
      copies: aMap(copies),
      copiesCount: aMap(counts),
      earlierSecrets: aMap(new Map<string, Uint8Array>())
    } satisfies CopiesLedger;
    const read = (of: 'commitment' | 'copies-written') =>
      readersCopyOnTheChain(ledger, V, { reader: B.seat as Hex, of });
    /* RED WHEN: a seat's copy is read under any commitment but the one asked about, so a payment takes the wrong secret. */
    expect(opened(read('commitment').parts)).toBe(SECRET);
    expect(opened(read('copies-written').parts)).toBe(EARLIER);
    expect([read('commitment').commitment, read('copies-written').commitment]).toEqual([toHex(now), toHex(earlier)]);
    /* RED WHEN: a place past the vault's own count is looked at: a copy the vault does not count is not the secret's. */
    counts.set(toHex(now), 1n);
    expect(read('commitment')).toEqual({ commitment: toHex(now), parts: null });
  });
});

describe('every secret that opened, walked back from the one the vault holds now', () => {
  const FIRST = `${'11'.repeat(31)}00` as Hex;
  const SECOND = `${'22'.repeat(31)}00` as Hex;
  const THIRD = `${'33'.repeat(31)}00` as Hex;
  const commitmentOf = (s: string) => toHex(V.secretCommitmentOf(fromHex(VAULT), fromHex(s))) as Hex;
  /* The links as setNonceSecret writes them: under the later secret's commitment, the earlier one masked by the later. */
  const chainOf = (links: [earlier: string, later: string][]) => {
    const m = new Map<string, Uint8Array>();
    for (const [earlier, later] of links)
      m.set(commitmentOf(later), V.sealedEarlierOf(fromHex(earlier), fromHex(later)));
    return { earlierSecrets: aMap(m) };
  };

  it('after two changes, the newest secret alone opens the one before it and the first, newest first', () => {
    const chain = chainOf([
      [FIRST, SECOND],
      [SECOND, THIRD]
    ]);
    /* RED WHEN: the walk stops after one link, or lifts a link with another secret than the one it belongs to. */
    expect(secretsWalkedBack(chain, V, { vault: VAULT, commitment: commitmentOf(THIRD), secrets: [THIRD] })).toEqual({
      secrets: [THIRD, SECOND, FIRST],
      repeated: false
    });
  });

  it("a first secret walks to itself only, and secrets none of which is the vault's are answered as given", () => {
    const chain = chainOf([[FIRST, SECOND]]);
    expect(secretsWalkedBack(chain, V, { vault: VAULT, commitment: commitmentOf(FIRST), secrets: [FIRST] })).toEqual({
      secrets: [FIRST],
      repeated: false
    });
    /* RED WHEN: a walk starts from a secret the vault does not hold now, which would read a link it never wrote for it. */
    expect(secretsWalkedBack(chain, V, { vault: VAULT, commitment: commitmentOf(THIRD), secrets: [SECOND] })).toEqual({
      secrets: [SECOND],
      repeated: false
    });
  });

  it("keeps every secret given and adds only the earlier ones not among them, from whichever given one is the vault's", () => {
    const chain = chainOf([
      [FIRST, SECOND],
      [SECOND, THIRD]
    ]);
    /* RED WHEN: the walk starts from the first secret given rather than the vault's, or names a secret twice. */
    expect(
      secretsWalkedBack(chain, V, { vault: VAULT, commitment: commitmentOf(THIRD), secrets: [SECOND, THIRD] }).secrets
    ).toEqual([SECOND, THIRD, FIRST]);
  });

  it('a ledger whose links come back to a commitment already met stops there and says so, with what it walked', () => {
    const chain = chainOf([
      [SECOND, THIRD],
      [THIRD, SECOND]
    ]);
    /* RED WHEN: the walk follows a link back to a secret already met and never ends. */
    expect(secretsWalkedBack(chain, V, { vault: VAULT, commitment: commitmentOf(THIRD), secrets: [THIRD] })).toEqual({
      secrets: [THIRD, SECOND],
      repeated: true
    });
  });
});
