/**
 * A vault's sealed records on a real Postgres: one writer per version across two connections, durable commits, rows
 * never changed, a row not as written refused.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NETWORK } from 'midnight-identity/network';
import postgres, { type Sql, type TransactionSql } from 'postgres';
import type { Hex } from 'vaults-core/core/crypto.js';
import { newSigningKeypair, newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { recordKeyOf, signManifestEntry, vaultRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import { signFiling } from 'vaults-core/midnight/sealed-record-wire.js';
import {
  attemptsFromJournalVersions,
  DepositJournalInStore,
  PaymentJournalInStore
} from 'vaults-core/midnight/vault-journal.js';
import {
  openPool,
  type PoolSigner,
  SealedNotePool,
  type SealedPool,
  sealPool,
  VaultPoolVersionAlreadyFiled
} from 'vaults-core/midnight/vault-pool.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { emptyDatabase, freshDatabase } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { CompanyStore } from './company-store.js';
import { NotEntered } from './company-store/manifest.js';
import { assertCommitsAreDurable, type RecordsQuery, whyCommitsMayNotBeDurable } from './durable-commits.js';
import { PostgresStore } from './postgres-store.js';
import type { CompanyWriteScopeOf } from './scopes.js';
import {
  NOTHING_IS_KEPT_ELSEWHERE,
  openVaultRecords,
  type PostgresVaultRecords,
  refuseVaultsTheOperatorToolsKeep,
  vaultKeyOf,
  VaultRecordUnreadable
} from './vault-records.js';

const MIGRATION = 'db/migrations/0002_vault_sealed_records.sql';
const GBP = '9b'.repeat(32);
/** The setting the durability check reads for the timeline of a server that replicates its log. */
const REPLICATED_LOG = 'neon.timeline_id';
/** How many vaults the one-writer race is run over. */
const ROUNDS = 25;

/** A vault no other test has used, so nothing here depends on what ran before. */
const aVault = (): string => randomBytes(32).toString('hex');

const signers = () => {
  const k = newWrappingKeypair();
  return { list: [{ id: 'ada', wrappingPublicKey: k.publicKey }] as PoolSigner[], secret: k.secret };
};

describe('what makes a commit durable on a server', () => {
  it('accepts a server that flushes its log', () => {
    expect(whyCommitsMayNotBeDurable({ fsync: 'on', neonTimeline: null })).toBeNull();
  });

  it('accepts a server that makes a commit durable by replicating its log, which reports fsync off', () => {
    expect(
      whyCommitsMayNotBeDurable({ fsync: 'off', neonTimeline: '22b046870ee624e560b7e6146796576b' }),
      'RED WHEN: a server measured reporting fsync off, whose configuration defines the timeline of a replicated log, is refused'
    ).toBeNull();
  });

  it('REFUSES a server that neither flushes nor replicates, and names what resolves it', () => {
    const why = whyCommitsMayNotBeDurable({ fsync: 'off', neonTimeline: null });
    expect(why, 'RED WHEN: a store whose acknowledged writes can vanish is accepted').not.toBeNull();
    expect(why).toMatch(/What resolves it: turn fsync on/);
    expect(
      whyCommitsMayNotBeDurable({ fsync: 'off', neonTimeline: '' }),
      'RED WHEN: an empty timeline setting is read as a replicated log'
    ).not.toBeNull();
  });
});

describe('a vault is filed under a hash of its address, never the address', () => {
  it('is 32 bytes, differs per vault, and does not contain the address', () => {
    const a = aVault();
    const b = aVault();
    expect(vaultKeyOf(a)).toHaveLength(32);
    expect(vaultKeyOf(a).equals(vaultKeyOf(b))).toBe(false);
    expect(vaultKeyOf(a).toString('hex'), 'RED WHEN: the key is the address').not.toContain(a.slice(0, 16));
    expect(vaultKeyOf(a).equals(vaultKeyOf(a))).toBe(true);
  });
});

