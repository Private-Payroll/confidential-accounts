import type express from 'express';
import { NothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { raiseByOf, type RaiseKind, raiseMayStillLandAt } from 'vaults-core/core/proposal-filing.js';
import { CANNOT_ASK_THE_CHAIN, chainHoldsIt, standingOf } from 'vaults-core/core/proposal-standing.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { z } from 'zod';

import { versionOf } from '../db/postgres-store.js';
import type { ClosedOnChain } from './proposal-closed-on-chain.js';
import { answerAChange, FILER, type ProposalRelayDeps, type RelaySteps } from './proposal-relay-steps.js';

/* This service cannot open a proposal to see its kind, so it assumes the kind whose raise may take longest to land. */
const UNOPENED: RaiseKind = 'governance';

/** A withdrawal one of these rules refused: nothing was written and nothing was sent. */
const notWithdrawn = (why: string, options?: ErrorOptions): NothingWasSent =>
  new NothingWasSent(`${why}. Nothing was sent.`, options);

/**
 * Adds the route that withdraws a proposal from the records alone. The chain must never have held it, and the chain's
 * time must be past its deadline.
 */
export function withdrawalRoutes(router: express.Router, deps: ProposalRelayDeps, steps: RelaySteps): void {
  const { json, requireProposal, proposalIn, actingSeat, parsed, readTheChain } = steps;
  const gate = steps.proposalGate;

  /* Returns only when no raise of this proposal can still land: the chain's time is past its signed deadline, and the
   * history, read after it, never held the proposal. Otherwise throws the reason, and until when one may land. */
  const noRaiseCanLand = async (company: string, p: SealedProposal): Promise<void> => {
    const mayStillArrive = 'the chain does not show this proposal, and a raise of it may still arrive';
    const sendItAgain = 'If it was sent, withdraw it once the chain shows it';
    let raiseByMs: number;
    try {
      raiseByMs = Number(raiseByOf(p.createdAt, UNOPENED)) * 1000;
    } catch (e) {
      throw notWithdrawn(`${mayStillArrive}. ${messageOf(e)}, so it is not withdrawn here. ${sendItAgain}`, {
        cause: e
      });
    }
    const until = new Date(raiseByMs).toISOString();
    if (deps.chainTimeOf === undefined || deps.closedOnChain === undefined) {
      throw notWithdrawn(
        `${mayStillArrive} until ${until}, by the chain's time, and this service cannot read the chain's time and ` +
          `history to tell when that has passed, so it is not withdrawn here. ${sendItAgain}. Tell whoever runs this service`
      );
    }
    const chainNow = await deps.chainTimeOf(company).catch(() => undefined);
    if (typeof chainNow !== 'number' || !Number.isSafeInteger(chainNow) || chainNow <= 0) {
      throw notWithdrawn(
        `${mayStillArrive} until ${until}, by the chain's time, and the chain's time could not be read just now, so ` +
          'it is not withdrawn here. Try again in a minute'
      );
    }
    if (raiseMayStillLandAt(raiseByOf(p.createdAt, UNOPENED), chainNow))
      throw notWithdrawn(`${mayStillArrive} until ${until}, by the chain's time. ${sendItAgain}, or after that time`);
    const read = await deps.closedOnChain(company, p.chainId).catch((): ClosedOnChain => 'unknown');
    if (read === 'unknown') {
      throw notWithdrawn(
        "the chain's history could not be read to show whether this proposal ever reached it, so it is not " +
          'withdrawn here. Try again in a minute'
      );
    }
    if (read !== 'never') {
      throw notWithdrawn(
        'the chain shows this proposal reached it, so it is not withdrawn here. Read where it stands again'
      );
    }
  };

  /*
   * A proposal withdrawn from the records by the seat that wrote it down, only once `noRaiseCanLand`: a record closed here
   * would otherwise sit beside an open proposal nothing can withdraw. One the chain holds is withdrawn on the chain.
   */
  const stillWithdrawable = (p: SealedProposal): void => {
    if (p.status === 'executed')
      throw notWithdrawn('this proposal has been carried out, so there is nothing to withdraw');
    if (p.status === 'cancelled') throw notWithdrawn('this proposal is already withdrawn');
  };

  router.post('/api/accounts/:id/proposals/:proposal/cancel', deps.signedIn, json, ...gate, async (req, res) => {
    const b = parsed(res, z.object({ filer: FILER }).strict(), req.body, 'a withdrawal');
    if (b === null) return;
    await answerAChange(
      req,
      res,
      async () => {
        const asked = steps.proposalAsked(req, res);
        const { id, scope } = asked;
        const p = await requireProposal(scope, id);
        await actingSeat(asked, b.filer);
        stillWithdrawable(p);
        const h = chainHoldsIt(p, await readTheChain(scope));
        if (h === 'unknown') throw notWithdrawn(CANNOT_ASK_THE_CHAIN);
        if (h === 'present') {
          throw notWithdrawn(
            "the chain holds this proposal, so it is withdrawn on the chain, by the signer's own wallet"
          );
        }
        if (!p.raisedAt) {
          if (p.filedBy !== undefined && p.filedBy.publicKey.toLowerCase() !== b.filer.toLowerCase()) {
            throw notWithdrawn(
              'another signer wrote this proposal down and the chain does not hold it, so only the signer who wrote ' +
                'it down withdraws it: ask them'
            );
          }
          await noRaiseCanLand(scope.company, p);
        }
        /*
         * Read again in the transaction that closes it, so a proposal seen on the chain in the meantime is not closed.
         */
        const closed = await deps.store.at(scope).write(async (ops) => {
          const latest = await proposalIn(ops, id);
          stillWithdrawable(latest);
          if (latest.raisedAt) {
            throw new NothingWasSent(
              'this proposal was sent to the chain while it was being withdrawn, so it is not withdrawn here. ' +
                'Nothing was withdrawn. Try again, and the chain will be asked again.'
            );
          }
          const next: SealedProposal = { ...latest, status: 'cancelled' };
          await ops.putProposal(next, versionOf(latest));
          return next;
        });
        return standingOf(closed);
      },
      deps.recordRefusal
    );
  });
}
