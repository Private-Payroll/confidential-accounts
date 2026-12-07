/** The one writer of a company's rows: each scope a read or write of a company table goes through. */
import { AsyncLocalStorage } from 'node:async_hooks';

import type { Sql, TransactionSql } from 'postgres';

import { companiesCarrying } from './company-store/account-parts.js';
import { ownerOfAddress } from './company-store/vaults-and-deploys.js';
import { assertTheServiceLogin } from './database-roles.js';
import { assertCommitsAreDurable } from './durable-commits.js';
import {
  type CompanyScopeOf,
  type CompanyWriteScopeOf,
  type InvitationScopeOf,
  isCompanyScope,
  isInvitationScope,
  isPersonScope,
  isReaderScope,
  type PersonScopeOf,
  type ReaderScopeOf
} from './scopes.js';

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

/** A lookup's transaction: it sees only the row its key names, until it names a person a check found there. */
export interface LookupScope {
  readonly sql: TransactionSql;
  /** The key, as it is spelled once for every lookup by it. */
  readonly key: string;
  readonly asPerson: (scope: PersonScopeOf) => Promise<PersonScope>;
}

const SPELLED: Readonly<Record<string, (value: string) => string>> = {
  'app.session': (v) => v,
  'app.wallet_key': (v) => v.trim(),
  'app.label': (v) => v.toLowerCase(),
  'app.address': (v) => v.toLowerCase()
};

/** The keys a lookup reads its one row by. */
export type LookupKey = 'app.session' | 'app.wallet_key' | 'app.label' | 'app.address';

const notMade = (): Error => new Error('this was not a scope a check made, so nothing was read or written.');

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

