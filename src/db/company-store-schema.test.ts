import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { emptyDatabase, freshDatabase } from '../testing/fresh-store.js';
import { migrate, MIGRATIONS_DIR, readMigrations } from './migrate.js';

/** The lookups that answer which company a key belongs to: unique on their key, not on a company. */
const GLOBAL_LOOKUPS = ['company_addresses', 'company_labels', 'invitation_tokens'];

/** Unique keys on a bare id that stay until the routes that name only an id name the company too. */
const BARE_IDS = ['proposals_one_per_id', 'runs_one_per_id', 'company_sealed_records_one_payroll_per_person'];

/** Rows that are written once and never changed carry their filing's own version, or none. */
const OVERWRITTEN = [
  'company_members',
  'company_pending_signers',
  'company_readers',
  'company_deploy',
  'company_keys',
  'company_profile',
  'proposals',
  'runs',
  'invites',
  'company_vaults',
  'account_deploys',
  'account_openings',
  'vault_key_index',
  'vault_keys_offers',
  'committee_signatures',
  'super_admin_changes'
];

describe("the company store's schema", () => {
  it('puts the company first in every primary and unique key of every company table', async () => {
    const { sql } = await freshDatabase();
    const keys = await sql<{ table: string; index: string; first: string }[]>`
      SELECT t.relname AS table, i.relname AS index, a.attname AS first
      FROM pg_index x
      JOIN pg_class i ON i.oid = x.indexrelid
      JOIN pg_class t ON t.oid = x.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = 'public'
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = x.indkey[0]
      WHERE (x.indisunique OR x.indisprimary)
        AND EXISTS (SELECT 1 FROM pg_attribute c WHERE c.attrelid = t.oid AND c.attname = 'company' AND NOT c.attisdropped)`;
    const wrong = keys
      .filter((k) => !GLOBAL_LOOKUPS.includes(k.table) && !BARE_IDS.includes(k.index) && k.first !== 'company')
      .map((k) => `${k.table}.${k.index} starts with ${k.first}`);
    expect(wrong).toEqual([]);
    expect(keys.length).toBeGreaterThan(25);
  });

  it('stamps a position on every company table, both sealed tables included, and a version on every overwritten row', async () => {
    const { sql } = await freshDatabase();
    const cols = await sql<{ table: string; columns: string[] }[]>`
      SELECT table_name AS table, array_agg(column_name::text) AS columns FROM information_schema.columns
      WHERE table_schema = 'public' GROUP BY table_name`;
    const companyTables = cols.filter((c) => c.columns.includes('company') && !GLOBAL_LOOKUPS.includes(c.table));
    expect(companyTables.map((c) => c.table)).toEqual(
      expect.arrayContaining(['vault_sealed_records', 'company_sealed_records', 'company_claims', ...OVERWRITTEN])
    );
    expect(companyTables.filter((c) => !c.columns.includes('position')).map((c) => c.table)).toEqual([]);
    expect(OVERWRITTEN.filter((t) => !(cols.find((c) => c.table === t)?.columns ?? []).includes('version'))).toEqual(
      []
    );
  });

  it('refers every company row to its head row', async () => {
    const { sql } = await freshDatabase();
    const loose = await sql<{ table: string }[]>`
      SELECT c.table_name AS table FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.column_name = 'company' AND c.table_name <> 'companies'
        AND NOT EXISTS (
          SELECT 1 FROM pg_constraint k JOIN pg_class t ON t.oid = k.conrelid
          WHERE k.contype = 'f' AND t.relname = c.table_name AND k.confrelid = 'companies'::regclass)`;
    expect(loose.map((r) => r.table)).toEqual([]);
  });

  it('keeps two live proposals for one change from both being written', async () => {
    const { sql } = await freshDatabase();
    await sql`INSERT INTO companies (company) VALUES ('c1')`;
    const file = (id: string, digest: string, status: string) => sql`
      INSERT INTO proposals (company, id, version, position, born, status, digest, body)
      VALUES ('c1', ${id}, 1, 1, 1, ${status}, ${digest}, '{}')`;
    await file('p1', 'AB', 'open');
    await expect(file('p2', 'ab', 'approved')).rejects.toThrow(/proposals_one_live_per_change/);
    await file('p3', 'ab', 'executed');
  });

  // RED WHEN the refusal names a door that does not empty the database it fired on, or calls kept records anything but disposable.
  it('refuses to add the company to sealed tables that already hold rows, and says who empties each database', async () => {
    const { sql } = await emptyDatabase();
    const before = mkdtempSync(join(tmpdir(), 'migrations-before-'));
    for (const m of readMigrations().filter((x) => Number(x.version) <= 13))
      copyFileSync(join(MIGRATIONS_DIR, m.name), join(before, m.name));
    await migrate(sql, { dir: before });
    await sql`INSERT INTO company_sealed_records (company, kind, record_id, version, key_epoch, body, digest)
              VALUES ('c1', 'state', 'state', 1, 0, '{}', ${Buffer.alloc(32)})`;
    await expect(migrate(sql)).rejects.toThrow(
      "written before the one store and are disposable. What resolves it: on the network's local database, RESET-DATA " +
        'empties every company table; any other database is emptied by whoever owns it. Then apply the migrations again.'
    );
    const applied = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM schema_migrations`;
    expect(applied[0]?.n).toBe(14);
  });
});
