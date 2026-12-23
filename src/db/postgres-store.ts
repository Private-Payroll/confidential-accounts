/** The service's store on PostgreSQL: each operation run in the company, person or shared scope it belongs to. */
import type { Sql } from 'postgres';
import type { SealedRun, User } from 'vaults-core/core/types.js';
import type { SuperAdminAsks } from 'vaults-core/midnight/super-admin-request.js';

import { CompanyReadsAt, CompanyWritesAt, ReaderReadsAt } from './company-at.js';
import { CompanyStore, type CompanyStoreOptions } from './company-store.js';
import { type CompanyOps, opsIn } from './company-store/operations.js';
import * as users from './company-store/users.js';
import { InvitationAt } from './invitation-at.js';
import * as scopes from './scopes.js';

export { CompanyAlreadyKept, refuseInACompanyTransaction } from './company-store.js';
export { partVersionsOf, profileOf } from './company-store/account-parts.js';
export type { CompanyOps } from './company-store/operations.js';
export { VersionMoved, versionOf } from './company-store/versioned.js';

export class PostgresStore {
  readonly #store: CompanyStore;

  private constructor(store: CompanyStore) {
    this.#store = store;
  }

  /** Opens the pool's store once the database has said its commits are durable. */
  static async open(sql: Sql, opts: CompanyStoreOptions = {}): Promise<PostgresStore> {
    return new PostgresStore(await CompanyStore.open(sql, opts));
  }

  /** The person a wallet key signs in as, with their scope; call it only once the wallet's signature is verified. */
  personOfWalletKey(walletKey: string): Promise<scopes.PersonOfWalletKey | null> {
    return scopes.personOfWalletKey(this.#store, walletKey);
  }

  /** Which company holds an account or vault at an address, across every company. */
  ownerOfAddress(address: string): Promise<{ readonly company: string; readonly kind: 'account' | 'vault' } | null> {
    return this.#store.ownerOfAddress(address);
  }
  /** The company that holds a label, across every company, or null when none does. */
  companyOfLabel(label: string): Promise<string | null> {
    return this.#store.companyOfLabel(label);
  }
  /** The person a live session's token signs in, with their user row and membership. */
  signedIn(token: string, now?: Date): Promise<scopes.SignedIn | scopes.NotSignedIn> {
    return scopes.signedIn(this.#store, token, now);
  }
  /** The account and roster a pending signer of the company is served. */
  accountAwaited(signed: scopes.SignedIn, company: string): Promise<scopes.AccountAwaited | null> {
    return scopes.accountAwaited(this.#store, signed, company);
  }
  /** Lets a super admin's signed request into a company, or says why not. */
  superAdminScopeOf(
    person: scopes.PersonScopeOf,
    company: string,
    asks: SuperAdminAsks,
    chain: scopes.SuperAdminChain
  ) {
    return scopes.superAdminScopeOf(this.#store, person, company, asks, chain);
  }
  /** Opens the invitation a token names. */
  openInvitation(token: string): Promise<scopes.InvitationOpened | null> {
    return scopes.openInvitation(this.#store, token);
  }
  /** Makes a company and hands back its scope; refuses a company already kept. */
  makeCompany<T>(company: string, fn: (ops: CompanyOps) => Promise<T>) {
    return scopes.makeCompany(this.#store, company, (s) => fn(opsIn(s)));
  }
  /** Makes a person's user row and hands back their scope; refuses a person already kept. */
  makePerson(user: User): Promise<scopes.PersonScopeOf> {
    return scopes.makePerson(this.#store, user);
  }
  /** A company's reads, its writes when the scope may write, or only what a reader's grant reads. */
  at(scope: scopes.CompanyWriteScopeOf): CompanyWritesAt;
  at(scope: scopes.CompanyScopeOf): CompanyReadsAt;
  at(scope: scopes.ReaderScopeOf): ReaderReadsAt;
  at(scope: scopes.CompanyScopeOf | scopes.ReaderScopeOf): CompanyReadsAt | ReaderReadsAt;
  at(scope: scopes.CompanyScopeOf | scopes.ReaderScopeOf): CompanyReadsAt | ReaderReadsAt {
    if (scopes.isReaderScope(scope)) return new ReaderReadsAt(this.#store, scope);
    return scopes.isWriteScope(scope)
      ? new CompanyWritesAt(this.#store, scope)
      : new CompanyReadsAt(this.#store, scope);
  }
  /** What an invitation's link may read and write. */
  invitation(scope: scopes.InvitationScopeOf): InvitationAt {
    return new InvitationAt(this.#store, scope);
  }
  /** The signed-in person's own user row. */
  userOf(person: scopes.PersonScopeOf): Promise<User | null> {
    return this.#store.asPersonIn(person, users.getUser);
  }
  /** Writes the signed-in person's own user row. */
  putUserOf(person: scopes.PersonScopeOf, u: User, builtOn: number): Promise<number> {
    return this.#store.asPersonIn(person, (s) => users.putUser(s, u, builtOn));
  }
  /** The runs of a period in the company a label names. */
  runsUnderLabel(label: string, period: string): Promise<SealedRun[]> {
    return scopes.runsUnderLabel(this.#store, label, period);
  }
  /** The account address the company a label names records. */
  accountUnderLabel(label: string) {
    return scopes.accountUnderLabel(this.#store, label);
  }
}
