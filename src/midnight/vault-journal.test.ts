/** What the attempt journals do whatever store holds them, against the in-memory store; the database-backed journals
 * are pinned in `src/db/vault-records.test.ts`. */
import { describe, expect, it } from 'vitest';

import { canonical, newSymmetricKey, newWrappingKeypair, seal, wrapKey } from '../core/crypto.js';
import { DEPOSIT_CLAIM_LIVE_MS, depositNonceAt, depositNonceKeyFor, DepositSlotTaken } from './deposit-nonce.js';
import {
  attemptKey,
  attemptsFromJournalVersions,
  DepositJournalInStore,
  endDepositNeverHandedOver,
  JOURNAL_WRITE_ATTEMPTS,
  noteKey,
  PaymentJournalInStore,
  stepOfLine
} from './vault-journal.js';
import { MemorySealedPoolStore, type PoolSigner, type SealedPoolStore, sealPool } from './vault-pool.js';

const KEY = depositNonceKeyFor(new Uint8Array(32).fill(0x31), 'c4'.repeat(32));

const VAULT = 'c4'.repeat(32);
const GBP = 'aa'.repeat(32);

const signer = (id: string) => {
  const k = newWrappingKeypair();
  return { who: { id, wrappingPublicKey: k.publicKey } satisfies PoolSigner, secret: k.secret };
};

const attempt = (nonce: string, value: bigint, amount: bigint) => ({
  spent: { nonce, token: GBP, value },
  amount,
  attemptedAt: '2026-09-16T00:00:00.000Z'
});

