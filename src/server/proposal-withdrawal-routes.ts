import type express from 'express';
import { NothingWasSent } from 'vaults-core/core/jobs.js';
import { raiseByOf, type RaiseKind, raiseMayStillLandAt } from 'vaults-core/core/proposal-filing.js';
import {
  CANNOT_ASK_THE_CHAIN,
  chainHoldsIt,
  RAISE_ON_ITS_WAY,
  standingOf
} from 'vaults-core/core/proposal-standing.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { z } from 'zod';

import { versionOf } from '../db/postgres-store.js';
import type { ClosedOnChain } from './proposal-closed-on-chain.js';
import {
  answerASend,
  beforeSending,
  FILER,
  type ProposalRelayDeps,
  type RelaySteps,
  TX
} from './proposal-relay-steps.js';

/* This service cannot open a proposal to see its kind, so it waits as long as the longest raise may land. */
const UNOPENED: RaiseKind = 'governance';

/** Mounts the route a proposal is withdrawn through, by the call a device proved or, once the chain's time is past its deadline, with none. */
export function withdrawalRoutes(router: express.Router, deps: ProposalRelayDeps, steps: RelaySteps): void {
  const {
    json,
    requireProposal,
    proposalIn,
    actingSeat,
    onTheNewest,
    held,
    sendClaimed,
    parsed,
    relay,
    readTheChain,
    written
  } = steps;
  const gate = steps.proposalGate;

  /*
   * Returns only when no raise of a proposal the chain never held can land: the chain's time is past its signed deadline and
   * the history read after that time shows it never held it (the time is read first). Otherwise throws why, and until when.
   */
  const noRaiseCanLand = async (company: string, p: SealedProposal): Promise<void> => {
    const mayStillArrive = p.txRef
      ? `this proposal was sent from a device, as ${p.txRef}, and the chain does not show it yet, so it may still arrive`
      : "the chain does not show this proposal, and a raise of it sent straight from a signer's wallet may still arrive";
    const sendItAgain = p.txRef
      ? "Send it to the chain again from a signer's device - it is the same proposal, and the chain takes it once - " +
        'or withdraw it once the chain shows it'
      : 'If it was sent, withdraw it once the chain shows it';
    let raiseByMs: number;
    try {
      raiseByMs = Number(raiseByOf(p.createdAt, UNOPENED)) * 1000;
    } catch (e) {
      throw new Error(`${mayStillArrive}. ${messageOf(e)}, so it is not withdrawn here. ${sendItAgain}`, { cause: e });
    }
    const until = new Date(raiseByMs).toISOString();
    if (deps.chainTimeOf === undefined || deps.closedOnChain === undefined) {
      throw new Error(
        `${mayStillArrive} until ${until}, by the chain's time, and this service cannot read the chain's time and ` +
          `history to tell when that has passed, so it is not withdrawn here. ${sendItAgain}. Tell whoever runs this service`
      );
    }
    const chainNow = await deps.chainTimeOf(company).catch(() => undefined);
    if (typeof chainNow !== 'number' || !Number.isSafeInteger(chainNow) || chainNow <= 0) {
      throw new Error(
        `${mayStillArrive} until ${until}, by the chain's time, and the chain's time could not be read just now, so ` +
          'it is not withdrawn here. Try again in a minute'
      );
    }
    if (raiseMayStillLandAt(raiseByOf(p.createdAt, UNOPENED), chainNow))
      throw new Error(`${mayStillArrive} until ${until}, by the chain's time. ${sendItAgain}, or after that time`);
    const read = await deps.closedOnChain(company, p.chainId).catch((): ClosedOnChain => 'unknown');
    if (read === 'unknown') {
      throw new Error(
        "the chain's history could not be read to show whether this proposal ever reached it, so it is not " +
          'withdrawn here. Try again in a minute'
      );
    }
    if (read !== 'never') {
      throw new Error(
        'the chain shows this proposal reached it, so it is not withdrawn here. Read where it stands again'
      );
    }
  };

  /*
   * A proposal withdrawn: by the device's proven call when the chain holds it; otherwise here with no call, by the seat that
   * wrote it down, only once `noRaiseCanLand`, or a record closed here would sit beside an open proposal nothing can withdraw.
   */
  const stillWithdrawable = (p: SealedProposal): void => {
    if (p.status === 'executed') throw new Error('this proposal has been carried out, so there is nothing to withdraw');
    if (p.status === 'cancelled') throw new Error('this proposal is already withdrawn');
  };

  router.post('/api/accounts/:id/proposals/:proposal/cancel', deps.signedIn, json, ...gate, async (req, res) => {
    const b = parsed(res, z.object({ tx: TX.optional(), filer: FILER }).strict(), req.body, 'a withdrawal');
    if (b === null) return;
    await answerASend(
      req,
      res,
      async () => {
        const asked = steps.proposalAsked(req, res);
        const { id, scope } = asked;
        const { proposal, hold } = await beforeSending(async () => {
          const p = await requireProposal(scope, id);
          await actingSeat(asked, b.filer);
          stillWithdrawable(p);
          const h = chainHoldsIt(p, await readTheChain(scope));
          if (h === 'unknown') throw new Error(CANNOT_ASK_THE_CHAIN);
          if (h === 'absent' && !p.raisedAt) {
            if (p.filedBy !== undefined && p.filedBy.publicKey.toLowerCase() !== b.filer.toLowerCase()) {
              throw new Error(
                'another signer wrote this proposal down and the chain does not hold it, so only the signer who wrote ' +
                  'it down withdraws it: ask them'
              );
            }
            await noRaiseCanLand(scope.company, p);
          }
          if (h === 'absent' && (await sendClaimed(scope, `send ${id}`)))
            throw new Error(RAISE_ON_ITS_WAY.replace(/\.\s*$/u, ''));
          if (h === 'present' && b.tx === undefined) {
            throw new Error(
              "the chain holds this proposal, so withdrawing it is a call a signer's device proves, and this " +
                'request carries none'
            );
          }
          if (h === 'absent' && b.tx !== undefined) {
            throw new Error(
              'the chain does not hold this proposal, so there is no call to send: it is withdrawn without one'
            );
          }
          return { proposal: p, hold: h };
        });
        if (hold === 'present') {
          const claim = await beforeSending(() =>
            held(scope, `cancel ${id}`, 'this withdrawal', async (ops) => {
              stillWithdrawable(await proposalIn(ops, id));
              return null;
            })
          );
          try {
            await relay(scope.company, b.tx!, 'cancel', 'this withdrawal', claim.renewed);
          } finally {
            await claim.release();
          }
          const after = await readTheChain(scope);
          if (after === null || chainHoldsIt({ chainId: proposal.chainId }, after) !== 'absent') {
            return standingOf(await written(scope, id, after));
          }
          return standingOf(await onTheNewest(scope, id, (latest) => ({ ...latest, status: 'cancelled' })));
        }
        /* Not on the chain: read again in the transaction a send is claimed in, so a send that started meanwhile is not closed over. */
        const closed = await deps.store.at(scope).write(async (ops) => {
          const latest = await proposalIn(ops, id);
          stillWithdrawable(latest);
          if (latest.txRef !== proposal.txRef || latest.raisedAt || (await sendClaimed(scope, `send ${id}`, ops))) {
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
