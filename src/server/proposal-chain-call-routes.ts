import type express from 'express';
import { WRITE_OVERDUE_AFTER_MS } from 'vaults-core/core/chain-write-bound.js';
import { acceptsTheInvitation } from 'vaults-core/core/invitation.js';
import { NothingWasSent } from 'vaults-core/core/jobs.js';
import { chainHoldsIt, notSentBecauseItIs, standingOf } from 'vaults-core/core/proposal-standing.js';
import { z } from 'zod';

import type { CompanyWriteScopeOf, PersonScopeOf } from '../db/scopes.js';
import {
  answerASend,
  beforeSending,
  FILER,
  HEX64,
  type ProposalRelayDeps,
  type RelaySteps,
  TX
} from './proposal-relay-steps.js';
import { AnotherRequestHoldsIt, claimAt } from './send-claims.js';

/** Mounts the routes that relay one named call of the company's account: a seat taken, an approved change carried out, a run charged. */
export function chainCallRoutes(router: express.Router, deps: ProposalRelayDeps, steps: RelaySteps): void {
  const {
    json,
    now,
    requireProposal,
    proposalIn,
    actingSeat,
    onTheNewest,
    held,
    parsed,
    relay,
    readTheChain,
    written
  } = steps;
  const gate = steps.proposalGate;

  /** The proposal held for one send by a seat that may act, while the chain holds it open; `notOpen` is the refusal otherwise. */
  const heldOpenFor = (
    notOpen: string,
    asked: { readonly scope: CompanyWriteScopeOf; readonly person: PersonScopeOf; readonly id: string },
    filer: string,
    hold: string,
    doing: string
  ) =>
    beforeSending(async () => {
      const { scope, id } = asked;
      const p = await requireProposal(scope, id);
      await actingSeat(asked, filer);
      if (p.status !== 'open' && p.status !== 'approved') throw new NothingWasSent(notSentBecauseItIs(p.status));
      const h = chainHoldsIt(p, p.raisedAt ? null : await readTheChain(scope));
      if (h !== 'present') {
        throw new NothingWasSent(notOpen);
      }
      return held(scope, hold, doing, async (ops) => {
        const now2 = await proposalIn(ops, id);
        if (now2.status !== 'open' && now2.status !== 'approved')
          throw new NothingWasSent(notSentBecauseItIs(now2.status));
        return now2;
      });
    });

  /*
   * The invitee's own call taking the seat an invitation by address offered, relayed for whoever holds its acceptance; not
   * behind a seated signer, as the invitee is no member yet. The chain decides; only that circuit is relayed.
   */
  const TAKEN_BACK = 'this invitation was taken back, so its seat was not taken. Nothing was sent.';

  router.post('/api/invites/:id/seat', deps.signedIn, json, async (req, res) => {
    const b = parsed(
      res,
      z.object({ acceptance: z.string().regex(HEX64), tx: TX }).strict(),
      req.body,
      'a seat taken by invitation'
    );
    if (b === null) return;
    await answerASend(
      req,
      res,
      async () => {
        const id = String(req.params.id);
        const { accountId, claim } = await beforeSending(async () => {
          const opened = await deps.store.openInvitation(id);
          if (
            opened === null ||
            opened.invite.kind !== 'signer' ||
            !acceptsTheInvitation(b.acceptance, opened.invite.acceptanceHash)
          ) {
            throw new NothingWasSent(
              'no invitation to a seat answers to this acceptance, so no seat was taken. Nothing was sent.'
            );
          }
          if (opened.invite.revokedAt) throw new NothingWasSent(TAKEN_BACK);
          const seat = deps.store.invitation(opened.scope);
          const position = await seat.holdSeat(WRITE_OVERDUE_AFTER_MS);
          if (position === 'taken-back') throw new NothingWasSent(TAKEN_BACK);
          if (position === 'held-elsewhere') {
            throw new AnotherRequestHoldsIt(
              'taking this seat is being sent from another request right now, so it was not sent again. Nothing was sent.'
            );
          }
          return { accountId: opened.invite.accountId, claim: claimAt(seat, seat.seatKey, position) };
        });
        try {
          const sent = await relay(accountId, b.tx, 'seatInvited', 'taking this seat', claim.renewed);
          return { sent: true, txRef: sent.ref };
        } finally {
          await claim.release();
        }
      },
      deps.recordRefusal
    );
  });

  /* An approved governance proposal carried out by the call a device proved; written down as carried out once the chain no longer holds it. */
  router.post('/api/accounts/:id/proposals/:proposal/carry', deps.signedIn, json, ...gate, async (req, res) => {
    const b = parsed(
      res,
      z
        .object({
          tx: TX,
          circuit: z.enum([
            'removeSignerAndSetThreshold',
            'setThreshold',
            'setVaultThreshold',
            'setPolicy',
            'setPolicyBar',
            'rotateCompanyKeys'
          ]),
          filer: FILER
        })
        .strict(),
      req.body,
      'a change to carry out'
    );
    if (b === null) return;
    await answerASend(
      req,
      res,
      async () => {
        const asked = steps.proposalAsked(req, res);
        const { id, scope } = asked;
        const { checked: proposal, ...claim } = await heldOpenFor(
          'the chain does not hold this proposal open, so there is nothing to carry out. Nothing was sent.',
          asked,
          b.filer,
          `carry ${id}`,
          'carrying out this proposal'
        );
        try {
          await relay(scope.company, b.tx, b.circuit, 'carrying out this proposal', claim.renewed);
        } finally {
          await claim.release();
        }
        const after = await readTheChain(scope);
        if (after === null || after.openProposals.some((o) => o.id.toLowerCase() === proposal.chainId.toLowerCase())) {
          return standingOf(await written(scope, id, after));
        }
        return standingOf(
          await onTheNewest(scope, id, (latest) => ({ ...latest, status: 'executed', executedAt: now() }))
        );
      },
      deps.recordRefusal
    );
  });

  /*
   * An approved run charged to its vault's period: the device works the running total out and the chain checks it. The run's
   * proposal stays open (charged, to be paid), so only where the chain was read is written here.
   */
  router.post('/api/accounts/:id/proposals/:proposal/charge', deps.signedIn, json, ...gate, async (req, res) => {
    const b = parsed(res, z.object({ tx: TX, filer: FILER }).strict(), req.body, 'a run to charge to its period');
    if (b === null) return;
    await answerASend(
      req,
      res,
      async () => {
        const asked = steps.proposalAsked(req, res);
        const { id, scope } = asked;
        const claim = await heldOpenFor(
          "the chain does not hold this run's proposal open, so there is nothing to charge. Nothing was sent.",
          asked,
          b.filer,
          `charge ${id}`,
          'charging this run to its period'
        );
        try {
          await relay(scope.company, b.tx, 'clearRun', 'charging this run to its period', claim.renewed);
        } finally {
          await claim.release();
        }
        return standingOf(await written(scope, id, await readTheChain(scope)));
      },
      deps.recordRefusal
    );
  });
}