describe('a journal over any store', () => {
  it('files one version per line, each holding every line so far, and reads back as a union', async () => {
    const a = signer('ada');
    const store = new MemorySealedPoolStore();
    const j = new PaymentJournalInStore(store, VAULT, { id: 'ada', wrappingSecret: a.secret }, async () => [a.who]);
    await j.record(VAULT, attempt('01'.repeat(32), 500n, 100n));
    await j.record(VAULT, attempt('02'.repeat(32), 300n, 50n));
    expect((await store.versions(VAULT)).map((v) => v.version)).toEqual([1, 2]);
    expect((await j.open()).attempts).toHaveLength(2);
    const read = attemptsFromJournalVersions({
      deposits: [],
      payments: await store.versions(VAULT),
      opener: { id: 'ada', wrappingSecret: a.secret }
    });
    expect(read.payments.map((p) => p.amount)).toEqual([100n, 50n]);
    expect(read.versionsRead).toEqual({ deposits: 0, payments: 2 });
  });

  it("a version the company's records passed over is not read: it carries no bytes, and its lines are in no record they hold", async () => {
    const a = signer('ada');
    const store = new MemorySealedPoolStore();
    const j = new PaymentJournalInStore(store, VAULT, { id: 'ada', wrappingSecret: a.secret }, async () => [a.who]);
    await j.record(VAULT, attempt('01'.repeat(32), 500n, 100n));
    await j.record(VAULT, attempt('02'.repeat(32), 300n, 50n));
    const [, two] = await store.versions(VAULT);
    /* RED WHEN: the reader opens a passed-over version - there are no bytes to open, and none the records hold. */
    const read = attemptsFromJournalVersions({
      deposits: [],
      payments: [{ version: 1, neverEntered: true }, two!],
      opener: { id: 'ada', wrappingSecret: a.secret }
    });
    expect(read.payments.map((p) => p.amount)).toEqual([100n, 50n]);
    expect(read.versionsRead).toEqual({ deposits: 0, payments: 1 });
  });

  it('A STEP THAT SPENDS SEVERAL NOTES IS WRITTEN AND READ BACK WITH EVERY ONE OF THEM, a merge as a merge', async () => {
    const a = signer('ada');
    const store = new MemorySealedPoolStore();
    const j = new PaymentJournalInStore(store, VAULT, { id: 'ada', wrappingSecret: a.secret }, async () => [a.who]);
    const n = (b: string, value: bigint) => ({ nonce: b.repeat(32), token: GBP, value });
    await j.record(VAULT, {
      spent: n('01', 60n),
      further: [n('02', 50n)],
      step: 'payment',
      amount: 100n,
      attemptedAt: 't'
    });
    await j.record(VAULT, {
      spent: n('03', 40n),
      further: [n('04', 45n), n('05', 5n)],
      step: 'merge',
      amount: 0n,
      attemptedAt: 't'
    });
    /* The same line again, as a retry writes it: one attempt, not two. */
    await j.record(VAULT, {
      spent: n('01', 60n),
      further: [n('02', 50n)],
      step: 'payment',
      amount: 100n,
      attemptedAt: 't2'
    });
    const read = attemptsFromJournalVersions({
      deposits: [],
      payments: await store.versions(VAULT),
      opener: { id: 'ada', wrappingSecret: a.secret }
    });
    /* RED WHEN the reader drops `further` or `step`: the rebuild would derive each kept coin from the first note alone. */
    expect(read.payments).toEqual([
      { spent: n('01', 60n), further: [n('02', 50n)], amount: 100n },
      { spent: n('03', 40n), further: [n('04', 45n), n('05', 5n)], merge: true, amount: 0n }
    ]);
  });

  it('ONE UNREADABLE LINE OR VERSION IS SKIPPED AND SAID, EVERY OTHER LINE IS STILL READ, AND A BAD LINE IS NEVER READ AS A ONE-NOTE PAYMENT', async () => {
    const a = signer('ada');
    const store = new MemorySealedPoolStore();
    const j = new PaymentJournalInStore(store, VAULT, { id: 'ada', wrappingSecret: a.secret }, async () => [a.who]);
    const furtherNotACoin = {
      ...attempt('01'.repeat(32), 60n, 100n),
      further: [{ nonce: '02'.repeat(32), token: GBP, value: '50' }]
    };
    const noSuchStep = { ...attempt('03'.repeat(32), 60n, 10n), step: 'swap' };
    await store.put(VAULT, sealPool(VAULT, { attempts: [furtherNotACoin] }, [a.who], 1, 'payment-journal'));
    await store.put(VAULT, sealPool(VAULT, { attempts: [furtherNotACoin, noSuchStep] }, [a.who], 2, 'payment-journal'));
    await j.record(VAULT, attempt('04'.repeat(32), 90n, 30n));
    const read = attemptsFromJournalVersions({
      deposits: [],
      payments: await store.versions(VAULT),
      opener: { id: 'ada', wrappingSecret: a.secret }
    });
    /* RED WHEN: one bad line stops the read of the whole vault (the reader throws), or a line whose further notes cannot be
     * read is taken as a one-note payment of its first note. */
    expect(read.payments).toEqual([{ spent: { nonce: '04'.repeat(32), token: GBP, value: 90n }, amount: 30n }]);
    /* RED WHEN: a skipped line is not said, so a rebuild cannot tell the person a journal line was not read. */
    /* A line kept in every later version is said once, at the version that first held it. */
    expect(read.unread.map((u) => [u.record, u.version])).toEqual([
      ['payment-journal', 1],
      ['payment-journal', 2]
    ]);
    expect(read.unread[0]!.why).toMatch(/is not an attempt/);
    /* A version this signer holds no key for is skipped and said too; the other versions are still read. */
    const b = signer('bo');
    const other = new MemorySealedPoolStore();
    await other.put(
      VAULT,
      sealPool(VAULT, { attempts: [attempt('05'.repeat(32), 70n, 20n)] }, [b.who], 1, 'payment-journal')
    );
    await other.put(
      VAULT,
      sealPool(VAULT, { attempts: [attempt('06'.repeat(32), 80n, 20n)] }, [a.who], 2, 'payment-journal')
    );
    const mixed = attemptsFromJournalVersions({
      deposits: [],
      payments: await other.versions(VAULT),
      opener: { id: 'ada', wrappingSecret: a.secret }
    });
    /* RED WHEN: a version that does not open for this signer stops the read of every other version. */
    expect(mixed.payments.map((p) => p.spent.nonce)).toEqual(['06'.repeat(32)]);
    expect(mixed.unread.map((u) => [u.record, u.version])).toEqual([['payment-journal', 1]]);
    expect(mixed.versionsRead.payments).toBe(1);
  });

  it('a deposit line is the coin, under the page every deposit line has always had', async () => {
    const a = signer('ada');
    const inner = new MemorySealedPoolStore();
    let filed = 0;
    const store: SealedPoolStore = {
      get: (v) => inner.get(v),
      versions: (v) => inner.versions(v),
      put: async (v, rec) => {
        await inner.put(v, rec);
        filed += 1;
      }
    };
    const toldAfter: number[] = [];
    const j = new DepositJournalInStore(
      store,
      VAULT,
      { id: 'ada', wrappingSecret: a.secret },
      async () => [a.who],
      KEY,
      () => {
        toldAfter.push(filed);
      }
    );
    const claimed = await j.claim(VAULT, { token: GBP, value: 70n }, 1, 'x');
    expect(
      toldAfter,
      'RED WHEN: the ledger is told the line is stored before it is, or is told twice or never'
    ).toEqual([1]);
    const read = attemptsFromJournalVersions({
      deposits: await inner.versions(VAULT),
      payments: [],
      opener: { id: 'ada', wrappingSecret: a.secret }
    });
    expect(read.deposits, 'RED WHEN: the line filed is not the coin the claim handed back').toEqual([claimed.coin]);
  });

  it('A DEPOSIT NEVER HANDED OVER IS MARKED ENDED ON ITS OWN LINE ONLY, AND EVERY READER STILL READS ITS COIN', async () => {
    const a = signer('ada');
    const store = new MemorySealedPoolStore();
    const opener = { id: 'ada', wrappingSecret: a.secret };
    const j = new DepositJournalInStore(store, VAULT, opener, async () => [a.who], KEY);
    const money = { token: GBP, value: 70n };
    const kept = await j.claim(VAULT, money, 1, 'x');
    const stopped = await j.claim(VAULT, money, 2, 'y');
    expect(
      await endDepositNeverHandedOver(store, VAULT, opener, async () => [a.who], stopped.coin.nonce.toUpperCase())
    ).toBe(true);
    const lines = (await j.open()).attempts;
    /* RED WHEN: the line of a deposit never handed over is not marked, or another deposit's line is. */
    expect(lines.map((l) => [l.nonce, l.ended])).toEqual([
      [kept.coin.nonce, undefined],
      [stopped.coin.nonce, true]
    ]);
    expect(
      await endDepositNeverHandedOver(store, VAULT, opener, async () => [a.who], stopped.coin.nonce),
      'a line already ended writes nothing'
    ).toBe(false);
    expect(
      await endDepositNeverHandedOver(store, VAULT, opener, async () => [a.who], 'ee'.repeat(32)),
      'no line names the coin: nothing is written'
    ).toBe(false);
    expect((await store.versions(VAULT)).map((v) => v.version)).toEqual([1, 2, 3]);
    /* RED WHEN: a rebuild or a claim stops reading the coin of a line marked ended. */
    const read = attemptsFromJournalVersions({ deposits: await store.versions(VAULT), payments: [], opener });
    expect(read.deposits).toEqual([kept.coin, stopped.coin]);
    expect(read.unread).toEqual([]);
    expect((await j.open()).attempts.map((l) => l.nonce)).toEqual([kept.coin.nonce, stopped.coin.nonce]);
  });

  it('A SLOT WHOSE DEPOSIT WAS NEVER HANDED OVER IS FREE AT ONCE; A SLOT WHOSE DEPOSIT MAY STILL LAND IS NOT', async () => {
    const a = signer('ada');
    const store = new MemorySealedPoolStore();
    const opener = { id: 'ada', wrappingSecret: a.secret };
    const j = new DepositJournalInStore(store, VAULT, opener, async () => [a.who], KEY);
    const money = { token: GBP, value: 70n };
    const stopped = await j.claim(VAULT, money, 1, 'x');
    await j.claim(VAULT, money, 2, 'x');
    await endDepositNeverHandedOver(store, VAULT, opener, async () => [a.who], stopped.coin.nonce);
    /* RED WHEN: a line ended because nothing reached the chain still holds its slot, so a refused attempt blocks that amount. */
    expect((await j.claim(VAULT, money, 1, 'x')).coin.nonce).toBe(depositNonceAt(KEY, money, 1));
    /* RED WHEN: a line that was handed over, and so may still land, frees its slot before its window ends. */
    await expect(j.claim(VAULT, money, 2, 'x')).rejects.toBeInstanceOf(DepositSlotTaken);
  });

  it('A MARK THAT ANOTHER WRITER BEATS ON EVERY ATTEMPT IS REFUSED, NEVER READ AS A LINE WITH NOTHING TO MARK', async () => {
    const a = signer('ada');
    const store = new MemorySealedPoolStore();
    const opener = { id: 'ada', wrappingSecret: a.secret };
    const j = new DepositJournalInStore(store, VAULT, opener, async () => [a.who], KEY);
    const stopped = await j.claim(VAULT, { token: GBP, value: 70n }, 1, 'x');
    let tries = 0;
    const beaten: SealedPoolStore = {
      get: (v) => store.get(v),
      versions: (v) => store.versions(v),
      at: (v, n) => store.at(v, n),
      put: async () => {
        tries += 1;
        throw Object.assign(new Error('another writer filed this version first'), {
          name: 'VaultPoolVersionAlreadyFiled'
        });
      }
    };
    /* RED WHEN: a line that was never marked is answered as one that needed no mark, so nobody is told it still reads as on its way. */
    await expect(
      endDepositNeverHandedOver(beaten, VAULT, opener, async () => [a.who], stopped.coin.nonce)
    ).rejects.toThrow(
      new RegExp(`filed its next version first on all ${JOURNAL_WRITE_ATTEMPTS} attempts, so nothing was written`, 'u')
    );
    expect(tries).toBe(JOURNAL_WRITE_ATTEMPTS);
    expect((await store.versions(VAULT)).map((v) => v.version)).toEqual([1]);
  });

  it('A CLAIM DERIVES ITS NONCE FROM THE SLOT IT IS GIVEN, whatever version it files', async () => {
    const a = signer('ada');
    const store = new MemorySealedPoolStore();
    const j = new DepositJournalInStore(
      store,
      VAULT,
      { id: 'ada', wrappingSecret: a.secret },
      async () => [a.who],
      KEY
    );
    const money = { token: GBP, value: 70n };
    const first = await j.claim(VAULT, money, 5, 'x');
    const second = await j.claim(VAULT, money, 6, 'y');
    expect(first.coin.nonce, 'RED WHEN: the nonce is not the one derived from the slot given').toBe(
      depositNonceAt(KEY, money, 5)
    );
    expect(second.coin.nonce, 'RED WHEN: a claim at another slot names the same coin').toBe(
      depositNonceAt(KEY, money, 6)
    );
    expect(
      (await store.versions(VAULT)).map((v) => v.version),
      'the two lines are two versions'
    ).toEqual([1, 2]);
    expect(second.attemptedAt).toBe('y');
    await expect(j.claim(VAULT, money, 0, 'z'), 'RED WHEN: a slot a rebuild never walks is accepted').rejects.toThrow(
      /whole slot from 1/
    );
    expect(await store.versions(VAULT), 'RED WHEN: a line is filed for a slot that derives nothing').toHaveLength(2);
  });

  it('TWO WRITERS WHO READ THE SAME VAULT AT ONCE DO NOT CLAIM THE SAME COIN: THE ONE WHO LOSES THE RACE IS TOLD THE SLOT IS TAKEN', async () => {
    const a = signer('ada');
    const inner = new MemorySealedPoolStore();
    /* Both writers read before either writes: the first read of each is held until both have read. */
    let reads = 0;
    let release!: () => void;
    const bothRead = new Promise<void>((r) => {
      release = r;
    });
    const store: SealedPoolStore = {
      get: async (v) => {
        const got = await inner.get(v);
        reads += 1;
        if (reads === 2) release();
        if (reads <= 2) await bothRead;
        return got;
      },
      versions: (v) => inner.versions(v),
      put: (v, rec) => inner.put(v, rec)
    };
    const opener = { id: 'ada', wrappingSecret: a.secret };
    const one = new DepositJournalInStore(store, VAULT, opener, async () => [a.who], KEY);
    const two = new DepositJournalInStore(store, VAULT, opener, async () => [a.who], KEY);
    const money = { token: GBP, value: 70n };
    const now = '2026-09-26T10:00:00.000Z';
    const [x, y] = await Promise.allSettled([one.claim(VAULT, money, 1, now), two.claim(VAULT, money, 1, now)]);
    const won = [x, y].filter((r) => r.status === 'fulfilled');
    const lost = [x, y].filter((r) => r.status === 'rejected').map((r) => r.reason);
    /* RED WHEN: the lost race files the same line again - two deposits then make one coin, and one is refused after its fee. */
    expect(won, 'RED WHEN: both writers claim the coin at slot 1').toHaveLength(1);
    expect(lost[0]).toBeInstanceOf(DepositSlotTaken);
    expect(lost[0]).toMatchObject({ slot: 1 });
    expect(
      (await inner.versions(VAULT)).map((v) => v.version),
      'the loser filed nothing'
    ).toEqual([1]);
    /* The loser tries the next slot, and has a coin of its own. */
    const next = await two.claim(VAULT, money, 2, now);
    expect(next.coin.nonce).not.toBe(won[0]!.value.coin.nonce);
  });

  it('A SLOT CLAIMED LONGER AGO THAN A DEPOSIT CAN TAKE TO LAND IS FREE AGAIN; ONE CLAIMED FOR OTHER MONEY NEVER HELD IT', async () => {
    const a = signer('ada');
    const store = new MemorySealedPoolStore();
    const j = new DepositJournalInStore(
      store,
      VAULT,
      { id: 'ada', wrappingSecret: a.secret },
      async () => [a.who],
      KEY
    );
    const money = { token: GBP, value: 70n };
    const then = Date.parse('2026-09-26T10:00:00.000Z');
    const at = (ms: number) => new Date(then + ms).toISOString();
    await j.claim(VAULT, money, 1, at(0));
    /* RED WHEN: the window is shorter than the time a deposit can take to land - its coin can then be made twice. */
    await expect(j.claim(VAULT, money, 1, at(DEPOSIT_CLAIM_LIVE_MS - 1))).rejects.toBeInstanceOf(DepositSlotTaken);
    /* A clock behind the one that wrote the line is no reason to reuse it. */
    await expect(j.claim(VAULT, money, 1, at(-60_000))).rejects.toBeInstanceOf(DepositSlotTaken);
    /* RED WHEN: a line that can no longer land holds its slot for ever - every later deposit of that money moves up. */
    expect((await j.claim(VAULT, money, 1, at(DEPOSIT_CLAIM_LIVE_MS))).coin.nonce).toBe(depositNonceAt(KEY, money, 1));
    /* RED WHEN: a line is matched on its token alone - a claim of other money in that token is then refused for nothing. */
    expect((await j.claim(VAULT, { token: GBP, value: 71n }, 1, at(1))).coin.value).toBe(71n);
    expect(
      DEPOSIT_CLAIM_LIVE_MS,
      'at least the hour a deposit can take to land and the quarter hour two clocks may disagree by'
    ).toBeGreaterThanOrEqual(75 * 60_000);
  });

  it('A RECORD IS OPENED ONLY AS WHAT IT WAS SEALED AS: a deposit journal presented as the payment journal is refused', async () => {
    const a = signer('ada');
    const deposits = new MemorySealedPoolStore();
    const d = new DepositJournalInStore(
      deposits,
      VAULT,
      { id: 'ada', wrappingSecret: a.secret },
      async () => [a.who],
      KEY
    );
    await d.claim(VAULT, { token: GBP, value: 9n }, 1, 'x');
    const relabelled: SealedPoolStore = {
      get: (v) => deposits.get(v),
      versions: (v) => deposits.versions(v),
      put: async () => undefined
    };
    const p = new PaymentJournalInStore(relabelled, VAULT, { id: 'ada', wrappingSecret: a.secret }, async () => [
      a.who
    ]);
    await expect(p.open(), 'RED WHEN: a store can hand one record back as another').rejects.toThrow(
      /payment-journal was asked for/
    );
    const filedAsDeposits = await deposits.versions(VAULT);
    const asPayments = attemptsFromJournalVersions({
      deposits: [],
      payments: filedAsDeposits,
      opener: { id: 'ada', wrappingSecret: a.secret }
    });
    /* RED WHEN: the rebuild reads a deposit journal\'s versions as payments. */
    expect(asPayments.payments).toEqual([]);
    expect(
      asPayments.unread[0]?.why,
      'RED WHEN: a version sealed as another record is skipped without saying so'
    ).toMatch(/payment-journal was asked for/);
  });

  it('AN UNLABELLED RECORD IS REFUSED unless the store it came from kept records before labels', async () => {
    const a = signer('ada');
    const key = newSymmetricKey();
    const old = {
      vault: VAULT,
      version: 1,
      sealed: seal(canonical({ attempts: [] }), key),
      wrapped: [{ signerId: 'ada', wrapped: wrapKey(key, a.who.wrappingPublicKey) }]
    };
    const store = new MemorySealedPoolStore();
    await store.put(VAULT, old);
    const fresh = new PaymentJournalInStore(store, VAULT, { id: 'ada', wrappingSecret: a.secret }, async () => [a.who]);
    await expect(
      fresh.open(),
      'RED WHEN: a record that does not say what it is is believed from a store that never held such records'
    ).rejects.toThrow(/does not say which record/);
    const legacy: SealedPoolStore = {
      unlabelledRecordsFiled: true,
      get: (v) => store.get(v),
      versions: (v) => store.versions(v),
      put: (v, r) => store.put(v, r)
    };
    const kept = new PaymentJournalInStore(legacy, VAULT, { id: 'ada', wrappingSecret: a.secret }, async () => [a.who]);
    expect(
      (await kept.open()).attempts,
      'RED WHEN: records written before labels stop opening where they are kept'
    ).toEqual([]);
  });

  it("A LOST VERSION IS RETRIED, AND IT IS RECOGNISED BY NAME, not by which module's class threw it", async () => {
    const a = signer('ada');
    const inner = new MemorySealedPoolStore();
    let toLose = 2;
    /* A store whose refusal is a different class object with the shared name, as a second bundle's would be. */
    const racy: SealedPoolStore = {
      get: (v) => inner.get(v),
      versions: (v) => inner.versions(v),
      put: async (v, rec) => {
        if (toLose > 0) {
          toLose -= 1;
          const e = new Error('another writer filed it');
          e.name = 'VaultPoolVersionAlreadyFiled';
          throw e;
        }
        return inner.put(v, rec);
      }
    };
    const j = new PaymentJournalInStore(racy, VAULT, { id: 'ada', wrappingSecret: a.secret }, async () => [a.who]);
    await expect(
      j.record(VAULT, attempt('01'.repeat(32), 500n, 100n)),
      "RED WHEN: the retry recognises only its own module's class, so a lost race from another bundle stops a payment it could have made"
    ).resolves.toBeUndefined();
    expect(await inner.versions(VAULT)).toHaveLength(1);
  });

  it('gives up after the stated number of lost races, having written nothing, and says what to look for', async () => {
    const a = signer('ada');
    let tries = 0;
    const alwaysLoses: SealedPoolStore = {
      get: async () => null,
      versions: async () => [],
      put: async () => {
        tries += 1;
        const e = new Error('lost');
        e.name = 'VaultPoolVersionAlreadyFiled';
        throw e;
      }
    };
    const j = new PaymentJournalInStore(alwaysLoses, VAULT, { id: 'ada', wrappingSecret: a.secret }, async () => [
      a.who
    ]);
    await expect(j.record(VAULT, attempt('01'.repeat(32), 5n, 1n))).rejects.toThrow(/Nothing is written/);
    expect(tries).toBe(JOURNAL_WRITE_ATTEMPTS);
  });

  it('does not retry anything else, because only a lost race says the record is unchanged', async () => {
    const a = signer('ada');
    let tries = 0;
    const broken: SealedPoolStore = {
      get: async () => null,
      versions: async () => [],
      put: async () => {
        tries += 1;
        throw new Error('the database is not answering');
      }
    };
    const j = new PaymentJournalInStore(broken, VAULT, { id: 'ada', wrappingSecret: a.secret }, async () => [a.who]);
    await expect(j.record(VAULT, attempt('01'.repeat(32), 5n, 1n))).rejects.toThrow(/not answering/);
    expect(tries, 'RED WHEN: a store failure is retried as if it were a lost race').toBe(1);
  });

  it('REFUSES a line that would drop a signer the journal is sealed to, and a vault it was not built for', async () => {
    const a = signer('ada');
    const b = signer('bo');
    const store = new MemorySealedPoolStore();
    await store.put(VAULT, sealPool(VAULT, { attempts: [] }, [a.who, b.who], 1, 'payment-journal'));
    const j = new PaymentJournalInStore(store, VAULT, { id: 'ada', wrappingSecret: a.secret }, async () => [a.who]);
    await expect(j.record(VAULT, attempt('01'.repeat(32), 5n, 1n))).rejects.toThrow(/bo/);
    await expect(j.record('d9'.repeat(32), attempt('01'.repeat(32), 5n, 1n))).rejects.toThrow(/different vault/);
    expect(await store.versions(VAULT)).toHaveLength(1);
  });
});

