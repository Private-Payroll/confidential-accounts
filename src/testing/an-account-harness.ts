/** A test harness of the account and identity services over a fresh database store and the simulated ledger. */
import type { Sql } from 'postgres';
import { openAccount, sealAccount } from 'vaults-core/core/account.js';
import { SimulatedCommitments, SimulatedLedger } from 'vaults-core/core/ledger.js';
import type { Account, SealedAccount } from 'vaults-core/core/types.js';

import { AccountService } from '../core/account-service.js';
import { IdentityService } from '../core/identity.js';
import { PostgresSessionStore } from '../db/postgres-sessions.js';
import { partVersionsOf, PostgresStore } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { freshDatabase } from './fresh-store.js';

/** The value, or a failure that says one was missing: an index that finds nothing is a broken test, not a value to carry on with. */
export function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value here, and there was none');
  return value;
}

/** A store on its own database, a simulated ledger and the account and identity services over them, fresh for one test. */
export async function harness() {
  const { sql, owner } = await freshDatabase();
  const store = await PostgresStore.open(sql);
  const ledger = new SimulatedLedger(SimulatedCommitments);
  const accounts = new AccountService(store, ledger, SimulatedCommitments);
  const sessionStore = new PostgresSessionStore(sql);
  const identity = new IdentityService(store, sessionStore);
  return {
    store,
    sql,
    owner,
    ledger,
    accounts,
    identity,
    sessionStore
  };
}

export type Harness = Awaited<ReturnType<typeof harness>>;

/** Every row the test's database holds, as text, for a test that asserts what the store keeps. */
export async function everyRowOf(owner: Sql): Promise<string> {
  const tables = await owner<{ name: string }[]>`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`;
  const rows: string[] = [];
  for (const t of tables) {
    const [held] = await owner<{ rows: string | null }[]>`SELECT json_agg(x)::text AS rows FROM ${owner(t.name)} x`;
    rows.push(held?.rows ?? '');
  }
  return rows.join('\n');
}

/** Writes where the company's account is, as its deploy writes it. */
export async function deployedAt(
  h: Pick<Harness, 'accounts' | 'store'>,
  scope: CompanyWriteScopeOf,
  at: Partial<Pick<SealedAccount, 'contractAddress' | 'addressSource'>>
) {
  const kept = await h.accounts.require(scope);
  const deploy = { contractAddress: kept.contractAddress, addressSource: kept.addressSource, ...at };
  await h.store.at(scope).write((ops) => ops.writeDeploy(deploy, partVersionsOf(kept).deploy));
}

/** Edits an account as a signer holding its key would: opened, changed and sealed again, each part on the version read. */
export async function editAccount(
  h: Harness,
  scope: CompanyWriteScopeOf,
  viewingKey: string,
  edit: (a: Account) => void
) {
  const rec = await h.accounts.require(scope);
  const read = partVersionsOf(rec);
  const account = openAccount(rec, viewingKey);
  edit(account);
  const sealed = sealAccount(account, viewingKey, rec.pendingSigners, rec.keyEpoch);
  await h.store.at(scope).write((ops) => ops.writeEveryPart(sealed, read));
  return account;
}

export const THREE_SIGNERS = [
  { name: 'Ada', role: 'admin' as const },
  { name: 'Blake', role: 'approver' as const },
  { name: 'Cleo', role: 'approver' as const }
];
