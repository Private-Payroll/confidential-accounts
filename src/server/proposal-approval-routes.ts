import type express from 'express';
import { NothingWasSent } from 'vaults-core/core/jobs.js';
import { type ProposalStanding, standingOf } from 'vaults-core/core/proposal-standing.js';
import { z } from 'zod';

import {
  answerASend,
  beforeSending,
  FILER,
  type ProposalRelayDeps,
  type RelaySteps,
  TX
} from './proposal-relay-steps.js';

/** Mounts the routes a signer's approval is sent through, and a proposal's standing read. */
export function approvalRoutes(router: express.Router, deps: ProposalRelayDeps, steps: RelaySteps): void {
  const { json, requireProposal, proposalIn, actingSeat, held, parsed, relay, readTheChain, written } = steps;
  const gate = steps.proposalGate;
  /* One approval as a signer's device built and proved it; the chain counts one per signer, and the answer is the standing read after. */
  router.post(
    '/api/accounts/:id/proposals/:proposal/approve',
    deps.signedIn,
    json,
    deps.refuseSigningSecret,
    ...gate,
    async (req, res) => {
      const b = parsed(res, z.object({ tx: TX, filer: FILER }).strict(), req.body, 'an approval to send');
      if (b === null) return;
      await answerASend(
        req,
        res,
        async () => {
          const asked = steps.proposalAsked(req, res);
          const { id, scope } = asked;
          const claim = await beforeSending(async () => {
            await requireProposal(scope, id);
            const seat = await actingSeat(asked, b.filer);
            return held(scope, `approve ${id} ${seat.seat}`, 'this approval', async (ops) => {
              const p = await proposalIn(ops, id);
              if (p.status === 'executed')
                throw new NothingWasSent(
                  'this proposal has been carried out, so it takes no approvals. Nothing was sent.'
                );
              if (p.status === 'blocked')
                throw new NothingWasSent(
                  "this company's own policy stopped this proposal, so it takes no approvals. Nothing was sent."
                );
              if (p.status === 'cancelled') {
                throw new NothingWasSent(
                  'this proposal was withdrawn, so it takes no approvals - including if it has since appeared on ' +
                    'chain, because what replaced it may pay the same people. Nothing was sent.'
                );
              }
              return p;
            });
          });
          try {
            await relay(scope.company, b.tx, 'approve', 'this approval', claim.renewed);
          } finally {
            await claim.release();
          }
          return standingOf(await written(scope, id, await readTheChain(scope)));
        },
        deps.recordRefusal
      );
    }
  );

  /* Where a proposal stands on the chain now, read and written down; sends nothing, so a device asks here until its approval is counted. */
  router.post('/api/accounts/:id/proposals/:proposal/standing', deps.signedIn, json, ...gate, async (req, res) => {
    if (parsed(res, z.object({}).strict(), req.body, 'a question about a proposal') === null) return;
    const { id, scope } = steps.proposalAsked(req, res);
    const p = await requireProposal(scope, id);
    const answer: ProposalStanding = standingOf(await written(scope, p.id, await readTheChain(scope)));
    res.json(answer);
  });
}
