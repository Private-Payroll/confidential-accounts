/**
 * What every one of a company's proposal routes is built from: the store and ledger they read, the steps they share, and
 * the answer to a send that says whether anything was sent.
 */
import express from 'express';
import { z } from 'zod';

import { WRITE_OVERDUE_AFTER_MS } from '../core/chain-write-bound.js';
import type { Hex } from '../core/crypto.js';
import { NothingWasSent, saysNothingWasSent } from '../core/jobs.js';
import type { Ledger, LedgerStatus } from '../core/ledger.js';
import { withTheChainsCount } from '../core/proposal-standing.js';
import type { WiringName } from '../core/provenance.js';
import type { SealedProposal } from '../core/types.js';
import { messageOf, nameOf } from '../core/what-was-thrown.js';
import { type CompanyOps, type PostgresStore, VersionMoved, versionOf } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf, PersonScopeOf } from '../db/scopes.js';
import { ACTING_REFUSAL, actingSeatOf, type DirectorySeat } from '../midnight/seat-directory.js';
import { feeAnswerCodeOf } from '../midnight/sponsor.js';
import type { FirstSecretRunParts } from '../midnight/vault-start.js';
import { personSignedInOf } from './authed.js';
import type { ClosedOnChain } from './proposal-closed-on-chain.js';
import { companyScopeOf } from './request-scope.js';
import { CHAIN_UNREAD, DirectoryChainUnread, type DirectoryNow, type DirectoryOf } from './seat-directory-route.js';
import { AnotherRequestHoldsIt, answerHeld, type Claim, claimAt } from './send-claims.js';

/** What these routes need of the service's store: the plain half of each proposal, and nothing sealed is read. */
export type RelayStore = Pick<PostgresStore, 'at' | 'openInvitation' | 'invitation'>;

/** What these routes need of the ledger: one read of the account, and the one door for a call a device proved. */
export type RelayLedger = Pick<Ledger, 'status' | 'wiring'> & Partial<Pick<Ledger, 'submitProvenCall'>>;

export interface ProposalRelayDeps {
  readonly signedIn: express.RequestHandler;
  /** The company named in the path has the signed-in person as a member. */
  readonly member: express.RequestHandler;
  /** Refuses, by name, a body that still carries a signing secret. */
  readonly refuseSigningSecret: express.RequestHandler;
  readonly store: RelayStore;
  readonly ledger: RelayLedger;
  readonly directoryOf: DirectoryOf;
  readonly recordRefusal: (method: string, path: string, status: number, kind: string, reason: string) => void;
  readonly now?: () => string;
  /** The wiring a run filed with a raise is kept under. */
  readonly wiring: () => WiringName;
  /** The contract's own identity of a proposal from its payload, salt and vault (never the reserved no-vault value). */
  readonly proposalIdOf: (payloadHash: string, salt: string, vault?: string) => string;
  /** A vault's adoption proposal, its identity and payload, as the account's own functions make it (`adoptionRoundOf`). */
  readonly adoptionOf?: (vault: Hex, again?: Hex) => { readonly proposal: string; readonly payload: string };
  /** The vaults the company's account lists on the chain now: the ones it adopted. Null when the chain did not answer. */
  readonly vaultsAdopted?: (accountId: string) => Promise<readonly string[] | null>;
  /** A vault's secret run made again from its public parts, as the account's and vault's functions make it: identity, payload, root. */
  readonly firstSecretRunOf?: (
    vault: Hex,
    parts: FirstSecretRunParts
  ) => {
    readonly proposal: string;
    readonly payload: string;
    rootUnder(commitment: string): string;
  };
  /** The vault's secret commitment on the chain now (all zero while none) and whether it is started; null when the chain did not answer. */
  readonly vaultSecretOf?: (vault: Hex) => Promise<{ readonly commitment: string; readonly started: boolean } | null>;
  /** How the chain closed a proposal, from the account's own history; absent, no record is closed from the chain. */
  readonly closedOnChain?: (accountId: string, chainId: string) => Promise<ClosedOnChain>;
  /**
   * The chain's own time (its newest block), never this service's clock or a request's; absent, a proposal sent and never
   * seen is not withdrawn here.
   */
  readonly chainTimeOf?: (accountId: string) => Promise<number>;
}

