/** The scope the company check made for a request: a member's, or the one a reader's grant makes. */
import type express from 'express';

import type { ReaderReads } from '../db/company-at.js';
import type { PostgresStore } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf, ReaderScopeOf } from '../db/scopes.js';
import type {} from './signed-in-request.js';

/** @throws when the route did not run the company check, or let a reader through. */
export const companyScopeOf = (res: express.Response): CompanyWriteScopeOf => {
  const scope = res.locals.companyScope;
  if (scope !== undefined) return scope;
  throw new Error("this route reads a company's records only after the company check admitted a member of it.");
};

/** @throws when the route did not run the company check. */
export const scopeHere = (res: express.Response): CompanyWriteScopeOf | ReaderScopeOf => {
  const scope = res.locals.companyScope ?? res.locals.readerScope;
  if (scope !== undefined) return scope;
  throw new Error('this route reads a company only after the company check admitted a member or a reader of it.');
};

/** A reader's reads are checked against its grant's kinds. */
export const readHere = <T>(
  store: Pick<PostgresStore, 'at'>,
  res: express.Response,
  fn: (reads: ReaderReads) => Promise<T>
): Promise<T> => store.at(scopeHere(res)).read(fn);
