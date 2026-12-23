import { randomBytes } from 'node:crypto';

import type { Sql, TransactionSql } from 'postgres';
import type { Hex } from 'vaults-core/core/crypto.js';
import { newWrappingKeypair } from 'vaults-core/core/crypto.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import {
  type PoolSigner,
  sealPool,
  VaultPoolVersionAlreadyFiled,
  VaultRecordRefused
} from 'vaults-core/midnight/vault-pool.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { describe, expect, it } from 'vitest';

import { freshDatabase } from '../../testing/fresh-store.js';
import { aCompanyMade } from '../../testing/scopes-through-their-checks.js';
import { CompanyStore } from '../company-store.js';
import { PostgresStore } from '../postgres-store.js';
import { makeCompany } from '../scopes.js';
import { NOTHING_IS_KEPT_ELSEWHERE, openCompanyRecords, openVaultRecords } from '../vault-records.js';

const aRecord = (company: string, version: number, id = 'state-a'): SealedCompanyRecord => ({
  company,
  kind: 'state',
  id,
  version,
  keyEpoch: 0,
  wrapped: [],
  sealed: { iv: 'dd'.repeat(12), tag: '', body: 'ee'.repeat(16) }
});

/** `sql` whose filing into `table` is replaced by a write another unique rule refuses (a second head row for c1). */
const meetingAnotherRule = (sql: Sql, table: string): Sql =>
  new Proxy(sql, {
    get: (target, name, receiver) =>
      name === 'begin'
        ? (mode: string, fn: (tx: TransactionSql) => Promise<unknown>) =>
            target.begin(mode, (tx) =>
              fn(
                new Proxy(tx, {
                  apply: (t, self, args: unknown[]) =>
                    Array.isArray(args[0]) && args[0].join('').includes(`INSERT INTO ${table}`)
                      ? t`INSERT INTO companies (company) VALUES ('c1')`
                      : (Reflect.apply(t, self, args) as unknown)
                })
              )
            )
        : (Reflect.get(target, name, receiver) as unknown)
  });

const withCompanies = async () => {
  const db = await freshDatabase();
  const store = await CompanyStore.open(db.sql);
  const c1 = (await makeCompany(store, 'c1', async () => undefined)).scope;
  const c2 = (await makeCompany(store, 'c2', async () => undefined)).scope;
  await db.owner`UPDATE companies SET position = 0`;
  return { ...db, store, c1, c2 };
};

describe("a company's sealed records are filed in its scope, stamped with the position the write took", () => {
  it('files each version once, in order, and stamps the head-row position', async () => {
    const { sql, owner, store, c1 } = await withCompanies();
    const records = (await openCompanyRecords(sql)).under(c1);
    await store.writeIn(c1, async () => 'an earlier write');
    await records.put(aRecord('c1', 1));
    await records.put(aRecord('c1', 2));
    await expect(records.put(aRecord('c1', 2))).rejects.toBeInstanceOf(VaultPoolVersionAlreadyFiled);
    await expect(records.put(aRecord('c1', 4))).rejects.toThrow();
    expect((await records.get('state', 'state-a'))?.version).toBe(2);
    expect((await records.versions('state', 'state-a')).map((r) => r.version)).toEqual([1, 2]);
    const rows = await owner<
      { version: number; position: string }[]
    >`SELECT version, position FROM company_sealed_records ORDER BY version`;
    expect(rows.map((r) => [r.version, Number(r.position)])).toEqual([
      [1, 2],
      [2, 3]
    ]);
  });

  it('refuses a record for a company the service does not keep', async () => {
    const { sql, owner, store } = await withCompanies();
    const { scope } = await makeCompany(store, 'nobody', async () => undefined);
    await owner`DELETE FROM companies WHERE company = 'nobody'`;
    const records = (await openCompanyRecords(sql)).under(scope);
    await expect(records.put(aRecord('nobody', 1))).rejects.toBeInstanceOf(VaultRecordRefused);
  });

  it("reads one company's records in its own scope, never another's", async () => {
    const { sql, c1, c2 } = await withCompanies();
    const records = await openCompanyRecords(sql);
    await records.under(c1).put(aRecord('c1', 1));
    expect(await records.under(c2).get('state', 'state-a')).toBeNull();
  });
  it("keeps a person id apart in each company, and refuses a company's second first version by its own key", async () => {
    // RED WHEN: a person id is held apart from its company, or one company files a person's first version twice.
    const { sql, c1, c2 } = await withCompanies();
    const records = await openCompanyRecords(sql);
    const person = (company: string): SealedCompanyRecord => ({
      ...aRecord(company, 1, 'emp_1'),
      kind: 'person',
      facts: { status: 'active' }
    });
    await records.under(c1).put(person('c1'));
    await records.under(c2).put(person('c2'));
    expect((await records.under(c2).get('person', 'emp_1'))?.company).toBe('c2');
    await expect(records.under(c1).put(person('c1'))).rejects.toBeInstanceOf(VaultPoolVersionAlreadyFiled);
  });

  it('ANSWERS ONLY THE VERSION KEY AS A VERSION TAKEN, NEVER ANOTHER UNIQUE RULE A FILING MEETS', async () => {
    // RED WHEN: a filing refused by any unique rule but its own version key is answered as that version already filed.
    const { sql, c1 } = await withCompanies();
    const refused = await (
      await openCompanyRecords(meetingAnotherRule(sql, 'company_sealed_records'))
    )
      .under(c1)
      .put(aRecord('c1', 1))
      .catch((e: unknown) => e);
    expect(refused).not.toBeInstanceOf(VaultPoolVersionAlreadyFiled);
    expect(String(refused)).toMatch(/not confirmed filed/);
  });
});

