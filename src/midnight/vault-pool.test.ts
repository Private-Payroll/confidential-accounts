/**
 * The pool is the money and none of it is on chain, so this file proves who can read it, who cannot, and that a pool
 * nobody can read is never answered as an empty one; the cryptography is proved in `core.test.ts`.
 */
import { readFileSync } from 'node:fs';

import { canonical, newSymmetricKey, newWrappingKeypair, seal, wrapKey } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { VaultNotes } from 'vaults-core/midnight/vault-notes.js';
import {
  assertTheNextVersion,
  isALostPoolRace,
  MemorySealedPoolStore,
  openPool,
  paddedToABucket,
  type PoolSigner,
  SealedNotePool,
  sealPool,
  VaultPoolAdvancedSinceRead,
  VaultPoolUnreadable,
  VaultPoolVersionAlreadyFiled,
  whyThisIsNotASealedPool,
  wrapFor
} from 'vaults-core/midnight/vault-pool.js';
import { describe, expect, it } from 'vitest';

import { redactHex } from '../testing/redact.js';

const VAULT = 'ab'.repeat(32);

const signer = (id: string) => {
  const kp = newWrappingKeypair();
  return { who: { id, wrappingPublicKey: kp.publicKey } as PoolSigner, secret: kp.secret };
};

/**
 * Values are bigints on purpose: `canonical` writes one as `{"$n":"…"}`, which a plain `JSON.parse` hands back as an
 * object, and a pool that opens and is wrong is worse than one that refuses.
 */
const POOL: VaultNotes = {
  notes: [
    { nonce: '11'.repeat(32), token: '9b'.repeat(32), value: 1_000n, index: 4n },
    { nonce: '22'.repeat(32), token: '9b'.repeat(32), value: 400n, index: 9n }
  ]
};

