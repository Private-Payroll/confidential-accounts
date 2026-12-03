/** The one writer of a company's rows: each scope a read or write of a company table goes through. */
import { AsyncLocalStorage } from 'node:async_hooks';

import type { Sql, TransactionSql } from 'postgres';

import { companiesCarrying } from './company-store/account-parts.js';
import { assertCommitsAreDurable } from './durable-commits.js';

/** A scope's transaction, handed to its callback. Its rows are read and written only through this. */
export interface CompanyScope {
  readonly sql: TransactionSql;
  /** The company the scope is in. */
  readonly company: string;
  /** The head-row position this write took; every row it writes is stamped with it. Null in a read. */
  readonly position: number | null;
}

/** A write scope: it has taken the head row. */
export interface CompanyWrite extends CompanyScope {
  readonly position: number;
}

export interface PersonScope {
  readonly sql: TransactionSql;
  readonly person: string;
}

interface OpenScope {
  readonly what: string;
}

const open = new AsyncLocalStorage<OpenScope>();

/**
 * Throws when a company transaction is open, so a call that reaches the network can refuse to run inside one.
 * @param call what is about to reach the network, named in the refusal.
 */
export const refuseInACompanyTransaction = (call: string): void => {
  const scope = open.getStore();
  if (scope !== undefined) {
    throw new Error(
      `${call} was called while ${scope.what}'s transaction is open. A transaction is never held across a chain, indexer or fee call: read what is needed, end the transaction, make the call, then write naming the version that was read.`
    );
  }
};

export class CompanyNotKept extends Error {
  constructor(readonly company: string) {
    super(`company ${company} is not kept by this service, so nothing was read or written.`);
    this.name = 'CompanyNotKept';
  }
}

const OPENED_AFTER_THE_CHECK = Symbol('opened after the durability check');

// One store per pool, so one guard sees every call made on the pool inside a scope.
const opened = new WeakMap<Sql, { readonly store: Promise<CompanyStore>; readonly lockTimeoutMs: number }>();

/** How long a write waits for its company's head row before it is refused, unless the store is opened with another. */
export const DEFAULT_LOCK_TIMEOUT_MS = 5_000;

export interface CompanyStoreOptions {
  /** How long a write waits for its company's head row before it is refused. */
  readonly lockTimeoutMs?: number;
}

export class CompanyStore {
  private readonly lockTimeoutMs: number;

  private constructor(
    check: symbol,
    private readonly sql: Sql,
    lockTimeoutMs: number
  ) {
    if (check !== OPENED_AFTER_THE_CHECK) {
      throw new Error(
        'the company store is opened with CompanyStore.open, which first asks the database whether its commits are durable. Nothing is read or written.'
      );
    }
    this.lockTimeoutMs = lockTimeoutMs;
  }

  /**
   * The pool's one store, opened once the database has said a commit it confirms is on disk.
   * @throws when the pool's store is already open with another lock timeout.
   */
  static async open(sql: Sql, opts: CompanyStoreOptions = {}): Promise<CompanyStore> {
    const lockTimeoutMs = opts.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
    const held = opened.get(sql);
    if (held !== undefined) {
      if (held.lockTimeoutMs !== lockTimeoutMs) {
        throw new Error(
          `this pool's company store is open with a lock timeout of ${held.lockTimeoutMs} ms, not ${lockTimeoutMs}. A pool has one store.`
        );
      }
      return held.store;
    }
    const store = assertCommitsAreDurable(sql).then(() => new CompanyStore(OPENED_AFTER_THE_CHECK, sql, lockTimeoutMs));
    opened.set(sql, { store, lockTimeoutMs });
    try {
      return await store;
    } catch (e) {
      opened.delete(sql);
      throw e;
    }
  }

  /** Throws when called from inside any scope's callback, which must use the handle it was given. */
  private outside(call: string): void {
    const scope = open.getStore();
    if (scope !== undefined) {
      throw new Error(
        `${call} was called on the store from inside ${scope.what}'s transaction. Inside a scope, use the handle the callback was given, so the work is one transaction.`
      );
    }
  }

  private async begin<T>(mode: string, what: string, fn: (tx: TransactionSql) => Promise<T>): Promise<T> {
    this.outside(what);
    const box: { ran?: { readonly value: T } } = {};
    await this.sql.begin(mode, async (tx) => {
      box.ran = { value: await open.run({ what }, () => fn(tx)) };
    });
    if (box.ran === undefined) throw new Error(`${what}'s transaction ended without its answer.`);
    return box.ran.value;
  }

  private async scoped(tx: TransactionSql, setting: string, value: string): Promise<void> {
    await tx`
      SELECT set_config(${setting}, ${value}, true), set_config('synchronous_commit', 'on', true),
        set_config('lock_timeout', ${String(Math.trunc(this.lockTimeoutMs))}, true)`;
  }

  /** One write transaction in a company, ordered on its head row. */
  inCompany<T>(company: string, fn: (s: CompanyWrite) => Promise<T>): Promise<T> {
    return this.writing(company, false, fn);
  }

  /** One write transaction that makes the company's head row first, so a refused write leaves no company behind. */
  inNewCompany<T>(company: string, fn: (s: CompanyWrite) => Promise<T>): Promise<T> {
    return this.writing(company, true, fn);
  }

  private writing<T>(company: string, making: boolean, fn: (s: CompanyWrite) => Promise<T>): Promise<T> {
    return this.begin('isolation level read committed', `company ${company}`, async (tx) => {
      await this.scoped(tx, 'app.company', company);
      if (making) await tx`INSERT INTO companies (company) VALUES (${company}) ON CONFLICT DO NOTHING`;
      const [head] = await tx<
        { position: string }[]
      >`UPDATE companies SET position = position + 1 WHERE company = ${company} RETURNING position`;
      if (head === undefined) throw new CompanyNotKept(company);
      return fn({ sql: tx, company, position: Number(head.position) });
    });
  }

  /** One read of a company, never torn: every row it reads is as of one moment. */
  readCompany<T>(company: string, fn: (s: CompanyScope) => Promise<T>): Promise<T> {
    return this.begin('isolation level repeatable read read only', `company ${company}`, async (tx) => {
      await this.scoped(tx, 'app.company', company);
      return fn({ sql: tx, company, position: null });
    });
  }

  /** A person's own rows, which belong to no company. */
  asPerson<T>(person: string, fn: (s: PersonScope) => Promise<T>): Promise<T> {
    return this.begin('isolation level read committed', `person ${person}`, async (tx) => {
      await this.scoped(tx, 'app.person', person);
      return fn({ sql: tx, person });
    });
  }

  /** The company an invitation token belongs to, or null when no company holds it. */
  async companyOfInvitation(token: string): Promise<string | null> {
    this.outside('companyOfInvitation');
    const [row] = await this.sql<{ company: string }[]>`SELECT company FROM invitation_tokens WHERE token = ${token}`;
    return row?.company ?? null;
  }

  /** A read of a lookup every company shares (an address, a label), outside any company. */
  /** Reads each company carrying `label`, in a read scope of its own: a lookup open to any signed-in person. */
  async readByLabel<T>(label: string, fn: (s: CompanyScope) => Promise<T>): Promise<T[]> {
    this.outside('readByLabel');
    const out: T[] = [];
    for (const company of await companiesCarrying(this.sql, label)) out.push(await this.readCompany(company, fn));
    return out;
  }

  async lookup<T>(fn: (sql: Sql) => Promise<T>): Promise<T> {
    this.outside('lookup');
    return fn(this.sql);
  }
}
