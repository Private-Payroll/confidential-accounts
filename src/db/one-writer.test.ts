import { readFileSync } from 'node:fs';

import { globSync } from 'tinyglobby';
import { describe, expect, it } from 'vitest';

import { freshDatabase } from '../testing/fresh-store.js';
import { companyTablesIn, NETWORK_TABLES, NOT_SOURCES, writesTo } from '../testing/table-writes.js';

/** Only the company store writes a company table, and only the network module writes the network's own rows. */
const ROOT = new URL('../../', import.meta.url).pathname;
const THE_WRITERS = /^src\/db\/company-store(\.ts|\/[^/]+\.ts)$/;
const THE_NETWORK_WRITER = 'src/db/store-network.ts';
const SOURCES = [
  'src/**/*.{ts,tsx,js,mjs,cjs}',
  'scripts/**/*.{ts,js,mjs,cjs}',
  'apps/**/*.{ts,tsx,js,mjs,cjs}',
  'packages/**/*.{ts,tsx,js,mjs,cjs}',
  'contracts/**/*.{ts,js,mjs}'
];

const sources = (): string[] => globSync(SOURCES, { cwd: ROOT, ignore: NOT_SOURCES, dot: true });
const readSource = (f: string): string => readFileSync(ROOT + f, 'utf8');

describe("only the company store writes a company's rows", () => {
  it('no file but company-store.ts and its table modules writes a company table, or a table named at run time', async () => {
    const { sql } = await freshDatabase();
    const tables = await companyTablesIn(sql);
    expect(tables).toEqual(
      expect.arrayContaining([
        'companies',
        'runs',
        'company_sealed_records',
        'vault_sealed_records',
        'users',
        'company_claims'
      ])
    );
    const files = sources().filter((f) => !THE_WRITERS.test(f));
    expect(files.length).toBeGreaterThan(500);
    const found = writesTo(files, tables, readSource);
    expect(found).toEqual([]);
  });

  it("no file but the network module writes the network's own rows", async () => {
    const { sql } = await freshDatabase();
    const held = (
      await sql<{ t: string }[]>`
      SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY(${NETWORK_TABLES})`
    ).map((r) => r.t);
    expect(held.sort()).toEqual(NETWORK_TABLES);
    const files = sources().filter((f) => f !== THE_NETWORK_WRITER);
    expect(writesTo(files, NETWORK_TABLES, readSource).filter((w) => !w.endsWith(' ${'))).toEqual([]);
  });

  it('finds a write to a company table however it is spelled, and one whose table is named at run time', () => {
    const text: Record<string, string> = {
      'a.ts': 'await sql`insert into runs (company) values (1)`',
      'b.ts': '\n\nconst q = `UPDATE  "companies" SET position = 1`',
      'c.ts': 'DELETE FROM company_claims WHERE true; TRUNCATE TABLE users',
      'd.ts': 'SELECT * FROM runs; UPDATE runs_archive SET x = 1',
      'e.ts': 'await sql`UPDATE ${sql(table)} SET x = 1`'
    };
    expect(writesTo(Object.keys(text), ['runs', 'companies', 'company_claims', 'users'], (f) => text[f]!)).toEqual([
      'a.ts:1 runs',
      'b.ts:3 companies',
      'c.ts:1 company_claims',
      'c.ts:1 users',
      'e.ts:1 ${'
    ]);
  });
});