describe('a vault pool wrapped per signer', () => {
  it('every signer opens the same pool with their own secret and no viewing key', () => {
    const a = signer('sgn_a'),
      b = signer('sgn_b');
    const rec = sealPool(VAULT, POOL, [a.who, b.who], 1);

    expect(openPool(rec, 'sgn_a', a.secret)).toEqual(POOL);
    expect(openPool(rec, 'sgn_b', b.secret)).toEqual(POOL);
    /* Bigints, not objects that look like them. */
    expect(openPool(rec, 'sgn_a', a.secret).notes[0]!.value).toBe(1_000n);
  });

  it('THE POOL NEVER TOUCHES THE ACCOUNT VIEWING KEY, and the source says so', () => {
    /*
     * A key derived from the company's, which every seat holds, would let every seat read the vault's money; a
     * source check, because such a pool opens and reads the same from every side but the server's.
     */
    const source = readFileSync(new URL('../../packages/core/src/midnight/vault-pool.ts', import.meta.url), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/viewingKey/);
    expect(code).not.toMatch(/purposeKey|sealRecord|openRecord/);
    /* The source's header also has to tell a reader who may read a pool. */
    /* RED WHEN: the header no longer says that a pool is read only by the signers it is sealed to. */
    expect(source).toMatch(/read only by the signers it is sealed to/i);
  });

  it('a fresh key on every write, so no key outlives one version of the pool', () => {
    const a = signer('sgn_a');
    const one = sealPool(VAULT, POOL, [a.who], 1);
    const two = sealPool(VAULT, POOL, [a.who], 2);
    /* Same plaintext, different ciphertext and different wrapped keys. */
    expect(two.sealed.body).not.toBe(one.sealed.body);
    expect(two.wrapped[0]!.wrapped).not.toEqual(one.wrapped[0]!.wrapped);
    expect(openPool(two, 'sgn_a', a.secret)).toEqual(POOL);
  });

  it('REFUSES to seal to nobody, rather than producing ciphertext with no key in the world', () => {
    expect(() => sealPool(VAULT, POOL, [], 1)).toThrow(/no signers/i);
  });

  it('a signer with no wrapped copy is told so, and is never handed an empty pool', () => {
    const a = signer('sgn_a'),
      late = signer('sgn_late');
    const rec = sealPool(VAULT, POOL, [a.who], 1);

    let caught: unknown;
    try {
      openPool(rec, 'sgn_late', late.secret);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(VaultPoolUnreadable);
    expect(messageOf(caught)).toMatch(/sgn_late/);
    expect(messageOf(caught)).toMatch(/not the same as the vault holding nothing/i);
  });

  it('a wrong secret is a refusal, not a pool', () => {
    const a = signer('sgn_a'),
      impostor = signer('sgn_a');
    const rec = sealPool(VAULT, POOL, [a.who], 1);
    expect(() => openPool(rec, 'sgn_a', impostor.secret)).toThrow(VaultPoolUnreadable);
  });

  it('adds a reader WITHOUT re-sealing the money', () => {
    /*
     * Adding a signer changes who can read, not what the vault holds, so the money is not re-sealed for a reason that
     * is not about it.
     */
    const a = signer('sgn_a'),
      c = signer('sgn_c');
    const rec = sealPool(VAULT, POOL, [a.who], 1);
    const wider = wrapFor(rec, { signerId: 'sgn_a', wrappingSecret: a.secret }, [c.who]);

    expect(wider.sealed).toEqual(rec.sealed);
    expect(wider.version).toBe(rec.version);
    expect(openPool(wider, 'sgn_c', c.secret)).toEqual(POOL);
    expect(openPool(wider, 'sgn_a', a.secret)).toEqual(POOL);
  });

  it('will not add a reader on the word of somebody who cannot read it themselves', () => {
    /*
     * The key exists only inside the wrapped copies, so a caller holding none has nothing to give away; a server that
     * could add a reader alone could add itself.
     */
    const a = signer('sgn_a'),
      outsider = signer('sgn_x'),
      c = signer('sgn_c');
    const rec = sealPool(VAULT, POOL, [a.who], 1);
    expect(() => wrapFor(rec, { signerId: 'sgn_x', wrappingSecret: outsider.secret }, [c.who])).toThrow(
      /holds no copy/i
    );
  });

  it('adding somebody twice does not give them two copies', () => {
    const a = signer('sgn_a'),
      c = signer('sgn_c');
    const rec = sealPool(VAULT, POOL, [a.who, c.who], 1);
    const again = wrapFor(rec, { signerId: 'sgn_a', wrappingSecret: a.secret }, [c.who]);
    expect(again.wrapped).toHaveLength(2);
  });

  it('a removed signer cannot open what is written AFTER they go — and keeps what they had', () => {
    /*
     * Removal stops a signer reading anything further and does not un-tell what they already read; a stale pool lets
     * them recognise the vault's notes, not spend them, which needs an approved run.
     */
    const a = signer('sgn_a'),
      leaver = signer('sgn_b');
    const before = sealPool(VAULT, POOL, [a.who, leaver.who], 1);
    expect(openPool(before, 'sgn_b', leaver.secret)).toEqual(POOL);

    const moved: VaultNotes = { notes: [POOL.notes[0]!] };
    const after = sealPool(VAULT, moved, [a.who], 2);

    expect(openPool(after, 'sgn_a', a.secret)).toEqual(moved);
    expect(() => openPool(after, 'sgn_b', leaver.secret)).toThrow(VaultPoolUnreadable);
    /* What they already held still opens: removing a signer cannot take back what they have read. */
    expect(openPool(before, 'sgn_b', leaver.secret)).toEqual(POOL);
  });
});

/**
 * A payment files its write again only when `isALostPoolRace` answers true, so it is pinned against each
 * refusal that means a lost race and against everything else.
 */
describe('a write that lost a race is told apart from a write that failed', () => {
  it('recognises BOTH refusals that mean nothing was written and the other writer is intact', () => {
    expect(
      isALostPoolRace(new VaultPoolAdvancedSinceRead(VAULT, 4, 5)),
      'RED WHEN: a write built on a version that has moved is not retried, so a payment whose money has moved reports loss instead of filing its change against the pool as it stands'
    ).toBe(true);
    expect(
      isALostPoolRace(new VaultPoolVersionAlreadyFiled(VAULT, 5)),
      'RED WHEN: the claim refusal is not recognised -- the retry then never happens, every test stays green, and the defect is back'
    ).toBe(true);
  });

  /**
   * The store that runs the instruments lives outside this module, so a bundler's second copy of it would make
   * `instanceof` answer false for the error that store just threw.
   */
  it('recognises the refusal by NAME, so it survives a second copy of this module', () => {
    const fromAnotherCopy = Object.assign(new Error('another copy of this module threw this'), {
      name: 'VaultPoolVersionAlreadyFiled'
    });
    expect(
      isALostPoolRace(fromAnotherCopy),
      "RED WHEN: the match is by instanceof, which answers false for the store's own error across a bundler boundary -- the retry then silently stops, on the money path, with no failure anywhere to read"
    ).toBe(true);
  });

  /**
   * Not a catch-all: a damaged record, a key that will not unwrap or an unreachable store do not say the pool is
   * unchanged, and retrying a write into one of them writes a pool twice or wrong.
   */
  it('refuses to call anything else a lost race', () => {
    for (const [what, cause] of [
      ['a pool that could not be read', new VaultPoolUnreadable(VAULT, 'the key would not unwrap')],
      ['a plain failure', new Error('the disk is full')],
      ['an error named nothing of ours', Object.assign(new Error('x'), { name: 'TypeError' })],
      ['not an error at all', 'VaultPoolVersionAlreadyFiled'],
      /* RED WHEN: the `instanceof Error` guard is dropped, so a plain object with only the name is retried as lost. */
      ['an object only SHAPED like the refusal', { name: 'VaultPoolVersionAlreadyFiled' }],
      ['nothing', undefined],
      ['null', null]
    ] as const) {
      expect(
        isALostPoolRace(cause),
        `RED WHEN: ${what} is treated as a lost race, so a write is attempted again into a pool nobody has established is unchanged -- which is how one note gets written twice`
      ).toBe(false);
    }
  });
});

describe('the pool a vault keeps', () => {
  const build = () => {
    const a = signer('sgn_a'),
      b = signer('sgn_b');
    const store = new MemorySealedPoolStore();
    const pool = new SealedNotePool(store, { signerId: 'sgn_a', wrappingSecret: a.secret }, async () => [a.who, b.who]);
    return { a, b, store, pool };
  };

  it('AN ABSENT RECORD IS A REFUSAL, NOT AN EMPTY POOL', async () => {
    /*
     * An absent record is a refusal, never `{ notes: [] }`, which would report a zero balance and call every note the
     * chain holds unexplained for a vault whose money is fine.
     */
    const { pool } = build();
    await expect(pool.load(VAULT)).rejects.toThrow(VaultPoolUnreadable);
    await expect(pool.load(VAULT)).rejects.toThrow(/no pool for it at all/i);
  });

  it('will not advance a pool that was never created', async () => {
    const { pool } = build();
    await expect(pool.save(VAULT, POOL, { vault: VAULT, version: 1 })).rejects.toThrow(/no pool to advance/i);
  });

  it('creates once, then round-trips through save', async () => {
    const { pool } = build();
    await pool.create(VAULT, POOL);
    const first = await pool.load(VAULT);
    expect(first).toEqual({ ...POOL, readAt: { vault: VAULT, version: 1 } });

    const moved: VaultNotes = { notes: [POOL.notes[1]!] };
    await pool.save(VAULT, moved, first.readAt);
    expect(await pool.load(VAULT)).toEqual({ ...moved, readAt: { vault: VAULT, version: 2 } });
  });

  it('every save stays readable by the OTHER signer too', async () => {
    const { pool, store, b } = build();
    await pool.create(VAULT, POOL);
    const moved: VaultNotes = { notes: [POOL.notes[0]!] };
    await pool.save(VAULT, moved, (await pool.load(VAULT)).readAt);

    const rec = (await store.get(VAULT))!;
    expect(openPool(rec, 'sgn_b', b.secret)).toEqual(moved);
  });

  it('REFUSES A WRITE BUILT ON A READ THE POOL HAS SINCE MOVED PAST, and the newer write survives', async () => {
    /*
     * Two processes load version 1 and the second writes first; the first's write, decided from version 1, would erase
     * the second's note, so it is refused and nothing is written.
     */
    const { pool, store } = build();
    await pool.create(VAULT, POOL);
    const early = await pool.load(VAULT);
    const late = await pool.load(VAULT);
    const newer: VaultNotes = { notes: [POOL.notes[0]!] };
    await pool.save(VAULT, newer, late.readAt);

    const stale = pool.save(VAULT, { notes: [POOL.notes[1]!] }, early.readAt);
    await expect(stale).rejects.toThrow(VaultPoolAdvancedSinceRead);
    await expect(pool.save(VAULT, { notes: [] }, early.readAt)).rejects.toThrow(/Nothing has been written/);
    expect((await pool.load(VAULT)).notes).toEqual(newer.notes);
    expect((await store.get(VAULT))!.version).toBe(2);
  });

  it('REFUSES a write built on a version the store has never had, and writes nothing', async () => {
    /* A read of another copy of the pool, or a store restored from an older file, names a version ahead of it. */
    const { pool, store } = build();
    await pool.create(VAULT, POOL);
    await expect(pool.save(VAULT, { notes: [] }, { vault: VAULT, version: 5 })).rejects.toThrow(
      VaultPoolAdvancedSinceRead
    );
    expect((await store.get(VAULT))!.version).toBe(1);
    expect((await pool.load(VAULT)).notes).toEqual(POOL.notes);
  });

  it('writes the version after the one its write was built on', async () => {
    const { pool, store } = build();
    await pool.create(VAULT, POOL);
    await pool.save(VAULT, POOL, (await pool.load(VAULT)).readAt);
    await pool.save(VAULT, POOL, (await pool.load(VAULT)).readAt);
    expect((await store.get(VAULT))!.version).toBe(3);
  });

  it("REFUSES a write built on a read of another vault's pool", async () => {
    const { pool } = build();
    await pool.create(VAULT, POOL);
    await expect(pool.save(VAULT, POOL, { vault: 'b8'.repeat(32), version: 1 })).rejects.toThrow(/different vault/);
  });

  it('two writers built on the same read cannot both land, even when both pass the version check', async () => {
    /*
     * Both pass the version check before either writes, so the check alone lets both through; the store refuses the
     * second because it does not advance.
     */
    const { pool, store } = build();
    await pool.create(VAULT, POOL);
    const { readAt } = await pool.load(VAULT);
    const results = await Promise.allSettled([
      pool.save(VAULT, { notes: [POOL.notes[0]!] }, readAt),
      pool.save(VAULT, { notes: [POOL.notes[1]!] }, readAt)
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await store.get(VAULT))!.version).toBe(2);
  });

  it('seals the notes and nothing of the load that read them', async () => {
    const { pool, store, a } = build();
    await pool.create(VAULT, POOL);
    const loaded = await pool.load(VAULT);
    await pool.save(VAULT, loaded, loaded.readAt);
    expect(openPool((await store.get(VAULT))!, 'sgn_a', a.secret)).toEqual(POOL);
  });

  it('will not create a second pool over the first', async () => {
    const { pool } = build();
    await pool.create(VAULT, POOL);
    await expect(pool.create(VAULT, POOL)).rejects.toThrow(/already has a note pool/i);
  });

  it('REFUSES a stale write rather than merging two beliefs about the money', async () => {
    /*
     * Two operators reconciling one vault at once is not exotic, and a later write under an earlier one forgets a
     * payment; no merge is correct: a union invents notes the chain never had and an intersection drops ones it does.
     */
    const { store, a } = build();
    /* Versions follow one another, so version 5 is filed after 1 to 4. */
    for (let v = 1; v <= 5; v += 1) await store.put(VAULT, sealPool(VAULT, POOL, [a.who], v));
    /*
     * The refusal is asserted by its class, not its words: both stores raise it, so a caller acts on one spelling of
     * it, which the retry in `advancePool` relies on.
     */
    await expect(
      store.put(VAULT, sealPool(VAULT, POOL, [a.who], 5)),
      'RED WHEN: the version a write wants is already taken and the store says so with something a caller cannot recognise, which turns a free retry into lost money'
    ).rejects.toThrow(VaultPoolVersionAlreadyFiled);
    await expect(store.put(VAULT, sealPool(VAULT, POOL, [a.who], 4))).rejects.toThrow(/reconcile against the chain/i);
    await store.put(VAULT, sealPool(VAULT, POOL, [a.who], 6));
  });

  it('nothing readable in a stored pool says what the vault holds', () => {
    /*
     * The stored record's plaintext fields are an address that is already public and a counter, not the note count, the
     * one number a pool could leak.
     */
    const a = signer('sgn_a');
    const rec = sealPool(VAULT, POOL, [a.who], 1);
    const readable = JSON.stringify({ vault: rec.vault, version: rec.version });
    expect(readable).not.toMatch(/1000|400/);
    expect(readable).not.toContain(POOL.notes[0]!.nonce);

    /*
     * The whole record, ciphertext included, carries no note in the clear; it is redacted before it is searched because
     * every decimal digit is a hex digit, so a value search fails on correct code about one run in 120.
     */
    const whole = redactHex(rec);
    expect(whole).not.toMatch(/1000/);
    expect(whole).not.toMatch(/400/);
  });
});

describe("what a sealed record's size says", () => {
  const note = (i: number, value: bigint) => ({
    nonce: i.toString(16).padStart(64, '0'),
    token: '9b'.repeat(32),
    value
  });

  it('pools of 0 to 7 notes, of any values, seal to exactly the same size', () => {
    const a = signer('sgn_a');
    const sizes = new Set<number>();
    for (let n = 0; n < 8; n += 1) {
      for (const v of [1n, 1_000_000_000_000n]) {
        sizes.add(
          sealPool(VAULT, { notes: Array.from({ length: n }, (_, i) => note(i, v)) }, [a.who], 1).sealed.body.length
        );
      }
    }
    expect(
      [...sizes],
      "RED WHEN: a stored record's size tells whoever holds it how many notes the vault has, or how large their values are"
    ).toHaveLength(1);
  });

  it('a larger pool moves to the next power of two, and still opens to exactly what was sealed', () => {
    const a = signer('sgn_a');
    const big = { notes: Array.from({ length: 40 }, (_, i) => note(i, BigInt(i) + 1n)) };
    const text = canonical(big).length;
    expect(text, 'the fixture must not fit the smallest size').toBeGreaterThan(4096);
    expect(text).toBeLessThanOrEqual(8192);
    const rec = sealPool(VAULT, big, [a.who], 1);
    /* The body is the padded text plus the 16-byte tag, in hex. */
    expect(rec.sealed.body.length, 'RED WHEN: the record is not padded to the next power of two').toBe((8192 + 16) * 2);
    expect(openPool(rec, 'sgn_a', a.secret)).toEqual(big);
    expect(paddedToABucket('x'.repeat(4097))).toHaveLength(8192);
    expect(paddedToABucket('')).toHaveLength(4096);
  });

  it('a record sealed before the padding still opens', () => {
    const a = signer('sgn_a');
    const key = newSymmetricKey();
    const unpadded = {
      vault: VAULT,
      version: 1,
      sealed: seal(canonical(POOL), key),
      wrapped: [{ signerId: 'sgn_a', wrapped: wrapKey(key, a.who.wrappingPublicKey) }]
    };
    expect(
      openPool(unpadded, 'sgn_a', a.secret, { unlabelled: 'accept' }),
      'RED WHEN: a pool written before the padding no longer opens where such pools are kept'
    ).toEqual(POOL);
    expect(
      () => openPool(unpadded, 'sgn_a', a.secret),
      'RED WHEN: a record that does not say what it is opens by default'
    ).toThrow(/does not say which record/);
  });
});

describe('what a sealed record says it is, sealed inside it', () => {
  it('OPENS ONLY AS THE VAULT, VERSION AND KIND IT WAS SEALED AS', () => {
    const a = signer('sgn_a');
    const rec = sealPool(VAULT, POOL, [a.who], 3);
    expect(openPool(rec, 'sgn_a', a.secret), 'RED WHEN: the label leaks into what a pool opens to').toEqual(POOL);
    expect(
      () => openPool({ ...rec, version: 4 }, 'sgn_a', a.secret),
      'RED WHEN: an old version presented as a newer one opens'
    ).toThrow(/filed as version 4/);
    expect(
      () => openPool({ ...rec, vault: 'cd'.repeat(32) }, 'sgn_a', a.secret),
      "RED WHEN: one vault's record opens as another's"
    ).toThrow(/different vault/);
    expect(
      () => openPool(rec, 'sgn_a', a.secret, { record: 'deposit-journal' }),
      'RED WHEN: a pool opens as a journal'
    ).toThrow(/deposit-journal was asked for/);
    const journal = sealPool(VAULT, POOL, [a.who], 3, 'deposit-journal');
    expect(
      () => openPool(journal, 'sgn_a', a.secret),
      'RED WHEN: a deposit journal, whose lines are coins under `notes`, opens as the pool'
    ).toThrow(/pool was asked for/);
    expect(openPool(journal, 'sgn_a', a.secret, { record: 'deposit-journal' })).toEqual(POOL);
  });

  it('a record given a new reader is no longer the one somebody signed', () => {
    const a = signer('sgn_a');
    const c = signer('sgn_c');
    const rec = {
      ...sealPool(VAULT, POOL, [a.who], 1),
      filedBy: { publicKey: 'aa'.repeat(32), signature: 'bb'.repeat(64) }
    };
    const wider = wrapFor(rec, { signerId: 'sgn_a', wrappingSecret: a.secret }, [c.who]);
    expect(wider.filedBy, 'RED WHEN: a signature is carried onto a wrapped list it does not cover').toBeUndefined();
  });

  it('refuses a record that says who filed it in any other form', () => {
    const a = signer('sgn_a');
    const rec = sealPool(VAULT, POOL, [a.who], 1);
    expect(
      whyThisIsNotASealedPool({ ...rec, filedBy: { publicKey: 'zz', signature: 'bb'.repeat(64) } }, VAULT)
    ).toMatch(/who filed it/);
    expect(whyThisIsNotASealedPool({ ...rec, filedBy: null }, VAULT)).toMatch(/who filed it/);
    expect(
      whyThisIsNotASealedPool({ ...rec, filedBy: { publicKey: 'aa'.repeat(32), signature: 'bb'.repeat(64) } }, VAULT)
    ).toBeNull();
  });
});

describe('what every store must do, pinned on the in-memory one', () => {
  it('keeps every version it files, oldest first, and answers the newest', async () => {
    const a = signer('sgn_a');
    const store = new MemorySealedPoolStore();
    expect(await store.versions(VAULT)).toEqual([]);
    for (let v = 1; v <= 3; v += 1) await store.put(VAULT, sealPool(VAULT, POOL, [a.who], v));
    expect(
      (await store.versions(VAULT)).map((x) => x.version),
      'RED WHEN: a store keeps only the newest version, so a rebuild cannot propose what an older one held'
    ).toEqual([1, 2, 3]);
    expect((await store.get(VAULT))?.version).toBe(3);
  });

  it('REFUSES a version past the next one, in the words every store uses, and files nothing', async () => {
    const a = signer('sgn_a');
    const store = new MemorySealedPoolStore();
    await expect(
      store.put(VAULT, sealPool(VAULT, POOL, [a.who], 2)),
      'RED WHEN: a first version other than 1 is filed'
    ).rejects.toThrow(/the next one is 1/);
    await store.put(VAULT, sealPool(VAULT, POOL, [a.who], 1));
    await expect(store.put(VAULT, sealPool(VAULT, POOL, [a.who], 3)), 'RED WHEN: a gap is filed').rejects.toThrow(
      /the next one is 2/
    );
    expect(await store.versions(VAULT)).toHaveLength(1);
  });

  it('assertTheNextVersion: the taken version is a lost race, a later one is a gap, the next is fine', () => {
    expect(() => assertTheNextVersion(VAULT, 4, 5)).not.toThrow();
    expect(() => assertTheNextVersion(VAULT, null, 1)).not.toThrow();
    expect(() => assertTheNextVersion(VAULT, 4, 4)).toThrow(VaultPoolVersionAlreadyFiled);
    expect(() => assertTheNextVersion(VAULT, 4, 2)).toThrow(VaultPoolVersionAlreadyFiled);
    let gap: unknown;
    try {
      assertTheNextVersion(VAULT, 4, 6);
    } catch (e) {
      gap = e;
    }
    expect(gap).not.toBeInstanceOf(VaultPoolVersionAlreadyFiled);
    expect(messageOf(gap)).toMatch(/Nothing has been written/);
    expect(messageOf(gap), 'RED WHEN: the refusal prints the vault').not.toContain(VAULT);
  });

  it('whyThisIsNotASealedPool refuses each thing a record cannot be, and nothing a record is', () => {
    const a = signer('sgn_a');
    const rec = sealPool(VAULT, POOL, [a.who], 1);
    expect(whyThisIsNotASealedPool(JSON.parse(JSON.stringify(rec)), VAULT)).toBeNull();
    expect(whyThisIsNotASealedPool(null, VAULT)).toMatch(/not a record/);
    expect(whyThisIsNotASealedPool({ ...rec, vault: 'cd'.repeat(32) }, VAULT)).toMatch(/DIFFERENT vault/);
    expect(whyThisIsNotASealedPool({ ...rec, version: 0 }, VAULT)).toMatch(/whole number/);
    expect(whyThisIsNotASealedPool({ ...rec, wrapped: [] }, VAULT)).toMatch(/no wrapped keys/);
    expect(whyThisIsNotASealedPool({ ...rec, sealed: null }, VAULT)).toMatch(/no sealed payload/);
  });
});

describe("a rebuild's answer about a contradicted note is sealed into the version it files", () => {
  const settled = [
    {
      nonce: '11'.repeat(32),
      chainHolds: { token: '9b'.repeat(32), value: 1_000n, records: [{ kind: 'pool version' as const, version: 2 }] },
      setAside: [{ token: '9b'.repeat(32), value: 999n, records: [{ kind: 'pool version' as const, version: 1 }] }]
    }
  ];

  it('seals the settlements with the notes when they are given, and opens them back whole', async () => {
    const a = signer('sgn_a');
    const store = new MemorySealedPoolStore();
    const pool = new SealedNotePool(store, { signerId: 'sgn_a', wrappingSecret: a.secret }, async () => [a.who]);
    await pool.create(VAULT, POOL);
    const read = await pool.load(VAULT);
    await pool.save(VAULT, { notes: POOL.notes, settled }, read.readAt);
    const opened = openPool((await store.get(VAULT))!, 'sgn_a', a.secret);
    expect(
      opened.settled,
      'RED WHEN: save drops what the rebuild worked out, so the answer dies with the coin'
    ).toEqual(settled);
    expect(opened.notes).toEqual(POOL.notes);
  });

  it("seals nothing but the notes when there are no settlements, and never the load's bookkeeping", async () => {
    const a = signer('sgn_a');
    const store = new MemorySealedPoolStore();
    const pool = new SealedNotePool(store, { signerId: 'sgn_a', wrappingSecret: a.secret }, async () => [a.who]);
    await pool.create(VAULT, POOL);
    const read = await pool.load(VAULT);
    await pool.save(VAULT, { ...read, settled: [] }, read.readAt);
    const opened = openPool((await store.get(VAULT))!, 'sgn_a', a.secret);
    expect(Object.keys(opened), 'RED WHEN: the readAt or an empty list is sealed into the record').toEqual(['notes']);
  });
});

/*
 * A write re-seals the whole pool to exactly the signers it is handed, so a shorter list ends somebody's access while
 * the write reports success; a deposit must never be that moment.
 */
describe('A WRITE NEVER RE-SEALS A POOL NARROWER THAN IT FOUND IT', () => {
  const VAULT2 = 'ab'.repeat(32);
  const POOL2 = { notes: [] as never[] };

  it('REFUSES a save whose signer list has dropped somebody the record is sealed to, and writes nothing', async () => {
    const a = signer('sgn_a');
    const b = signer('sgn_b');
    const store = new MemorySealedPoolStore();
    let to = [a.who, b.who];
    const pool = new SealedNotePool(store, { signerId: 'sgn_a', wrappingSecret: a.secret }, async () => to);
    await pool.create(VAULT2, POOL2);
    const read = await pool.load(VAULT2);
    const before = (await store.get(VAULT2))!;

    to = [a.who];
    await expect(
      pool.save(VAULT2, { notes: POOL2.notes }, read.readAt),
      "RED WHEN: save seals to the caller's list without asking whether it dropped anybody"
    ).rejects.toThrow(/sgn_b/);

    const after = (await store.get(VAULT2))!;
    expect(after.version, 'RED WHEN: the refusal happens after the write rather than before it').toBe(before.version);
    expect(openPool(after, 'sgn_b', b.secret).notes, 'RED WHEN: sgn_b can no longer open the record').toEqual([]);
  });

  it('LEAVES OUT A SIGNER THE ACCOUNT HOLDS NO SEAT FOR ANY MORE, and still refuses to leave out one it does', async () => {
    const [a, b, c] = [signer('sgn_a'), signer('sgn_b'), signer('sgn_c')] as const;
    const gone: string[] = [];
    const store = Object.assign(new MemorySealedPoolStore(), {
      offTheAccount: async (ids: readonly string[]) => ids.filter((id) => gone.includes(id))
    });
    let to = [a.who, b.who, c.who];
    const pool = new SealedNotePool(store, { signerId: 'sgn_a', wrappingSecret: a.secret }, async () => to);
    await pool.create(VAULT2, POOL2);
    const read = await pool.load(VAULT2);
    to = [a.who];
    gone.push('sgn_b');
    /* RED WHEN: one removed signer lets a write leave out another who still holds a seat. */
    await expect(pool.save(VAULT2, { notes: POOL2.notes }, read.readAt)).rejects.toThrow(/leave out \(sgn_c\)/u);
    to = [a.who, c.who];
    await pool.save(VAULT2, { notes: POOL2.notes }, read.readAt);
    const after = (await store.get(VAULT2))!;
    /* RED WHEN: a vault's record can never be written again once a signer it was sealed to was removed: no payment leaves it. */
    expect(after.wrapped.map((w) => w.signerId)).toEqual(['sgn_a', 'sgn_c']);
    expect(openPool(after, 'sgn_c', c.secret).notes).toEqual([]);
  });

  it('allows a save that adds a signer, and one that changes nobody', async () => {
    const a = signer('sgn_a');
    const b = signer('sgn_b');
    const store = new MemorySealedPoolStore();
    let to = [a.who];
    const pool = new SealedNotePool(store, { signerId: 'sgn_a', wrappingSecret: a.secret }, async () => to);
    await pool.create(VAULT2, POOL2);
    let read = await pool.load(VAULT2);
    to = [a.who, b.who];
    await pool.save(VAULT2, { notes: POOL2.notes }, read.readAt);
    expect(openPool((await store.get(VAULT2))!, 'sgn_b', b.secret).notes).toEqual([]);
    read = await pool.load(VAULT2);
    await expect(pool.save(VAULT2, { notes: POOL2.notes }, read.readAt)).resolves.toBeUndefined();
  });
});