describe("a vault's sealed records are filed in the scope of the company that owns the vault", () => {
  const signers = (): PoolSigner[] => [{ id: 'ada', wrappingPublicKey: newWrappingKeypair().publicKey } as PoolSigner];

  it('ANSWERS ONLY THE VERSION KEY AS A VAULT VERSION TAKEN, NEVER ANOTHER UNIQUE RULE A FILING MEETS', async () => {
    // RED WHEN: a vault filing refused by any unique rule but its own version key is answered as that version already filed.
    const { sql } = await freshDatabase();
    const store = await PostgresStore.open(sql);
    const c1 = await aCompanyMade(store, aSealedAccount('c1', ['ada']));
    const v = randomBytes(32).toString('hex');
    const vault = {
      accountId: 'c1',
      vault: v as Hex,
      deployedAt: 'now',
      deployRef: 'tx',
      intended: { committee: [], threshold: 1 }
    };
    await store.at(c1).write((ops) => ops.putCompanyVault(vault, 0));
    const records = await openVaultRecords(meetingAnotherRule(sql, 'vault_sealed_records'), {
      refuseToCreate: NOTHING_IS_KEPT_ELSEWHERE
    });
    const refused = await records
      .under(c1)
      .of('pool')
      .put(v, sealPool(v, { notes: [] }, signers(), 1))
      .catch((e: unknown) => e);
    expect(refused).not.toBeInstanceOf(VaultPoolVersionAlreadyFiled);
  });

  it('files under the company that keeps the vault with the position, and refuses a vault the company does not keep', async () => {
    const { sql, owner } = await freshDatabase();
    const store = await PostgresStore.open(sql);
    const c2 = await aCompanyMade(store, aSealedAccount('c2', ['ada']));
    const v = randomBytes(32).toString('hex');
    const records = (await openVaultRecords(sql, { refuseToCreate: NOTHING_IS_KEPT_ELSEWHERE })).under(c2).of('pool');
    const list = signers();
    await expect(records.put(v, sealPool(v, { notes: [] }, list, 1))).rejects.toThrow(/not one this company keeps/);
    expect(await records.get(v)).toBeNull();
    const vault = {
      accountId: 'c2',
      vault: v as Hex,
      deployedAt: 'now',
      deployRef: 'tx',
      intended: { committee: [], threshold: 1 }
    };
    await store.at(c2).write((ops) => ops.putCompanyVault(vault, 0));
    const [head] = await owner<{ position: string }[]>`SELECT position FROM companies WHERE company = 'c2'`;
    await records.put(v, sealPool(v, { notes: [] }, list, 1));
    await records.put(v, sealPool(v, { notes: [] }, list, 2));
    await expect(records.put(v, sealPool(v, { notes: [] }, list, 2))).rejects.toBeInstanceOf(
      VaultPoolVersionAlreadyFiled
    );
    expect((await records.versions(v)).map((x) => x.version)).toEqual([1, 2]);
    const rows = await owner<
      { company: string; position: string }[]
    >`SELECT company, position FROM vault_sealed_records ORDER BY version`;
    const before = Number(head!.position);
    expect(rows.map((r) => [r.company, Number(r.position)])).toEqual([
      ['c2', before + 1],
      ['c2', before + 2]
    ]);
  });
});
