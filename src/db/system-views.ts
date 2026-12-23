// Reads across every company through the views of non-content columns, which the service may read without a scope.
import type { Sql } from 'postgres';
import { ADDRESS_SOURCES } from 'vaults-core/core/ledger.js';
import { WIRING_NAMES } from 'vaults-core/core/provenance.js';
import { z } from 'zod';

/** Where a company's contract is recorded: its address, which ledger assigned it, and which ledger wrote the record. */
export interface RecordedContract {
  readonly address: string | null;
  readonly source: (typeof ADDRESS_SOURCES)[number] | null;
  readonly wiring: (typeof WIRING_NAMES)[number] | null;
}

const contract = z.object({
  address: z.string().nullable(),
  source: z.enum(ADDRESS_SOURCES).nullable(),
  wiring: z.enum(WIRING_NAMES).nullable()
});

/** The contract recorded for one company, or null when it keeps no account. */
export const contractOf = async (sql: Sql, company: string): Promise<RecordedContract | null> => {
  const [row] = z.array(contract).parse(
    await sql`SELECT contract_address AS address, address_source AS source, wiring
      FROM company_contracts WHERE company = ${company}`
  );
  return row === undefined ? null : { address: row.address, source: row.source, wiring: row.wiring };
};

/** Every company that keeps an account, oldest first, with its recorded contract. */
export const contractsKept = async (sql: Sql): Promise<(RecordedContract & { readonly company: string })[]> =>
  z
    .array(contract.extend({ company: z.string() }))
    .parse(
      await sql`SELECT company, contract_address AS address, address_source AS source, wiring
      FROM company_contracts ORDER BY created_at, company`
    )
    .map(({ company, address, source, wiring }) => ({ company, address, source, wiring }));

/** Every person's id, in order. */
export const userIdsKept = async (sql: Sql): Promise<string[]> =>
  z
    .array(z.object({ id: z.string() }))
    .parse(await sql`SELECT id FROM user_ids ORDER BY id`)
    .map((row) => row.id);
