/** Every statement that reads or files a company's and its vaults' sealed records, one writer per version, in order. */
import type { Sql } from 'postgres';
import { z } from 'zod';

import type { CompanyRecordAsked, CompanyRecordKind, SealedCompanyRecord } from '../../midnight/sealed-record-wire.js';
import { assertTheNextVersion, VaultPoolVersionAlreadyFiled } from '../../midnight/vault-pool.js';
import type { CompanyScope, CompanyWrite } from '../company-store.js';

/** A refusal this module raised itself, thrown so the transaction rolls back and carried out whole. */
export class OwnRefusal {
  constructor(readonly error: Error) {}
}

export interface FiledRow {
  readonly version: number;
  readonly body: string;
  readonly digest: Uint8Array;
}

export type Which = 'newest' | 'all' | number;

/** A filed row with the record it is a version of. */
export interface RecordRow extends FiledRow {
  readonly kind: string;
  readonly record_id: string;
}

const row = { version: z.number().int().positive(), body: z.string(), digest: z.instanceof(Uint8Array) };
const filedRows = z.array(z.object(row));
const personRows = z.array(z.object({ ...row, record_id: z.string() }));
const companies = z.array(z.object({ company: z.string() }));
const newestRows = z.array(z.object({ v: z.number().nullable() }));

const refuseTheVersion = (id: string, newest: number | null, version: number): never => {
  try {
    assertTheNextVersion(id, newest, version);
  } catch (refusal) {
    if (!(refusal instanceof Error)) throw refusal;
    throw new OwnRefusal(refusal);
  }
  // The newest moved to the one before this while it was being filed.
  throw new OwnRefusal(new VaultPoolVersionAlreadyFiled(id, version));
};

/** The company that owns a vault, read from the address lookup; null when no company holds it. */
export const companyOfVault = async (sql: Sql, vault: string): Promise<string | null> =>
  companies.parse(
    await sql`SELECT company FROM company_addresses WHERE address = ${vault.toLowerCase()} AND kind = 'vault'`
  )[0]?.company ?? null;

/** A vault's rows of one record in its company's scope: the newest, one version, or every version in order. */
export const vaultRows = async (s: CompanyScope, key: Buffer, record: string, which: Which): Promise<FiledRow[]> => {
  const of = s.sql`company = ${s.company} AND vault_key = ${key} AND record = ${record}`;
  return filedRows.parse(
    typeof which === 'number'
      ? await s.sql`SELECT version, body, digest FROM vault_sealed_records WHERE ${of} AND version = ${which}`
      : which === 'newest'
        ? await s.sql`SELECT version, body, digest FROM vault_sealed_records WHERE ${of} ORDER BY version DESC LIMIT 1`
        : await s.sql`SELECT version, body, digest FROM vault_sealed_records WHERE ${of} ORDER BY version ASC`
  );
};

/** A filed vault row with the vault key and record it is a version of. */
export interface VaultRow extends FiledRow {
  readonly vault_key: Uint8Array;
  readonly record: string;
}
const vaultRecordRows = z.array(z.object({ ...row, vault_key: z.instanceof(Uint8Array), record: z.string() }));

/** The rows of the vault records asked, the newest alone and every version as each asks, at most one read for each. */
export const vaultRowsAsked = async (
  s: CompanyScope,
  asked: readonly { readonly key: Buffer; readonly record: string; readonly every: boolean }[]
): Promise<{ readonly newest: VaultRow[]; readonly every: VaultRow[] }> => {
  const read = async (every: boolean): Promise<VaultRow[]> => {
    const of = asked.filter((a) => a.every === every);
    if (of.length === 0) return [];
    const named = s.sql`
      company = ${s.company}
      AND (vault_key, record) IN (
        SELECT decode(k, 'hex'), r FROM unnest(${of.map((a) => a.key.toString('hex'))}::text[], ${of.map((a) => a.record)}::text[]) AS a (k, r))`;
    return vaultRecordRows.parse(
      every
        ? await s.sql`
          SELECT vault_key, record, version, body, digest FROM vault_sealed_records
          WHERE ${named} ORDER BY vault_key, record, version ASC`
        : await s.sql`
          SELECT DISTINCT ON (vault_key, record) vault_key, record, version, body, digest FROM vault_sealed_records
          WHERE ${named} ORDER BY vault_key, record, version DESC`
    );
  };
  return { newest: await read(false), every: await read(true) };
};

/** Files the next version of a vault's record; refused by name when it is not the next one. */
// A setting lost between the driver and the server would make the answer claim a durability the write lacks.
const refuseALaxCommit = (mode: unknown): void => {
  if (mode === 'on') return;
  throw new OwnRefusal(
    new Error(
      `this write would have committed with synchronous_commit ${String(mode)}, so its acknowledgement would not mean it is durable. It is rolled back and nothing is filed.`
    )
  );
};

