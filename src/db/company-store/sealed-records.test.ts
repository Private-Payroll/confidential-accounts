import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { newWrappingKeypair } from '../../core/crypto.js';
import { CompanyRecordIdTaken, type SealedCompanyRecord } from '../../midnight/sealed-record-wire.js';
import {
  type PoolSigner,
  sealPool,
  VaultPoolVersionAlreadyFiled,
  VaultRecordRefused
} from '../../midnight/vault-pool.js';
import { freshDatabase } from '../../testing/fresh-store.js';
import { CompanyStore } from '../company-store.js';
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

const withCompanies = async () => {
  const db = await freshDatabase();
  const store = await CompanyStore.open(db.sql);
  await db.sql`INSERT INTO companies (company) VALUES (${'c1'})`;
  await db.sql`INSERT INTO companies (company) VALUES (${'c2'})`;
  return { ...db, store };
};

describe("a company's sealed records are filed in its scope, stamped with the position the write took", () => {
  it('files each version once, in order, and stamps the head-row position', async () => {
    const { sql, store } = await withCompanies();
    const records = await openCompanyRecords(sql);
    await store.inCompany('c1', async () => 'an earlier write');
    await records.put(aRecord('c1', 1));
    await records.put(aRecord('c1', 2));
    await expect(records.put(aRecord('c1', 2))).rejects.toBeInstanceOf(VaultPoolVersionAlreadyFiled);
    await expect(records.put(aRecord('c1', 4))).rejects.toThrow();
    expect((await records.get('c1', 'state', 'state-a'))?.version).toBe(2);
    expect((await records.versions('c1', 'state', 'state-a')).map((r) => r.version)).toEqual([1, 2]);
    const rows = await sql<
      { version: number; position: string }[]
    >`SELECT version, position FROM company_sealed_records ORDER BY version`;
    expect(rows.map((r) => [r.version, Number(r.position)])).toEqual([
      [1, 2],
      [2, 3]
    ]);
  });

  it('refuses a record for a company the service does not keep', async () => {
    const { sql } = await withCompanies();
    const records = await openCompanyRecords(sql);
    await expect(records.put(aRecord('nobody', 1))).rejects.toBeInstanceOf(VaultRecordRefused);
  });

  it("reads one company's records in its own scope, never another's", async () => {
    const { sql } = await withCompanies();
    const records = await openCompanyRecords(sql);
    await records.put(aRecord('c1', 1));
    expect(await records.get('c2', 'state', 'state-a')).toBeNull();
  });
  it('names a person another company holds, by a lookup made outside the filing company', async () => {
    // RED WHEN: a person on one company's payroll is filed by another, or refused without saying the id is taken.
    const { sql } = await withCompanies();
    const records = await openCompanyRecords(sql);
    const person = (company: string): SealedCompanyRecord => ({
      ...aRecord(company, 1, 'emp_1'),
      kind: 'person',
      facts: { status: 'active' }
    });
    await records.put(person('c1'));
    await expect(records.put(person('c2'))).rejects.toBeInstanceOf(CompanyRecordIdTaken);
  });
});

describe("a vault's sealed records are filed in the scope of the company that owns the vault", () => {
  const signers = (): PoolSigner[] => [{ id: 'ada', wrappingPublicKey: newWrappingKeypair().publicKey } as PoolSigner];

  it('files under the owning company with the position, and refuses a vault no company holds', async () => {
    const { sql } = await withCompanies();
    const v = randomBytes(32).toString('hex');
    const records = (await openVaultRecords(sql, { refuseToCreate: NOTHING_IS_KEPT_ELSEWHERE })).of('pool');
    const list = signers();
    await expect(records.put(v, sealPool(v, { notes: [] }, list, 1))).rejects.toThrow(
      /not one the service keeps for any company/
    );
    expect(await records.get(v)).toBeNull();
    await sql`INSERT INTO company_addresses (address, company, kind) VALUES (${v}, 'c2', 'vault')`;
    await records.put(v, sealPool(v, { notes: [] }, list, 1));
    await records.put(v, sealPool(v, { notes: [] }, list, 2));
    await expect(records.put(v, sealPool(v, { notes: [] }, list, 2))).rejects.toBeInstanceOf(
      VaultPoolVersionAlreadyFiled
    );
    expect((await records.versions(v)).map((x) => x.version)).toEqual([1, 2]);
    const rows = await sql<
      { company: string; position: string }[]
    >`SELECT company, position FROM vault_sealed_records ORDER BY version`;
    expect(rows.map((r) => [r.company, Number(r.position)])).toEqual([
      ['c2', 1],
      ['c2', 2]
    ]);
  });
});
