/**
 * A database holds one network's store: the service stamps it on its first start and refuses it under any other
 * network. Most cases ask a stand-in that keeps the one row the stamp table holds; one asks a real database.
 */
import { readFileSync } from 'node:fs';

import { NETWORK } from 'midnight-identity/network';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { describe, expect, it } from 'vitest';

import { AccountService } from '../core/account.js';
import { SimulatedCommitments, SimulatedLedger } from '../core/ledger.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { PostgresStore } from './postgres-store.js';
import { refuseAStoreOfAnotherNetwork, stampedFor, type StampSql, storeStamp } from './store-network.js';

/** A network other than the one this build is compiled for. */
const OTHER = 'preview';

/** A stand-in for `store_network` (one row at most, written by an insert only while there is none) and the record tables. */
const aStore = (
  stamped: string | null = null,
  holdsRecords = false
): StampSql & { readonly row: () => string | null; readonly asked: string[] } => {
  let row = stamped;
  const asked: string[] = [];
  const sql = async (strings: TemplateStringsArray, ...values: string[]) => {
    const text = strings.join('$');
    asked.push(text);
    if (/^SELECT held FROM store_records_held$/u.test(text)) return [{ held: holdsRecords }];
    if (/^\s*INSERT INTO store_network/u.test(text)) {
      expect(text).toMatch(/ON CONFLICT \(one_row\) DO NOTHING/u);
      if (row === null) row = values[0]!;
      return [];
    }
    expect(text).toMatch(/^\s*SELECT network FROM store_network\s*$/u);
    return row === null ? [] : [{ network: row }];
  };
  return Object.assign(sql, { row: () => row, asked });
};

describe("a database's store names its network, and a service of another network does not serve it", () => {
  it('a store never stamped is stamped with the network the service is built for, and served', async () => {
    const store = aStore();
    /* RED WHEN the first start stops writing the stamp, or writes a network other than its own. */
    expect(await stampedFor(store, NETWORK)).toEqual({ stamped: NETWORK, unstampedWithRecords: false });
    expect(store.row()).toBe(NETWORK);
    expect(refuseAStoreOfAnotherNetwork({ stamped: NETWORK, unstampedWithRecords: false }, NETWORK)).toBeNull();
  });

  it('a store stamped for another network keeps its stamp, and the service refuses it, naming what resolves it', async () => {
    const store = aStore(OTHER);
    /* RED WHEN a later start overwrites the stamp with its own network, which would make every store look like its own. */
    expect(await stampedFor(store, NETWORK)).toEqual({ stamped: OTHER, unstampedWithRecords: false });
    expect(store.row()).toBe(OTHER);
    const refusal = refuseAStoreOfAnotherNetwork({ stamped: OTHER, unstampedWithRecords: false }, NETWORK);
    /* RED WHEN a store stamped for another network is served. */
    expect(refusal).not.toBeNull();
    expect(refusal).toContain(`"${OTHER}"`);
    expect(refusal).toContain(`"${NETWORK}"`);
    expect(refusal).toContain(
      `What resolves it: hand the service ${NETWORK}'s own database (RUN-WEB hands it the network's local database;`
    );
    expect(refusal).not.toContain('.env');
  });

  it("a store whose stamp cannot be read back is refused, not served as if it were this network's", async () => {
    /* RED WHEN an empty answer after the write is taken as a store of this network. */
    expect(refuseAStoreOfAnotherNetwork({ stamped: null, unstampedWithRecords: false }, NETWORK)).toMatch(
      /DOES NOT SAY WHICH NETWORK/u
    );
    expect(await storeStamp(aStore())).toBeNull();
  });

  it('the service asks before it makes its sessions, and stops on the answer', () => {
    const index = readFileSync(new URL('../server/service-parts.ts', import.meta.url), 'utf8');
    const asked = index.indexOf('refuseAStoreOfAnotherNetwork(await stampedFor(recordsSql, NETWORK), NETWORK)');
    const sessions = index.indexOf('new PostgresSessionStore(recordsSql)');
    /* RED WHEN the server stops asking, or stamps before the store's open has checked that commits are durable. */
    expect(asked).toBeGreaterThan(index.indexOf('await refuseWhileMigrationsPending(recordsSql'));
    expect(asked).toBeGreaterThan(index.indexOf('await PostgresStore.open(recordsSql)'));
    const stopped = index.indexOf('if (anotherNetwork) refuseToStart(anotherNetwork);');
    expect(stopped).toBeGreaterThan(asked);
    expect(stopped).toBeLessThan(sessions);
    expect(index.indexOf('process.exit(1);')).toBeLessThan(asked);
  });

  it('A STORE THAT HOLDS RECORDS AND NO STAMP IS NEVER STAMPED, and the service refuses it, naming what resolves it', async () => {
    const store = aStore(null, true);
    /* RED WHEN an unstamped store already holding another network's records is adopted by whichever network starts first. */
    expect(await stampedFor(store, NETWORK)).toEqual({ stamped: null, unstampedWithRecords: true });
    expect(store.row()).toBeNull();
    expect(store.asked.some((q) => /INSERT INTO store_network/u.test(q))).toBe(false);
    const refusal = refuseAStoreOfAnotherNetwork({ stamped: null, unstampedWithRecords: true }, NETWORK);
    expect(refusal).toMatch(/HOLDS RECORDS AND DOES NOT SAY WHICH NETWORK WROTE THEM/u);
    expect(refusal).toContain(
      `What resolves it: hand the service an empty database for ${NETWORK} with every migration applied (RUN-WEB`
    );
    expect(refusal).toContain(
      "hands it the network's local database; a service started on its own takes the one DATABASE_URL names)"
    );
    expect(refusal).not.toContain('.env');
  });

  /* RED WHEN the emptiness question leaves out a table that holds a network's records, or asks of one that does not. */
  it("a store is empty when every table that holds a network's records is empty", async () => {
    const { sql } = await freshDatabase();
    const [view] = await sql<{ d: string }[]>`SELECT pg_get_viewdef('store_records_held') AS d`;
    expect([...view!.d.matchAll(/FROM (\w+)\)/gu)].map((m) => m[1]).sort()).toEqual([
      'companies',
      'company_sealed_records',
      'sessions',
      'users',
      'vault_sealed_records'
    ]);
  });

  it('A DATABASE HOLDING ONE COMPANY AND NOTHING ELSE IS NEVER STAMPED', async () => {
    // RED WHEN the emptiness question leaves out the table every company is kept under.
    const { sql } = await freshDatabase();
    const store = await PostgresStore.open(sql);
    await new AccountService(store, new SimulatedLedger(SimulatedCommitments), SimulatedCommitments).create(
      'Acme',
      [{ name: 'Ada', role: 'admin' }],
      1,
      undefined,
      drawCompanyLabel()
    );
    expect(await stampedFor(sql, NETWORK)).toEqual({ stamped: null, unstampedWithRecords: true });
    expect(await storeStamp(sql)).toBeNull();
  });

  it('the stamp table is a migration of its own, holding one row', () => {
    const migration = readFileSync(new URL('../../db/migrations/0013_store_network.sql', import.meta.url), 'utf8');
    /* RED WHEN the table can hold a second row, which would let a store name two networks. */
    expect(migration).toMatch(/one_row boolean PRIMARY KEY DEFAULT true CHECK \(one_row\)/u);
    expect(migration).toMatch(/network text NOT NULL/u);
  });
});
