/** Where the sources write a table: the census the one-writer guards read. */
import type { Sql } from 'postgres';
import { productFiles, productRoots } from 'vaults-core/testing/product-files.js';

/** The tables only the network module writes. */
export const NETWORK_TABLES = ['store_network', 'store_written_by'];

/** What a census of the sources passes over: tests, dependencies and built output. */
export const NOT_SOURCES = [
  '**/node_modules/**',
  '**/*.test.{ts,tsx}',
  '**/dist/**',
  '**/lib/**',
  '**/managed/**',
  '**/build/**'
];

/** Every source file under `root` a census reads, tests left out: the product's folders, and the packages holding them whole. */
export const sourcesIn = (root: string): string[] =>
  productFiles(root, [...productRoots(root), 'apps', 'packages', 'contracts']).filter(
    (file) => !/\.test\.tsx?$/u.test(file)
  );

/** Every table that holds a company's rows, read off the migrated schema. */
export const companyTablesIn = async (sql: Sql): Promise<string[]> =>
  (
    await sql<{ t: string }[]>`
      SELECT DISTINCT table_name AS t FROM information_schema.columns
      WHERE table_schema = 'public' AND (column_name = 'company' OR table_name IN ('companies', 'users'))
        AND table_name IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public')`
  ).map((r) => r.t);

/** Each place a file writes one of `tables`, or a table it names only at run time, as `file:line table`. */
export const writesTo = (
  files: readonly string[],
  tables: readonly string[],
  read: (f: string) => string
): string[] => {
  const write = new RegExp(
    `\\b(?:INSERT\\s+INTO|UPDATE|DELETE\\s+FROM|TRUNCATE(?:\\s+TABLE)?)\\s+(?:ONLY\\s+)?(?:"?(${tables.join('|')})"?\\b|(\\$\\{))`,
    'giu'
  );
  const found: string[] = [];
  for (const f of files) {
    const text = read(f);
    for (const m of text.matchAll(write))
      found.push(`${f}:${text.slice(0, m.index).split('\n').length} ${m[1] ?? m[2]}`);
  }
  return found;
};