export const fileVaultRecord = async (
  s: CompanyWrite,
  vault: string,
  key: Buffer,
  record: string,
  version: number,
  body: string,
  digest: Buffer
): Promise<void> => {
  const of = s.sql`company = ${s.company} AND vault_key = ${key} AND record = ${record}`;
  const filed = await s.sql`
    INSERT INTO vault_sealed_records (company, vault_key, record, version, body, digest, position)
    SELECT ${s.company}, ${key}, ${record}, ${version}, ${body}, ${digest}, ${s.position}
    WHERE COALESCE((SELECT max(version) FROM vault_sealed_records WHERE ${of}), 0) = ${version - 1}
    RETURNING version, current_setting('synchronous_commit') AS commit_mode`;
  if (filed.count === 1) return refuseALaxCommit(filed[0]?.commit_mode);
  const [newest] = newestRows.parse(await s.sql`SELECT max(version) AS v FROM vault_sealed_records WHERE ${of}`);
  refuseTheVersion(vault, newest?.v ?? null, version);
};

/** A company's rows of one record: the newest, one version, or every version in order. */
export const companyRows = async (
  s: CompanyScope,
  kind: CompanyRecordKind,
  id: string,
  which: Which
): Promise<FiledRow[]> => {
  const of = s.sql`company = ${s.company} AND kind = ${kind} AND record_id = ${id}`;
  return filedRows.parse(
    typeof which === 'number'
      ? await s.sql`SELECT version, body, digest FROM company_sealed_records WHERE ${of} AND version = ${which}`
      : which === 'newest'
        ? await s.sql`SELECT version, body, digest FROM company_sealed_records WHERE ${of} ORDER BY version DESC LIMIT 1`
        : await s.sql`SELECT version, body, digest FROM company_sealed_records WHERE ${of} ORDER BY version ASC`
  );
};

const recordRows = z.array(z.object({ ...row, kind: z.string(), record_id: z.string() }));

/** The rows of the records asked, the newest alone and every version as each asks, at most one read for each. */
export const companyRowsAsked = async (
  s: CompanyScope,
  asked: readonly CompanyRecordAsked[]
): Promise<{ readonly newest: RecordRow[]; readonly every: RecordRow[] }> => {
  const read = async (every: boolean): Promise<RecordRow[]> => {
    const of = asked.filter((a) => a.every === every);
    if (of.length === 0) return [];
    const named = s.sql`
      company = ${s.company}
      AND (kind, record_id) IN (SELECT * FROM unnest(${of.map((a) => a.kind)}::text[], ${of.map((a) => a.id)}::text[]))`;
    return recordRows.parse(
      every
        ? await s.sql`
          SELECT kind, record_id, version, body, digest FROM company_sealed_records
          WHERE ${named} ORDER BY kind, record_id, version ASC`
        : await s.sql`
          SELECT DISTINCT ON (kind, record_id) kind, record_id, version, body, digest FROM company_sealed_records
          WHERE ${named} ORDER BY kind, record_id, version DESC`
    );
  };
  return { newest: await read(false), every: await read(true) };
};

/** The newest version of each person the company holds. */
export const peopleRows = async (s: CompanyScope): Promise<(FiledRow & { readonly record_id: string })[]> =>
  personRows.parse(
    await s.sql`
    SELECT DISTINCT ON (record_id) record_id, version, body, digest FROM company_sealed_records
    WHERE company = ${s.company} AND kind = 'person'
    ORDER BY record_id ASC, version DESC`
  );

/** The company holding a person, by the person's id alone. */
export const companyOfPerson = async (sql: Sql, id: string): Promise<string | null> =>
  companies.parse(
    await sql`SELECT company FROM company_sealed_records WHERE kind = 'person' AND record_id = ${id} LIMIT 1`
  )[0]?.company ?? null;

/**
 * Files the next version of a company's record; refused by name when it is not the next one.
 * A person another company holds is refused by the database's index, which the caller names outside the scope.
 */
export const fileCompanyRecord = async (
  s: CompanyWrite,
  rec: SealedCompanyRecord,
  body: string,
  digest: Buffer
): Promise<void> => {
  const of = s.sql`company = ${s.company} AND kind = ${rec.kind} AND record_id = ${rec.id}`;
  const filed = await s.sql`
    INSERT INTO company_sealed_records (company, kind, record_id, version, key_epoch, body, digest, position)
    SELECT ${s.company}, ${rec.kind}, ${rec.id}, ${rec.version}, ${rec.keyEpoch}, ${body}, ${digest}, ${s.position}
    WHERE COALESCE((SELECT max(version) FROM company_sealed_records WHERE ${of}), 0) = ${rec.version - 1}
    RETURNING version, current_setting('synchronous_commit') AS commit_mode`;
  if (filed.count === 1) return refuseALaxCommit(filed[0]?.commit_mode);
  const [newest] = newestRows.parse(await s.sql`SELECT max(version) AS v FROM company_sealed_records WHERE ${of}`);
  refuseTheVersion(rec.id, newest?.v ?? null, rec.version);
};