describe('a vault the operator tools keep in files is not given a second record here', () => {
  const stateWith = (registry: unknown, name = `${NETWORK}-vaults.json`): string => {
    const d = mkdtempSync(join(tmpdir(), 'vault-records-state-'));
    writeFileSync(join(d, name), typeof registry === 'string' ? registry : JSON.stringify(registry));
    return d;
  };
  const registryNaming = (address: string) => ({
    network: NETWORK,
    savedAt: '2026-09-16T00:00:00.000Z',
    vaults: {
      'payroll-test-9': {
        name: 'payroll-test-9',
        contractAddress: address,
        accountAddress: '00'.repeat(32),
        deployedAt: '2026-09-16T00:00:00.000Z',
        circuits: [],
        maintenanceAuthority: { kind: 'single-key', committeeSize: 1, threshold: 1 },
        adopted: true,
        deployTx: null
      }
    }
  });

  it('REFUSES the first version of a vault a registry in the state folder names, without printing the address', () => {
    const v = aVault();
    const why = refuseVaultsTheOperatorToolsKeep(stateWith(registryNaming(v)))(v);
    expect(why, 'RED WHEN: a vault the doors keep in files gets a second record in the database').not.toBeNull();
    expect(why).toContain('payroll-test-9');
    expect(why).not.toContain(v);
  });

  it('lets through a vault no registry names, and a machine with no state folder', () => {
    expect(refuseVaultsTheOperatorToolsKeep(stateWith(registryNaming(aVault())))(aVault())).toBeNull();
    expect(
      refuseVaultsTheOperatorToolsKeep(join(tmpdir(), `absent-${randomBytes(4).toString('hex')}`))(aVault())
    ).toBeNull();
  });

  it('REFUSES when a registry cannot be read, because an unreadable registry may name the vault', () => {
    expect(
      refuseVaultsTheOperatorToolsKeep(stateWith('{ not json'))(aVault()),
      'RED WHEN: an unreadable registry is treated as one naming nothing'
    ).toMatch(/could not be read/);
  });
});

/** `sql` with its transactions begun by `begin` in place of its own: a connection or pooler that changes them. */
const withBegin = (
  sql: Sql,
  begin: (mode: string, fn: (tx: TransactionSql) => Promise<unknown>) => Promise<unknown>
): Sql =>
  new Proxy(sql, { get: (target, name, receiver) => (name === 'begin' ? begin : Reflect.get(target, name, receiver)) });

