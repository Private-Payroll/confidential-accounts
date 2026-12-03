/** A test harness of the account and identity services over a fresh database store and the simulated ledger. */
import type { Sql } from 'postgres';

import { AccountService, openAccount, sealAccount } from '../core/account.js';
import { IdentityService } from '../core/identity.js';
import { SimulatedCommitments, SimulatedLedger } from '../core/ledger.js';
import { PostgresSessionStore } from '../core/sessions.js';
import type { Account } from '../core/types.js';
import { partVersionsOf, PostgresStore } from '../db/postgres-store.js';
import { freshDatabase } from './fresh-store.js';

/** The value, or a failure that says one was missing: an index that finds nothing is a broken test, not a value to carry on with. */
export function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value here, and there was none');
  return value;
}

/** A store on its own database, a simulated ledger and the account and identity services over them, fresh for one test. */
export async function harness() {
  const { sql } = await freshDatabase();
  const store = await PostgresStore.open(sql);
  const ledger = new SimulatedLedger(SimulatedCommitments);
  const accounts = new AccountService(store, ledger, SimulatedCommitments);
  const sessionStore = new PostgresSessionStore(sql);
  const identity = new IdentityService(store, sessionStore);
  return {
    store,
    sql,
    ledger,
    accounts,
    identity,
    sessionStore
  };
}

export type Harness = Awaited<ReturnType<typeof harness>>;

/** Every row the test's database holds, as text, for a test that asserts what the store keeps. */
export async function everyRowOf(sql: Sql): Promise<string> {
  const tables = await sql<{ name: string }[]>`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`;
  const rows: string[] = [];
  for (const t of tables) {
    const [held] = await sql<{ rows: string | null }[]>`SELECT json_agg(x)::text AS rows FROM ${sql(t.name)} x`;
    rows.push(held?.rows ?? '');
  }
  return rows.join('\n');
}

/** Edits an account as a signer holding its key would: opened, changed and sealed again, each part on the version read. */
export async function editAccount(h: Harness, accountId: string, viewingKey: string, edit: (a: Account) => void) {
  const rec = await h.accounts.require(accountId);
  const read = partVersionsOf(rec);
  const account = openAccount(rec, viewingKey);
  edit(account);
  const sealed = sealAccount(account, viewingKey, rec.pendingSigners, rec.keyEpoch);
  await h.store.inCompany(accountId, (ops) => ops.writeEveryPart(sealed, read));
  return account;
}

export const THREE_SIGNERS = [
  { name: 'Ada', role: 'admin' as const },
  { name: 'Blake', role: 'approver' as const },
  { name: 'Cleo', role: 'approver' as const }
];
