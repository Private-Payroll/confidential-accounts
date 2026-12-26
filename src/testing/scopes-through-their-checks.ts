/** Scopes for tests, made by the real checks over rows seeded here: a company made, a person made or signed in. */
import type { Sql } from 'postgres';
import type { SealedAccount } from 'vaults-core/core/types.js';

import type { Membership } from '../db/company-store/account-parts.js';
import { PostgresSessionStore } from '../db/postgres-sessions.js';
import { PostgresStore } from '../db/postgres-store.js';
import {
  companyAccessIn,
  type CompanyWriteScopeOf,
  type NotSignedIn,
  type PersonScopeOf,
  type SignedIn
} from '../db/scopes.js';

/** The scope of a company made here with `account`, as the check that makes a company hands it back. */
export const aCompanyMade = async (store: PostgresStore, account: SealedAccount): Promise<CompanyWriteScopeOf> =>
  (await store.makeCompany(account.id, (ops) => ops.createAccount(account))).scope;

/**
 * The scope of `person` through the checks: the one their wallet key names when they are kept, else the one made with
 * their user row.
 */
export const thePersonOf = async (sql: Sql, store: PostgresStore, person: string): Promise<PersonScopeOf> => {
  /* Read under the person's own setting, as the person scope reads their row: nothing but their own row is visible. */
  const [kept] = await sql.begin(async (tx) => {
    await tx`SELECT set_config('app.person', ${person}, true)`;
    return tx<{ wallet_key: string | null }[]>`SELECT wallet_key FROM users WHERE id = ${person}`;
  });
  if (kept === undefined) {
    const walletKey = `wk-${person}`;
    return store.makePerson({ id: person, email: null, name: person, keyBundle: null, walletKey, createdAt: 'x' });
  }
  const found = kept.wallet_key === null ? null : await store.personOfWalletKey(kept.wallet_key);
  if (found === null) throw new Error(`${person} carries no wallet key, so no check hands back their scope.`);
  return found.person;
};

/** The person a token signs in through `store`'s check. */
export const thePersonSignedInBy = async (store: PostgresStore, token: string): Promise<SignedIn> => {
  const signed = await store.signedIn(token);
  if (!('user' in signed)) throw new Error(`that token signs nobody in: ${signed.refused}.`);
  return signed;
};

/** A sign-in issued to `person` and read back through the sign-in check, with the token that signs them in. */
export const aSignInIssued = async (
  sql: Sql,
  store: PostgresStore,
  person: string
): Promise<{ readonly token: string; readonly signed: SignedIn }> => {
  const { token } = await new PostgresSessionStore(sql).issue(await thePersonOf(sql, store, person));
  return { token, signed: await thePersonSignedInBy(store, token) };
};

/** A person signed in afresh: a sign-in issued and read back through the sign-in check. */
export const aPersonSignedIn = async (sql: Sql, person: string): Promise<SignedIn> =>
  (await aSignInIssued(sql, await PostgresStore.open(sql), person)).signed;

/** The companies `person` sits on in the seats given (a member's by default), as the sign-in check reads them afresh. */
export const theCompaniesAPersonIsOn = async (
  sql: Sql,
  person: string,
  seats: readonly Membership['seat'][] = ['member']
): Promise<string[]> =>
  (await aPersonSignedIn(sql, person)).membership.filter((m) => seats.includes(m.seat)).map((m) => m.company);

/** The scope the company check makes for `person` in `company`; throws when they are not its member. */
export const theMembersScope = async (sql: Sql, person: string, company: string): Promise<CompanyWriteScopeOf> => {
  const access = companyAccessIn(await aPersonSignedIn(sql, person), company);
  if (access.seat !== 'member') throw new Error(`${person} is not a member of ${company}.`);
  return access.scope;
};

/** The person a token names through the sign-in check, user row or not, or null when it signs nobody in. */
export const whoATokenNames = async (store: PostgresStore, token: string, now?: Date): Promise<string | null> => {
  const signed = await store.signedIn(token, now);
  if ('user' in signed) return signed.person.person;
  return signed.refused === 'no-such-user' ? signed.person : null;
};

/** Why the sign-in check refuses a token, or 'signed-in' when it signs a person with a user row in. */
export const whyATokenIsRefused = async (
  store: PostgresStore,
  token: string
): Promise<NotSignedIn['refused'] | 'signed-in'> => {
  const signed = await store.signedIn(token);
  return 'user' in signed ? 'signed-in' : signed.refused;
};

export type { CompanyWriteScopeOf } from '../db/scopes.js';