/** A vault, an asset or a token: thirty-two bytes as sixty-four lower-case hexadecimal characters. */
export const HEX64 = /^[0-9a-f]{64}$/u;
/** The filing key of the seat a device acts from, which it sends with every relay: the seat is found by its person and this key. */
export const FILER = z.string().regex(HEX64);
/** One proven transaction, as base64, held under the body limit. */
export const TX = z.string().min(1).max(1_000_000);

/** Answers a send: 409 while another request holds it, 422 when refused before the chain got it, 502 from the send on (it may have landed). */
export async function answerASend(
  req: express.Request,
  res: express.Response,
  send: () => Promise<unknown>,
  recordRefusal: ProposalRelayDeps['recordRefusal']
): Promise<void> {
  try {
    res.json(await send());
  } catch (e: unknown) {
    if (e instanceof AnotherRequestHoldsIt) {
      recordRefusal(req.method, req.originalUrl, 409, e.name, e.message);
      answerHeld(res, e.message);
      return;
    }
    const nothing = saysNothingWasSent(e);
    const reason = messageOf(e);
    const code = nothing ? feeAnswerCodeOf(e) : null;
    recordRefusal(req.method, req.originalUrl, nothing ? 422 : 502, nameOf(e), reason);
    res
      .status(nothing ? 422 : 502)
      .json({ nothingWasSent: nothing, error: reason, ...(code === null ? {} : { code }) });
  }
}

/** A refusal before anything is sent is marked so, whatever threw it. */
export const beforeSending = async <T>(check: () => Promise<T> | T): Promise<T> => {
  try {
    return await check();
  } catch (e) {
    if (saysNothingWasSent(e)) throw e;
    throw new NothingWasSent(`${messageOf(e).replace(/\.\s*$/u, '')}. Nothing was sent.`);
  }
};

