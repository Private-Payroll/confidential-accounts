/** What every one of a company's proposal routes is built from: the store and ledger they read, and the steps they share. */
import express from 'express';
import { type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import type { Ledger, LedgerStatus } from 'vaults-core/core/ledger.js';
import { NothingWasSent, saysNothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { withTheChainsCount } from 'vaults-core/core/proposal-standing.js';
import type { WiringName } from 'vaults-core/core/provenance.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { messageOf, nameOf } from 'vaults-core/core/what-was-thrown.js';
import { ACTING_REFUSAL, actingSeatOf, type DirectorySeat } from 'vaults-core/midnight/seat-directory.js';
import type { FirstSecretRunParts } from 'vaults-core/midnight/vault-start.js';
import { z } from 'zod';

import { type CompanyOps, type PostgresStore, VersionMoved, versionOf } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf, PersonScopeOf } from '../db/scopes.js';
import { personSignedInOf } from './authed.js';
import type { ClosedOnChain } from './proposal-closed-on-chain.js';
import { companyScopeOf } from './request-scope.js';
import { CHAIN_UNREAD, DirectoryChainUnread, type DirectoryNow, type DirectoryOf } from './seat-directory-route.js';

/** What these routes need of the service's store: the plain half of each proposal, and nothing sealed is read. */
export type RelayStore = Pick<PostgresStore, 'at' | 'openInvitation' | 'invitation'>;

/** What these routes need of the ledger: one read of the account. */
export type RelayLedger = Pick<Ledger, 'status' | 'wiring'>;

export interface ProposalRelayDeps {
  readonly signedIn: express.RequestHandler;
  /** The company named in the path has the signed-in person as a member. */
  readonly member: express.RequestHandler;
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
  /**
   * A vault's secret run worked out again from its public parts with the account's and vault's own functions: its
   * identity, its payload and its root.
   */
  readonly firstSecretRunOf?: (
    vault: Hex,
    parts: FirstSecretRunParts
  ) => {
    readonly proposal: string;
    readonly payload: string;
    rootUnder(commitment: string): string;
  };
  /**
   * The vault's secret commitment on the chain now, all zero when it has none, and whether every signer's sealed copy
   * of the secret is written. Null when the chain did not answer.
   */
  readonly vaultSecretOf?: (vault: Hex) => Promise<{ readonly commitment: string; readonly started: boolean } | null>;
  /** How the chain closed a proposal, from the account's own history; absent, no record is closed from the chain. */
  readonly closedOnChain?: (accountId: string, chainId: string) => Promise<ClosedOnChain>;
  /**
   * The time of the chain's newest block, never this service's clock or a time a request gives. Without it, a proposal
   * that was sent and never seen on the chain is not withdrawn here.
   */
  readonly chainTimeOf?: (accountId: string) => Promise<number>;
}

/**
 * The filing key of the seat a device acts from, sent with every request. The seat is found from the signed-in person
 * and this key.
 */
export const FILER = z.string().regex(HEX64);

/**
 * Answers a request to change the records. A refusal by one of our own rules is final and says nothing was sent. Any
 * other failure may have come after the record was written, so it is never reported as a refusal.
 */
export async function answerAChange(
  req: express.Request,
  res: express.Response,
  change: () => Promise<unknown>,
  recordRefusal: ProposalRelayDeps['recordRefusal']
): Promise<void> {
  try {
    res.json(await change());
  } catch (e: unknown) {
    const reason = messageOf(e);
    const refused = saysNothingWasSent(e);
    recordRefusal(req.method, req.originalUrl, refused ? 422 : 502, nameOf(e), reason);
    if (refused) res.status(422).json({ nothingWasSent: true, error: reason });
    else res.status(502).json({ nothingWasSent: false, error: reason });
  }
}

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
   * Writes the result of `change` over the version in `read`, or one read now. If another write lands first, it is made
   * again on the newest, which is safe as it records a fact of the chain. Returning its input writes nothing.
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

  /** The proposal written down as the chain's history says it closed. */
  const closedAsRead = (
    scope: CompanyWriteScopeOf,
    id: string,
    read: Extract<ClosedOnChain, 'carried' | 'withdrawn'>
  ): Promise<SealedProposal> =>
    onTheNewest(scope, id, (latest) =>
      read === 'carried' ? { ...latest, status: 'executed', executedAt: now() } : { ...latest, status: 'cancelled' }
    );

  /** The chain read once, a failure of it reading as no answer. */
  const readTheChain = async (scope: CompanyWriteScopeOf): Promise<LedgerStatus | null> => {
    try {
      return await deps.ledger.status(scope.company);
    } catch {
      return null;
    }
  };

  /**
   * Returns the body when it has the shape the route takes; otherwise answers 400, saying nothing was sent, and returns
   * null.
   */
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
    closedAsRead,
    readTheChain,
    parsed
  };
}

export type RelaySteps = ReturnType<typeof relaySteps>;

export { HEX64 };