describe('one note is one note however its hex is written', () => {
  it('a note or a step written in capitals in one version and in small letters in another is read as one', async () => {
    const a = signer('ada');
    const deposits = new MemorySealedPoolStore();
    const payments = new MemorySealedPoolStore();
    const small = { nonce: 'ab'.repeat(32), token: GBP, value: 70n };
    const capitals = { nonce: 'AB'.repeat(32), token: GBP.toUpperCase(), value: 70n };
    await deposits.put(
      VAULT,
      sealPool(VAULT, { notes: [{ ...capitals, attemptedAt: 't' }] }, [a.who], 1, 'deposit-journal')
    );
    await deposits.put(
      VAULT,
      sealPool(
        VAULT,
        {
          notes: [
            { ...capitals, attemptedAt: 't' },
            { ...small, attemptedAt: 't' }
          ]
        },
        [a.who],
        2,
        'deposit-journal'
      )
    );
    await payments.put(
      VAULT,
      sealPool(
        VAULT,
        { attempts: [{ spent: capitals, step: 'payment', amount: 20n, attemptedAt: 't' }] },
        [a.who],
        1,
        'payment-journal'
      )
    );
    await payments.put(
      VAULT,
      sealPool(
        VAULT,
        { attempts: [{ spent: small, step: 'payment', amount: 20n, attemptedAt: 't' }] },
        [a.who],
        2,
        'payment-journal'
      )
    );
    const read = attemptsFromJournalVersions({
      deposits: await deposits.versions(VAULT),
      payments: await payments.versions(VAULT),
      opener: { id: 'ada', wrappingSecret: a.secret }
    });
    /* RED WHEN: one deposit written in two cases is read as two coins, so a rebuild counts the money twice. */
    expect(read.deposits).toHaveLength(1);
    /* RED WHEN: one payment attempt written in two cases is read as two attempts. */
    expect(read.payments).toHaveLength(1);
    expect(noteKey(capitals)).toBe(noteKey(small));
  });

  it('a filed line marked as a merge keys as a merge, and any other step as a payment', () => {
    const n = { nonce: '0c'.repeat(32), token: GBP, value: 9n };
    /* RED WHEN: a merge line and a payment line of the same notes and amount are taken for the same attempt. */
    expect(attemptKey(stepOfLine({ spent: n, step: 'merge', amount: 0n }))).not.toBe(
      attemptKey(stepOfLine({ spent: n, step: 'payment', amount: 0n }))
    );
    expect(stepOfLine({ spent: n, further: [], step: 'batch', amount: 3n })).toEqual({ spent: n, amount: 3n });
  });
});
