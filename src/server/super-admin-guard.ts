/**
 * Who may use the routes of a change of who holds a company's contracts: a member, or a super admin whose signed request
 * names a key the chain shows on the committee holding the account, or joining it in a change kept here.
 */
import type express from 'express';
import type { SignatureCheck } from 'midnight-identity/profile/committee-sign';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { AuthorityRead } from 'vaults-core/midnight/ledger.js';
import { SUPER_ADMIN_HEADER, superAdminAsksOf } from 'vaults-core/midnight/super-admin-request.js';

import type { PostgresStore } from '../db/postgres-store.js';
import type { SuperAdminRefused } from '../db/scopes.js';
import { signedInOf } from './authed.js';

/** What the guard reads: the member gate it falls back to, the check that lets a super admin in, and the chain it asks. */
export interface SuperAdminGuardDeps {
  readonly member: express.RequestHandler;
  readonly store: Pick<PostgresStore, 'superAdminScopeOf'>;
  /** The address of the company's account on the chain, or null when it has none the service can read. */
  readonly companyAddress: (accountId: string) => Promise<Hex | null>;
  readonly authorityOf: (address: Hex) => Promise<AuthorityRead>;
  /** Checks a committee key's signature; the ledger's own by default. */
  readonly signatureCheck?: () => Promise<SignatureCheck>;
}

interface Refused {
  readonly status: number;
  readonly refused: string;
  readonly error: string;
}

/** The ledger's own check of a committee key's signature. */
export const theLedgersCheck = async (): Promise<SignatureCheck> => {
  const L = await import('@midnightntwrk/ledger-v9');
  return { verifySignature: (key, data, signature) => L.verifySignature(key, data, signature) };
};

const NOT_FOUND: Refused = { status: 404, refused: 'not-found', error: 'account not found' };

const refusedAs = (refused: SuperAdminRefused, why?: string): Refused => {
  switch (refused) {
    case 'not-found':
      return NOT_FOUND;
    case 'no-company':
      return {
        status: 409,
        refused,
        error:
          'this company has no account on the chain this service can read, so it has no super admins to let in. Nothing was read or kept.'
      };
    case 'not-signed':
      return {
        status: 403,
        refused,
        error:
          "the signature on this request is not its key's own over this company, its account on the chain and the person signed in, so nothing was read or kept. Your wallet signs the request again for this company."
      };
    case 'chain-unread':
      return {
        status: 503,
        refused,
        error: `the chain could not be asked who holds the company's account (${why ?? 'no answer'}), so no super admin was let in and nothing was read or kept. Ask again.`
      };
    case 'not-a-super-admin':
      return {
        status: 403,
        refused,
        error:
          "this key is not on the committee holding the company's account on the chain, and no change kept here names it joining, so nothing was read or kept. " +
          'Ask from a key on that committee, or once a super admin on it has signed a change that names this key.'
      };
  }
};

/** Lets the signed request's person in under the company's scope, kept where `companyScopeOf` reads it, or says why not. */
async function letIn(
  deps: SuperAdminGuardDeps,
  req: express.Request,
  res: express.Response,
  header: unknown
): Promise<Refused | null> {
  const signed = signedInOf(res);
  if (signed === null) return NOT_FOUND;
  const asks = superAdminAsksOf(header);
  if (asks === null) {
    return {
      status: 400,
      refused: 'not-a-request',
      error:
        "this request's super admin header is not a committee key and its signature in the one shape the service reads, so nothing was read or kept. Ask again from your wallet."
    };
  }
  const admitted = await deps.store.superAdminScopeOf(signed.person, String(req.params.id), asks, {
    addressOf: deps.companyAddress,
    authorityOf: deps.authorityOf,
    signatureCheck: deps.signatureCheck ?? theLedgersCheck
  });
  if ('refused' in admitted) return refusedAs(admitted.refused, admitted.why);
  res.locals.companyScope = admitted.scope;
  return null;
}

/**
 * **THE GATE OF THE ROUTES OF A CHANGE OF THE COMMITTEE.** A request with no super admin header goes to the member gate;
 * one with it passes only as `letIn` allows, and is otherwise answered with why and what lets it in.
 */
export const superAdminOrMember =
  (deps: SuperAdminGuardDeps): express.RequestHandler =>
  (req, res, next) => {
    const header = req.headers[SUPER_ADMIN_HEADER];
    if (header === undefined) {
      deps.member(req, res, next);
      return;
    }
    letIn(deps, req, res, header).then(
      (why) => {
        if (why === null) {
          next();
          return;
        }
        res.status(why.status).json({ nothingWasSent: true, refused: why.refused, error: why.error });
      },
      (e: unknown) => {
        res.status(503).json({
          nothingWasSent: true,
          error: `whether this request comes from a super admin could not be read (${messageOf(e)}), so nothing was read or kept. Ask again.`
        });
      }
    );
  };