export class CompanyAlreadyKept extends Error {
  constructor(readonly company: string) {
    super(`company ${company} is already kept by this service, so it was not made again and nothing was written.`);
    this.name = 'CompanyAlreadyKept';
  }
}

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
    const store = assertCommitsAreDurable(sql)
      .then(() => assertTheServiceLogin(sql))
      .then(() => new CompanyStore(OPENED_AFTER_THE_CHECK, sql, lockTimeoutMs));
    opened.set(sql, { store, lockTimeoutMs });
    try {
      return await store;
    } catch (e) {
      opened.delete(sql);
      throw e;
    }
  }

  /** Throws when called from inside any scope's callback, which must use the handle it was given. */
  #outside(call: string): void {
    const scope = open.getStore();
    if (scope !== undefined) {
      throw new Error(
        `${call} was called on the store from inside ${scope.what}'s transaction. Inside a scope, use the handle the callback was given, so the work is one transaction.`
      );
    }
  }

  async #begin<T>(mode: string, what: string, fn: (tx: TransactionSql) => Promise<T>): Promise<T> {
    this.#outside(what);
    const box: { ran?: { readonly value: T } } = {};
    await this.sql.begin(mode, async (tx) => {
      box.ran = { value: await open.run({ what }, () => fn(tx)) };
    });
    if (box.ran === undefined) throw new Error(`${what}'s transaction ended without its answer.`);
    return box.ran.value;
  }

  async #scoped(tx: TransactionSql, setting: string, value: string): Promise<void> {
    await tx`
      SELECT set_config(${setting}, ${value}, true), set_config('synchronous_commit', 'on', true),
        set_config('lock_timeout', ${String(Math.trunc(this.lockTimeoutMs))}, true)`;
  }

  /**
   * One write transaction that makes the company's head row first, so a refused write leaves no company behind.
   * @throws CompanyAlreadyKept when the company is already kept.
   */
  inNewCompany<T>(company: string, fn: (s: CompanyWrite) => Promise<T>): Promise<T> {
    return this.#writing(company, true, fn);
  }

  #writing<T>(company: string, making: boolean, fn: (s: CompanyWrite) => Promise<T>): Promise<T> {
    return this.#begin('isolation level read committed', `company ${company}`, async (tx) => {
      await this.#scoped(tx, 'app.company', company);
      if (making) {
        const made =
          await tx`INSERT INTO companies (company) VALUES (${company}) ON CONFLICT DO NOTHING RETURNING company`;
        if (made.length === 0) throw new CompanyAlreadyKept(company);
      }
      return fn(await this.#head(tx, company));
    });
  }

  async #head(tx: TransactionSql, company: string): Promise<CompanyWrite> {
    const [head] = await tx<
      { position: string }[]
    >`UPDATE companies SET position = position + 1 WHERE company = ${company} RETURNING position`;
    if (head === undefined) throw new CompanyNotKept(company);
    return { sql: tx, company, position: Number(head.position) };
  }

  /** One write transaction in the company a check admitted the caller to. */
  writeIn<T>(scope: CompanyWriteScopeOf, fn: (s: CompanyWrite) => Promise<T>): Promise<T> {
    if (!isCompanyScope(scope)) return Promise.reject(notMade());
    if (!scope.writes)
      return Promise.reject(
        new Error(`a read of company ${scope.company} was asked to write, so nothing was written.`)
      );
    return this.#writing(scope.company, false, fn);
  }

  /** One read of the company a check admitted the caller to, every row as of one moment. */
  readIn<T>(scope: CompanyScopeOf | ReaderScopeOf, fn: (s: CompanyScope) => Promise<T>): Promise<T> {
    if (!isCompanyScope(scope) && !isReaderScope(scope)) return Promise.reject(notMade());
    const { company } = scope;
    return this.#begin('isolation level repeatable read read only', `company ${company}`, async (tx) => {
      await this.#scoped(tx, 'app.company', company);
      return fn({ sql: tx, company, position: null });
    });
  }

  /** The signed-in person's own rows. */
  asPersonIn<T>(scope: PersonScopeOf, fn: (s: PersonScope) => Promise<T>): Promise<T> {
    if (!isPersonScope(scope)) return Promise.reject(notMade());
    const { person } = scope;
    return this.#begin('isolation level read committed', `person ${person}`, async (tx) => {
      await this.#scoped(tx, 'app.person', person);
      return fn({ sql: tx, person });
    });
  }

  /**
   * One transaction that sees only the rows of the invitation its token names, in that invitation's company.
   * @returns null when no company holds the token.
   */
  inInvitation<T>(scope: InvitationScopeOf, fn: (s: CompanyWrite) => Promise<T>): Promise<T | null> {
    if (!isInvitationScope(scope)) return Promise.reject(notMade());
    return this.#invitation(scope.token, 'isolation level read committed', (tx, company) =>
      this.#head(tx, company).then(fn)
    );
  }

  /** As inInvitation, read only. */
  readInvitation<T>(scope: InvitationScopeOf, fn: (s: CompanyScope) => Promise<T>): Promise<T | null> {
    if (!isInvitationScope(scope)) return Promise.reject(notMade());
    return this.#invitation(scope.token, 'isolation level repeatable read read only', (tx, company) =>
      fn({ sql: tx, company, position: null })
    );
  }

  #invitation<T>(
    token: string,
    mode: string,
    fn: (tx: TransactionSql, company: string) => Promise<T>
  ): Promise<T | null> {
    return this.#begin(mode, 'an invitation', async (tx) => {
      await this.#scoped(tx, 'app.invitation', token);
      const [row] = await tx<{ company: string | null }[]>`SELECT invitation_company() AS company`;
      return row === undefined || row.company === null ? null : fn(tx, row.company);
    });
  }

  /** The company an address is kept for, read by the address alone. */
  ownerOfAddress(address: string): Promise<{ readonly company: string; readonly kind: 'account' | 'vault' } | null> {
    return this.lookupBy('app.address', address, (s) => ownerOfAddress(s.sql, s.key));
  }

  /** The company a label names, read by the label alone. */
  companyOfLabel(label: string): Promise<string | null> {
    return this.lookupBy('app.label', label, async (s) => (await companiesCarrying(s.sql, s.key))[0] ?? null);
  }

  /** One transaction that reads the one row its key names; the handle names only a person a check made a scope for. */
  lookupBy<T>(key: LookupKey, value: string, fn: (s: LookupScope) => Promise<T>): Promise<T> {
    const spelled = SPELLED[key]!(value);
    return this.#begin('isolation level read committed', `a lookup by ${key}`, async (tx) => {
      await this.#scoped(tx, key, spelled);
      return fn({
        sql: tx,
        key: spelled,
        asPerson: async (scope) => {
          if (!isPersonScope(scope)) throw notMade();
          await tx`SELECT set_config(${'app.person'}, ${scope.person}, true)`;
          return { sql: tx, person: scope.person };
        }
      });
    });
  }
}