describe('against a real database', () => {
  const COMPANY = 'c1';
  let sql: Sql;
  let owner: Sql;
  let second: Sql;
  let records: PostgresVaultRecords;
  let store: PostgresStore;
  let scope: CompanyWriteScopeOf;
  let kept: ReturnType<PostgresVaultRecords['under']>;

  beforeEach(async () => {
    const db = await freshDatabase();
    sql = db.sql;
    owner = db.owner;
    second = postgres(db.url, {
      onnotice: () => {
        /* A server's notices are not what these tests read. */
      }
    });
    store = await PostgresStore.open(sql);
    scope = await aCompanyMade(store, aSealedAccount(COMPANY, ['ada']));
    records = await openVaultRecords(sql, { refuseToCreate: NOTHING_IS_KEPT_ELSEWHERE });
    kept = records.under(scope);
  });
  afterEach(async () => {
    await second.end({ timeout: 2 });
  });

  /** A vault no other test has used, kept for the test's company as a deployed vault is. */
  const keptVault = async (): Promise<string> => {
    const v = aVault();
    const vault = {
      accountId: COMPANY,
      vault: v as Hex,
      recordedAt: 'now'
    };
    await store.at(scope).write((ops) => ops.putCompanyVault(vault, 0));
    return v;
  };

  it('the migration applies twice, as a migration runner re-run would', async () => {
    const { owner: empty } = await emptyDatabase();
    await empty.unsafe(readFileSync(MIGRATION, 'utf8'));
    await expect(empty.unsafe(readFileSync(MIGRATION, 'utf8'))).resolves.toBeDefined();
  });

  it('this server passes the durability check', async () => {
    await expect(assertCommitsAreDurable(sql)).resolves.toBeUndefined();
  });

  it("A REPLICATED LOG A CONNECTION CLAIMS IS NOT BELIEVED: only a timeline the server's own configuration defines", async () => {
    /*
     * Where the server's configuration defines the timeline, no connection can set it: the server refuses, so there is
     * no claim to make and nothing more to check. Everywhere else a connection can invent one.
     */
    const [defined] =
      await sql`SELECT count(*)::int AS n FROM pg_settings WHERE name = ${REPLICATED_LOG} AND context = 'postmaster'`;
    if (defined!.n > 0) {
      await expect(
        sql.begin((tx) => tx.unsafe(`SET LOCAL ${REPLICATED_LOG} = 'invented'`)),
        "RED WHEN: a connection can set the timeline its server's configuration defines"
      ).rejects.toThrow();
      return;
    }
    /* The wrapper makes this server read as one that does not flush, inside a transaction that invents a timeline. */
    await sql.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ${REPLICATED_LOG} = 'invented'`);
      const [seen] = await tx`SELECT current_setting(${REPLICATED_LOG}, true) AS t`;
      expect(seen!.t, 'the fixture did not take: the connection has no invented timeline').toBe('invented');
      const readsAsNotFlushing: RecordsQuery = (strings, ...values) => {
        const swapped = strings.map((s) => s.replace("current_setting('fsync')", "'off'::text"));
        return tx(Object.assign(swapped, { raw: swapped }), ...values);
      };
      await expect(
        assertCommitsAreDurable(readsAsNotFlushing),
        'RED WHEN: any connection can make a server that does not flush pass the durability check by setting one name'
      ).rejects.toThrow(/fsync off/);
    });
  });

  it('A VAULT HAS ONE SPELLING: capitals or a 0x are refused by every read and write, and nothing is filed', async () => {
    const v = await keptVault();
    const s = signers();
    const pool = kept.of('pool');
    for (const other of [v.toUpperCase(), `0x${v}`]) {
      await expect(
        pool.get(other),
        'RED WHEN: a second spelling reads as a vault with no record, which invites a second first version'
      ).rejects.toThrow(/64 lower-case hex/);
      await expect(pool.versions(other)).rejects.toThrow(/64 lower-case hex/);
      const refused = await pool.put(other, sealPool(other, { notes: [] }, s.list, 1)).then(
        () => null,
        (e: Error) => e
      );
      expect(refused?.message, 'RED WHEN: a second spelling is filed as a second series').toMatch(/64 lower-case hex/);
      expect(refused?.message, 'RED WHEN: the refusal prints the address').not.toContain(v);
    }
    expect(await pool.get(v)).toBeNull();
    expect(() => vaultKeyOf(v.toUpperCase())).toThrow(/64 lower-case hex/);
  });

  it('the store is only ever opened through the durability check, typed or not', () => {
    expect(
      () => Reflect.construct(CompanyStore, [sql, 5_000]),
      'RED WHEN: the store can be constructed without the durability check having been asked'
    ).toThrow(/CompanyStore\.open/);
    expect(
      () => Reflect.construct(CompanyStore, [Symbol('opened after the durability check'), sql, 5_000]),
      'RED WHEN: a token anyone can make opens the store'
    ).toThrow(/CompanyStore\.open/);
  });

  it('answers null for a record never filed, files version 1, and reads it back whole', async () => {
    const v = await keptVault();
    const s = signers();
    const pool = kept.of('pool');
    expect(await pool.get(v), 'RED WHEN: an absent record reads as something').toBeNull();
    expect(await pool.versions(v)).toEqual([]);
    const rec = sealPool(v, { notes: [{ nonce: '11'.repeat(32), token: GBP, value: 700n }] }, s.list, 1);
    await pool.put(v, rec);
    const back = await pool.get(v);
    expect(back).toEqual(JSON.parse(JSON.stringify(rec)));
    expect(openPool(back!, 'ada', s.secret).notes[0]!.value).toBe(700n);
    expect((await pool.versions(v)).map((x) => x.version)).toEqual([1]);
  });

  it('FILES A VERSION AND ITS ENTRY IN ONE WRITE: BOTH, OR NEITHER, AND THE SAME ONE SENT AGAIN IS ONE FILING', async () => {
    const v = await keptVault();
    const seat = newSigningKeypair();
    const signed = (n: number) =>
      signFiling('payment-journal', sealPool(v, { attempts: [] }, signers().list, n, 'payment-journal'), seat.secret);
    const entryOf = (rec: SealedPool) =>
      signManifestEntry(COMPANY, vaultRecordEntry('payment-journal', rec), seat.secret);
    const file = (rec: SealedPool, entry = entryOf(rec)) => kept.file('payment-journal', v, rec, [entry]);
    const newestEntered = () =>
      store.at(scope).read((r) => r.newestEnteredOf([recordKeyOf({ store: 'vault', kind: 'payment-journal', id: v })]));
    const versions = async () => (await kept.of('payment-journal').versions(v)).map((x) => x.version);
    const one = signed(1);
    await owner`ALTER TABLE manifest_entries ADD CONSTRAINT nothing_enters CHECK (false) NOT VALID`;
    /* RED WHEN: the version stays filed though its entry was not written, which stops every payment of its vault. */
    await expect(file(one)).rejects.toThrow();
    expect([await versions(), await newestEntered()]).toEqual([[], [0]]);
    await owner`ALTER TABLE manifest_entries DROP CONSTRAINT nothing_enters`;
    await file(one);
    await file(one);
    /* RED WHEN: the same version with the same entry is refused as taken once it is filed, or is filed twice. */
    expect([await versions(), await newestEntered()]).toEqual([[1], [1]]);
    /* RED WHEN: another version under a number already filed is taken for the one filed. */
    await expect(file(signed(1))).rejects.toBeInstanceOf(VaultPoolVersionAlreadyFiled);
    const two = signed(2);
    await store.at(scope).write((ops) => ops.enterInManifest([{ ...entryOf(two), version: 9 }]));
    /* RED WHEN: a version whose entry the records have passed is kept, and named by nothing. */
    await expect(file(two)).rejects.toBeInstanceOf(NotEntered);
    expect(await versions()).toEqual([1]);
  });

  it('the three records of one vault are three series, and two vaults never see each other', async () => {
    const v = await keptVault();
    const w = await keptVault();
    const s = signers();
    await kept.of('pool').put(v, sealPool(v, { notes: [] }, s.list, 1));
    await kept.of('payment-journal').put(v, sealPool(v, { notes: [] }, s.list, 1));
    expect(
      await kept.of('deposit-journal').get(v),
      'RED WHEN: a record is looked up without its kind, so a journal reads as the pool'
    ).toBeNull();
    expect(await kept.of('pool').get(w), "RED WHEN: one vault reads another's pool").toBeNull();
  });

  it("READS MANY RECORDS OF A COMPANY'S VAULTS IN ONE READ, EACH AS ITS OWN READ ANSWERS IT, AND NONE OF ANOTHER COMPANY'S", async () => {
    // RED WHEN: a record in the list is answered other than as its own read answers it, out of order, or across companies.
    const v = await keptVault();
    const w = await keptVault();
    const s = signers();
    for (const n of [1, 2]) await kept.of('pool').put(v, sealPool(v, { notes: [] }, s.list, n));
    await kept.of('deposit-journal').put(w, sealPool(w, { notes: [] }, s.list, 1));
    await kept.of('pool').put(w, sealPool(w, { notes: [] }, s.list, 1));
    const each = await kept.readEach([
      { vault: w, record: 'deposit-journal', every: false },
      { vault: v, record: 'pool', every: true },
      { vault: v, record: 'nonce-secret', every: false },
      { vault: v, record: 'pool', every: false },
      { vault: w, record: 'pool', every: false }
    ]);
    expect(each).toEqual([
      [{ version: 1, sealed: await kept.of('deposit-journal').get(w) }],
      await kept.of('pool').versions(v),
      [],
      [{ version: 2, sealed: await kept.of('pool').get(v) }],
      [{ version: 1, sealed: await kept.of('pool').get(w) }]
    ]);
    const c2 = await aCompanyMade(store, aSealedAccount('c2', ['ada']));
    expect(await records.under(c2).readEach([{ vault: v, record: 'pool', every: true }])).toEqual([[]]);
  });

  it('ONE WRITER PER VERSION, across two connections: of two writers filing the same version, exactly one is filed and the other is told by name', async () => {
    const s = signers();
    const a = (await openVaultRecords(sql, { refuseToCreate: NOTHING_IS_KEPT_ELSEWHERE })).under(scope).of('pool');
    const b = (await openVaultRecords(second, { refuseToCreate: NOTHING_IS_KEPT_ELSEWHERE })).under(scope).of('pool');
    let lost = 0;
    /*
     * Every round is its own vault and runs beside the others, so the time this takes is a few round trips to the
     * server, wherever it is, not twenty-five in a row; within a round the two writers still race for one version.
     */
    await Promise.all(
      Array.from({ length: ROUNDS }, async () => {
        const v = await keptVault();
        await a.put(v, sealPool(v, { notes: [] }, s.list, 1));
        const mine = sealPool(v, { notes: [{ nonce: '01'.repeat(32), token: GBP, value: 1n }] }, s.list, 2);
        const theirs = sealPool(v, { notes: [{ nonce: '02'.repeat(32), token: GBP, value: 2n }] }, s.list, 2);
        const outcomes = await Promise.allSettled([a.put(v, mine), b.put(v, theirs)]);
        const won = outcomes.filter((o) => o.status === 'fulfilled');
        const refused = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
        expect(
          won,
          'RED WHEN: both writers are told their version was filed, so one of them was silently discarded'
        ).toHaveLength(1);
        expect(refused[0]!.reason).toBeInstanceOf(VaultPoolVersionAlreadyFiled);
        expect(String(refused[0]!.reason?.message), 'RED WHEN: the refusal prints the vault').not.toContain(v);
        /* What is filed is the winner's record, byte for byte. */
        const winner = outcomes[0]!.status === 'fulfilled' ? mine : theirs;
        expect(await a.get(v)).toEqual(JSON.parse(JSON.stringify(winner)));
        expect((await a.versions(v)).map((x) => x.version)).toEqual([1, 2]);
        lost += 1;
      })
    );
    expect(lost).toBe(ROUNDS);
  });

  it('REFUSES a version already filed and a version past the next one, and files nothing for either', async () => {
    const v = await keptVault();
    const s = signers();
    const pool = kept.of('pool');
    await pool.put(v, sealPool(v, { notes: [] }, s.list, 1));
    await expect(
      pool.put(v, sealPool(v, { notes: [] }, s.list, 1)),
      'RED WHEN: a version already filed is written again'
    ).rejects.toThrow(VaultPoolVersionAlreadyFiled);
    await expect(
      pool.put(v, sealPool(v, { notes: [] }, s.list, 3)),
      'RED WHEN: a version past the next one is filed, leaving a gap the newest read steps over'
    ).rejects.toThrow(/the next one is 2/);
    await expect(pool.put(v, sealPool(v, { notes: [] }, s.list, 2 + 0))).resolves.toBeUndefined();
    expect((await pool.versions(v)).map((x) => x.version)).toEqual([1, 2]);
    await expect(
      kept.of('pool').put(aVault(), sealPool(v, { notes: [] }, s.list, 1)),
      'RED WHEN: a record sealed for one vault is filed under another'
    ).rejects.toThrow(/DIFFERENT vault/);
  });

  it('A WRITE THAT RETURNS IS DURABLE: it commits with synchronous_commit on even where every transaction starts with it off', async () => {
    /* The lax default is set per transaction, not on the database: a pooler's connections predate a database default. */
    const committedWith: string[] = [];
    const laxBegin = (mode: string, fn: (tx: TransactionSql) => Promise<unknown>) =>
      sql.begin(mode, async (tx) => {
        await tx`SET LOCAL synchronous_commit TO off`;
        const done = await fn(tx);
        const [c] = await tx`SELECT current_setting('synchronous_commit') AS s`;
        committedWith.push(String(c?.s));
        return done;
      });
    const lax = withBegin(sql, laxBegin);
    const [d] = await lax.begin('', (tx) => tx`SELECT current_setting('synchronous_commit') AS s`);
    expect(d?.s, 'the fixture did not take: a transaction on this connection does not start with it off').toBe('off');
    committedWith.length = 0;
    const v = await keptVault();
    const s = signers();
    await expect(
      (await openVaultRecords(lax, { refuseToCreate: NOTHING_IS_KEPT_ELSEWHERE }))
        .under(scope)
        .of('payment-journal')
        .put(v, sealPool(v, { notes: [] }, s.list, 1)),
      'RED WHEN: the write stops setting synchronous_commit for its own transaction, and is refused for committing laxly'
    ).resolves.toBeUndefined();
    expect(committedWith, 'RED WHEN: the write commits with synchronous_commit off').toEqual(['on']);
    expect(await kept.of('payment-journal').get(v)).not.toBeNull();
  });

  it('A WRITE THAT WOULD COMMIT LAXLY IS ROLLED BACK: a connection that loses the setting files nothing', async () => {
    /* A driver or pooler that swallowed the setting, modelled by dropping that one statement. */
    const dropsTheSetting = withBegin(sql, (mode: string, fn: (tx: TransactionSql) => Promise<unknown>) =>
      sql.begin(mode, async (tx) => {
        await tx`SET LOCAL synchronous_commit TO off`;
        const lossy = new Proxy(tx, {
          apply: (target, self, args: unknown[]) =>
            Array.isArray(args[0]) && args[0].join('').includes("set_config('synchronous_commit'")
              ? (async () => {
                  const answer: unknown = await Reflect.apply(target, self, args);
                  await target`SET LOCAL synchronous_commit TO off`;
                  return answer;
                })()
              : (Reflect.apply(target, self, args) as unknown)
        });
        return fn(lossy);
      })
    );
    const v = await keptVault();
    const s = signers();
    await expect(
      (await openVaultRecords(dropsTheSetting, { refuseToCreate: NOTHING_IS_KEPT_ELSEWHERE }))
        .under(scope)
        .of('pool')
        .put(v, sealPool(v, { notes: [] }, s.list, 1)),
      'RED WHEN: a write is accepted without checking the mode it committed under'
    ).rejects.toThrow(/rolled back and nothing is filed/);
    expect(await kept.of('pool').get(v), 'RED WHEN: the lax write is filed anyway').toBeNull();
  });

  it('NOTHING FILED IS CHANGED OR REMOVED: the table refuses an update, a delete and a truncate', async () => {
    const v = await keptVault();
    const s = signers();
    await kept.of('pool').put(v, sealPool(v, { notes: [] }, s.list, 1));
    const key = vaultKeyOf(v);
    await expect(
      owner`UPDATE vault_sealed_records SET body = '{}' WHERE vault_key = ${key}`,
      'RED WHEN: a filed version can be rewritten'
    ).rejects.toThrow(/never changed or removed/);
    await expect(
      owner`DELETE FROM vault_sealed_records WHERE vault_key = ${key}`,
      'RED WHEN: a filed version can be deleted'
    ).rejects.toThrow(/never changed or removed/);
    await expect(
      owner`TRUNCATE vault_sealed_records`,
      'RED WHEN: every filed version can be removed at once'
    ).rejects.toThrow(/never changed or removed/);
    expect(await kept.of('pool').versions(v)).toHaveLength(1);
  });

  it('A ROW THAT IS NOT WHAT WAS WRITTEN IS REFUSED, NEVER READ AS EMPTY', async () => {
    const s = signers();
    const tampered = await keptVault();
    const good = JSON.stringify(sealPool(tampered, { notes: [] }, s.list, 1));
    await owner`INSERT INTO vault_sealed_records (company, position, vault_key, record, version, body, digest)
      VALUES (${COMPANY}, 1, ${vaultKeyOf(tampered)}, 'pool', 1, ${good.replace('"version":1', '"version":1 ')},
              ${Buffer.alloc(32)})`;
    await expect(
      kept.of('pool').get(tampered),
      'RED WHEN: a row whose body does not match its digest is opened'
    ).rejects.toThrow(VaultRecordUnreadable);
    await expect(kept.of('pool').versions(tampered)).rejects.toThrow(/does not match the digest/);

    const renumbered = await keptVault();
    const body = JSON.stringify(sealPool(renumbered, { notes: [] }, s.list, 1));
    const { createHash } = await import('node:crypto');
    await owner`INSERT INTO vault_sealed_records (company, position, vault_key, record, version, body, digest)
      VALUES (${COMPANY}, 1, ${vaultKeyOf(renumbered)}, 'pool', 1, ${body}, ${createHash('sha256').update(body).digest()})`;
    await owner`INSERT INTO vault_sealed_records (company, position, vault_key, record, version, body, digest)
      VALUES (${COMPANY}, 2, ${vaultKeyOf(renumbered)}, 'pool', 2, ${body}, ${createHash('sha256').update(body).digest()})`;
    await expect(
      kept.of('pool').get(renumbered),
      'RED WHEN: a row filed as version 2 whose record says version 1 is trusted'
    ).rejects.toThrow(/one fact/);
  });

  it("THE VAULT'S ADDRESS IS IN NO COLUMN BUT THE SEALED BODY", async () => {
    const v = await keptVault();
    const s = signers();
    await kept.of('pool').put(v, sealPool(v, { notes: [] }, s.list, 1));
    const [row] = await owner`
      SELECT encode(vault_key, 'hex') AS k, record, version::text AS n, encode(digest, 'hex') AS d
      FROM vault_sealed_records WHERE vault_key = ${vaultKeyOf(v)}`;
    expect(Object.values(row!).join(' '), 'RED WHEN: the address is stored as a key').not.toContain(v);
  });

  it('THE READ IS AN INDEX LOOKUP, NOT A SCAN: the newest version is served by the primary key', async () => {
    const v = await keptVault();
    const plan = await sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      return tx`EXPLAIN SELECT version, body, digest FROM vault_sealed_records
        WHERE company = ${COMPANY} AND vault_key = ${vaultKeyOf(v)} AND record = 'pool' ORDER BY version DESC LIMIT 1`;
    });
    const text = plan.map((r) => String(r['QUERY PLAN'])).join('\n');
    expect(text, "RED WHEN: nothing indexes a vault's record by version").toMatch(
      /Index (Only )?Scan Backward using vault_sealed_records_pkey/
    );
  });

  it('REFUSES the first version when told the vault is kept elsewhere, and files nothing', async () => {
    const v = await keptVault();
    const s = signers();
    const guarded = await openVaultRecords(sql, { refuseToCreate: () => 'kept by the operator tools' });
    await expect(
      guarded
        .under(scope)
        .of('pool')
        .put(v, sealPool(v, { notes: [] }, s.list, 1))
    ).rejects.toThrow(/operator tools/);
    expect(await guarded.under(scope).of('pool').get(v)).toBeNull();
  });

  it('THE POOL AND BOTH JOURNALS, THROUGH THE CLASSES A LEDGER IS HANDED', async () => {
    const v = await keptVault();
    const s = signers();
    const me = { signerId: 'ada', wrappingSecret: s.secret };
    const pool = new SealedNotePool(kept.of('pool'), me, async () => s.list);
    await pool.create(v, { notes: [] });
    const first = await pool.load(v);
    await pool.save(v, { notes: [{ nonce: '33'.repeat(32), token: GBP, value: 900n }] }, first.readAt);
    const saved = await pool.load(v);
    expect(saved.readAt.version).toBe(2);
    await expect(
      pool.save(v, { notes: [] }, first.readAt),
      'RED WHEN: a write built on a stale read lands'
    ).rejects.toThrow(/at version 2 now/);

    const opener = { id: 'ada', wrappingSecret: s.secret };
    const payments = new PaymentJournalInStore(kept.of('payment-journal'), v, opener, async () => s.list);
    const deposits = new DepositJournalInStore(kept.of('deposit-journal'), v, opener, async () => s.list);
    const filedLine = await deposits.file(v, { nonce: '5a'.repeat(32), token: GBP, value: 900n }, 'now');
    await payments.record(v, {
      spent: { nonce: '33'.repeat(32), token: GBP, value: 900n },
      amount: 250n,
      attemptedAt: 'now'
    });
    await payments.record(v, {
      spent: { nonce: '33'.repeat(32), token: GBP, value: 900n },
      amount: 250n,
      attemptedAt: 'again'
    });
    const read = attemptsFromJournalVersions({ payments: await kept.of('payment-journal').versions(v), opener });
    expect(read.versionsRead).toBe(2);
    const lines = (await deposits.open()).attempts;
    expect(lines.map(({ nonce, token, value }) => ({ nonce, token, value }))).toEqual([filedLine.coin]);
    expect(read.payments).toEqual([{ spent: { nonce: '33'.repeat(32), token: GBP, value: 900n }, amount: 250n }]);
  });
});