/** The steps of one company's proposal routes: built once from the deployment's parts and handed to each route file. */
export function relaySteps(deps: ProposalRelayDeps) {
  const json = express.json({ limit: '2mb' });
  const now = deps.now ?? (() => new Date().toISOString());

  const found = (p: SealedProposal | null): SealedProposal => {
    if (p === null) throw new NothingWasSent('this company holds no proposal by that name. Nothing was sent.');
    return p;
  };
  const requireProposal = async (scope: CompanyWriteScopeOf, id: string): Promise<SealedProposal> =>
    found(await deps.store.at(scope).read((r) => r.getProposal(id)));
  /** Lets the request on only when the proposal its path names is the checked company's; any other is not found. */
  const proposalOfTheCompany: express.RequestHandler = (req, res, next) => {
    deps.store
      .at(companyScopeOf(res))
      .read((r) => r.getProposal(String(req.params.proposal)))
      .then(
        (p) => (p === null ? res.status(404).json({ error: 'not found' }) : next()),
        (e: unknown) => next(e)
      );
  };
  /** The scope the company check made for this request, and the person the sign-in check admitted. */
  const checkedOf = (res: express.Response) => ({ scope: companyScopeOf(res), person: personSignedInOf(res) });
  /** The proposal a route's path names, with the scope and the person the checks made for it. */
  const proposalAsked = (req: express.Request, res: express.Response) => ({
    id: String(req.params.proposal),
    ...checkedOf(res)
  });
  /** The company check, then the proposal's: every route on one proposal of a company passes both. */
  const proposalGate: express.RequestHandler[] = [deps.member, proposalOfTheCompany];
  /** The proposal as the company's open transaction reads it. */
  const proposalIn = async (ops: CompanyOps, id: string): Promise<SealedProposal> => found(await ops.getProposal(id));

  /* The seat the signed-in person acts from now, by the filing key their device sent, or a refusal that sent nothing. */
  const actingSeat = async (
    { scope, person }: { readonly scope: CompanyWriteScopeOf; readonly person: PersonScopeOf },
    filer: string,
    noEntry?: string
  ): Promise<DirectorySeat> => {
    let held: DirectoryNow;
    try {
      held = await deps.directoryOf(scope);
    } catch (e) {
      if (!(e instanceof DirectoryChainUnread)) throw e;
      throw new NothingWasSent(`${CHAIN_UNREAD(e)}. Nothing was sent.`);
    }
    const seat = actingSeatOf(held.dir, held.chain?.seats ?? null, person.person, filer as Hex);
    if (seat === 'no-entry' && noEntry !== undefined) throw new NothingWasSent(noEntry);
    if (typeof seat === 'string') throw new NothingWasSent(`${ACTING_REFUSAL[seat]}. Nothing was sent.`);
    return seat;
  };

  /**
   * Writes what `change` makes of the proposal, on the version of `read` (or of a read now); a fact of the chain or of a
   * send, so when another write lands first it is made again on the newest. A change that returns its input writes nothing.
   */
  const onTheNewest = async (
    scope: CompanyWriteScopeOf,
    id: string,
    change: (p: SealedProposal) => SealedProposal,
    read?: SealedProposal
  ): Promise<SealedProposal> => {
    let latest = read ?? (await requireProposal(scope, id));
    for (;;) {
      const next = change(latest);
      if (next === latest) return latest;
      try {
        await deps.store.at(scope).write((ops) => ops.putProposal(next, versionOf(latest)));
        return next;
      } catch (e) {
        if (!(e instanceof VersionMoved)) throw e;
        latest = await requireProposal(scope, id);
      }
    }
  };

  /** The proposal as it is now with what `status` says of it, written down when that is news. */
  const written = (scope: CompanyWriteScopeOf, id: string, status: LedgerStatus | null): Promise<SealedProposal> =>
    onTheNewest(scope, id, (p) => withTheChainsCount(p, status, now()));

  /** The chain read once, a failure of it reading as no answer. */
  const readTheChain = async (scope: CompanyWriteScopeOf): Promise<LedgerStatus | null> => {
    try {
      return await deps.ledger.status(scope.company);
    } catch {
      return null;
    }
  };

  /** The one door for a call a device proved; a deployment without it sent nothing. */
  const relay = async (company: string, tx: string, circuit: string, what: string, renewed: Claim['renewed']) => {
    if (typeof deps.ledger.submitProvenCall !== 'function') {
      throw new NothingWasSent(
        `this deployment does not send transactions proved on a device, so ${what} was not sent. Nothing was sent.`
      );
    }
    return deps.ledger.submitProvenCall(company, new Uint8Array(Buffer.from(tx, 'base64')), circuit, {
      started: renewed
    });
  };

  /* Runs `check` and claims `key` in one of the company's transactions, so a second request for the same send, on any */
  /* instance, is refused rather than sent beside it; released once the send's outcome is written down. */
  const held = async <T>(
    scope: CompanyWriteScopeOf,
    key: string,
    what: string,
    check: (ops: CompanyOps) => Promise<T>
  ): Promise<{ readonly checked: T } & Claim> => {
    const company = deps.store.at(scope);
    const { checked, at } = await company.write(async (ops) => {
      const value = await check(ops);
      const position = await ops.takeClaim(key, WRITE_OVERDUE_AFTER_MS);
      if (position === null) {
        throw new AnotherRequestHoldsIt(
          `${what} is being sent from another request right now, so it was not sent again. Nothing was sent.`
        );
      }
      return { checked: value, at: position };
    });
    return { checked, ...claimAt(company, key, at) };
  };

  /** Whether a send of `key` is claimed now, by a claim that has not lapsed: read in `ops`'s transaction when given. */
  const sendClaimed = (scope: CompanyWriteScopeOf, key: string, ops?: CompanyOps): Promise<boolean> =>
    ops === undefined
      ? deps.store.at(scope).read((r) => r.claimHeld(key, WRITE_OVERDUE_AFTER_MS))
      : ops.claimHeld(key, WRITE_OVERDUE_AFTER_MS);

  /** A body that is not the one shape a route takes is refused as sending nothing. */
  const parsed = <T>(res: express.Response, schema: z.ZodType<T>, body: unknown, what: string): T | null => {
    const b = schema.safeParse(body ?? {});
    if (!b.success) {
      res.status(400).json({ nothingWasSent: true, error: `this request does not carry ${what}. Nothing was sent.` });
      return null;
    }
    return b.data;
  };

  return {
    json,
    now,
    requireProposal,
    proposalGate,
    checkedOf,
    proposalAsked,
    proposalIn,
    actingSeat,
    onTheNewest,
    written,
    readTheChain,
    relay,
    held,
    sendClaimed,
    parsed
  };
}

export type RelaySteps = ReturnType<typeof relaySteps>;
