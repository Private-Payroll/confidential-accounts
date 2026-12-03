/**
 * Who may use the routes of a change of who holds a company's contracts: a member, or a super admin whose signed request
 * names a key the chain shows on the committee holding the account, or joining it in a change kept here.
 */
import type express from 'express';
import type { SignatureCheck } from 'midnight-identity/profile/committee-sign';

import type { Hex } from '../core/crypto.js';
import { messageOf } from '../core/what-was-thrown.js';
import type { AuthorityRead } from '../midnight/ledger.js';
import {
  type CommitteeKeyNamed,
  signedBySuperAdmin,
  SUPER_ADMIN_HEADER,
  superAdminAsksOf
} from '../midnight/super-admin-request.js';
import { sameCommitteeKey } from '../midnight/vault-committee.js';

/** What the guard reads: the member gate it falls back to, and the company, its account on the chain and the changes kept. */
export interface SuperAdminGuardDeps {
  readonly member: express.RequestHandler;
  readonly accountExists: (accountId: string) => Promise<boolean>;
  /** The address of the company's account on the chain, or null when it has none the service can read. */
  readonly companyAddress: (accountId: string) => Promise<string | null>;
  readonly authorityOf: (address: Hex) => Promise<AuthorityRead>;
  /** The changes kept for a contract at a counter, each with the committee it installs. */
  readonly changesKept: (
    accountId: string,
    address: string,
    counter: bigint
  ) => Promise<readonly { readonly to: { readonly committee: readonly CommitteeKeyNamed[] } }[]>;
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

/** Null when the signed request lets its person in, else why not, in words that say what lets them in. */
async function whyNotLetIn(deps: SuperAdminGuardDeps, req: express.Request, header: unknown): Promise<Refused | null> {
  const company = String(req.params.id);
  const user = (req as { userId?: string }).userId ?? '';
  if (user === '' || !(await deps.accountExists(company)))
    return { status: 404, refused: 'not-found', error: 'account not found' };
  const asks = superAdminAsksOf(header);
  if (asks === null) {
    return {
      status: 400,
      refused: 'not-a-request',
      error:
        "this request's super admin header is not a committee key and its signature in the one shape the service reads, so nothing was read or kept. Ask again from your wallet."
    };
  }
  const address = await deps.companyAddress(company);
  if (address === null) {
    return {
      status: 409,
      refused: 'no-company',
      error:
        'this company has no account on the chain this service can read, so it has no super admins to let in. Nothing was read or kept.'
    };
  }
  if (!signedBySuperAdmin(await (deps.signatureCheck ?? theLedgersCheck)(), company, user, address, asks)) {
    return {
      status: 403,
      refused: 'not-signed',
      error:
        "the signature on this request is not its key's own over this company, its account on the chain and the person signed in, so nothing was read or kept. Your wallet signs the request again for this company."
    };
  }
  const read = await deps.authorityOf(address as Hex);
  if (read.state !== 'read') {
    return {
      status: 503,
      refused: 'chain-unread',
      error: `the chain could not be asked who holds the company's account (${read.why}), so no super admin was let in and nothing was read or kept. Ask again.`
    };
  }
  if (read.authority.committee.some((k) => sameCommitteeKey(k, asks.key))) return null;
  if (
    (await deps.changesKept(company, address, read.authority.counter)).some((p) =>
      p.to.committee.some((k) => sameCommitteeKey(k, asks.key))
    )
  )
    return null;
  return {
    status: 403,
    refused: 'not-a-super-admin',
    error:
      "this key is not on the committee holding the company's account on the chain, and no change kept here names it joining, so nothing was read or kept. " +
      'Ask from a key on that committee, or once a super admin on it has signed a change that names this key.'
  };
}

/**
 * **THE GATE OF THE ROUTES OF A CHANGE OF THE COMMITTEE.** A request with no super admin header goes to the member gate;
 * one with it passes only as `whyNotLetIn` allows, and is otherwise answered with why and what lets it in.
 */
export const superAdminOrMember =
  (deps: SuperAdminGuardDeps): express.RequestHandler =>
  (req, res, next) => {
    const header = req.headers[SUPER_ADMIN_HEADER];
    if (header === undefined) {
      deps.member(req, res, next);
      return;
    }
    whyNotLetIn(deps, req, header).then(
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
