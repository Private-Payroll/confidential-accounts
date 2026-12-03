import type express from 'express';
import { z } from 'zod';

import { acceptsTheInvitation } from '../core/invitation.js';
import { NothingWasSent } from '../core/jobs.js';
import { chainHoldsIt, notSentBecauseItIs, standingOf } from '../core/proposal-standing.js';
import {
  answerASend,
  beforeSending,
  FILER,
  HEX64,
  type ProposalRelayDeps,
  type RelaySteps,
  TX
} from './proposal-relay-steps.js';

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

  /** The proposal held for one send by a seat that may act, while the chain holds it open; `notOpen` is the refusal otherwise. */
  const heldOpenFor = (notOpen: string, req: express.Request, id: string, filer: string, hold: string, doing: string) =>
    beforeSending(async () => {
      const p = await requireProposal(id);
      await actingSeat(p.accountId, (req as { userId?: unknown }).userId, filer);
      if (p.status !== 'open' && p.status !== 'approved') throw new NothingWasSent(notSentBecauseItIs(p.status));
      const h = chainHoldsIt(p, p.raisedAt ? null : await readTheChain(p.accountId));
      if (h !== 'present') {
        throw new NothingWasSent(notOpen);
      }
      return held(p.accountId, hold, doing, async (ops) => {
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
        const { checked: accountId, ...claim } = await beforeSending(async () => {
          const invite = await deps.store.invitationById(id);
          if (
            invite === null ||
            invite.kind !== 'signer' ||
            !acceptsTheInvitation(b.acceptance, invite.acceptanceHash)
          ) {
            throw new NothingWasSent(
              'no invitation to a seat answers to this acceptance, so no seat was taken. Nothing was sent.'
            );
          }
          if (invite.revokedAt) throw new NothingWasSent(TAKEN_BACK);
          return held(invite.accountId, `seat ${id}`, 'taking this seat', async (ops) => {
            const now2 = await ops.invitationById(id);
            if (now2 === null || now2.revokedAt) throw new NothingWasSent(TAKEN_BACK);
            return invite.accountId;
          });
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
  router.post('/api/proposals/:id/carry', deps.signedIn, json, deps.ownsProposal, async (req, res) => {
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
            'setPolicyBar'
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
        const id = String(req.params.id);
        const { checked: proposal, ...claim } = await heldOpenFor(
          'the chain does not hold this proposal open, so there is nothing to carry out. Nothing was sent.',
          req,
          id,
          b.filer,
          `carry ${id}`,
          'carrying out this proposal'
        );
        try {
          await relay(proposal.accountId, b.tx, b.circuit, 'carrying out this proposal', claim.renewed);
        } finally {
          await claim.release();
        }
        const after = await readTheChain(proposal.accountId);
        if (after === null || after.openProposals.some((o) => o.id.toLowerCase() === proposal.chainId.toLowerCase())) {
          return standingOf(await written(id, after));
        }
        return standingOf(await onTheNewest(id, (latest) => ({ ...latest, status: 'executed', executedAt: now() })));
      },
      deps.recordRefusal
    );
  });

  /*
   * An approved run charged to its vault's period: the device works the running total out and the chain checks it. The run's
   * proposal stays open (charged, to be paid), so only where the chain was read is written here.
   */
  router.post('/api/proposals/:id/charge', deps.signedIn, json, deps.ownsProposal, async (req, res) => {
    const b = parsed(res, z.object({ tx: TX, filer: FILER }).strict(), req.body, 'a run to charge to its period');
    if (b === null) return;
    await answerASend(
      req,
      res,
      async () => {
        const id = String(req.params.id);
        const { checked: proposal, ...claim } = await heldOpenFor(
          "the chain does not hold this run's proposal open, so there is nothing to charge. Nothing was sent.",
          req,
          id,
          b.filer,
          `charge ${id}`,
          'charging this run to its period'
        );
        try {
          await relay(proposal.accountId, b.tx, 'clearRun', 'charging this run to its period', claim.renewed);
        } finally {
          await claim.release();
        }
        return standingOf(await written(id, await readTheChain(proposal.accountId)));
      },
      deps.recordRefusal
    );
  });
}
