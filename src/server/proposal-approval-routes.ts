import type express from 'express';
import { z } from 'zod';

import type { Hex } from '../core/crypto.js';
import { NothingWasSent } from '../core/jobs.js';
import { type ProposalStanding, standingOf } from '../core/proposal-standing.js';
import type { SealedProposal } from '../core/types.js';
import { versionOf } from '../db/postgres-store.js';
import {
  answerASend,
  beforeSending,
  FILER,
  HEX64,
  type ProposalRelayDeps,
  type RelaySteps,
  TX
} from './proposal-relay-steps.js';

/** One seat's signature over a removal's retirement: the directory version it was made over, the seat's filing key and the signature. */
const RETIREMENT_SIGNATURE = z
  .object({
    signedFor: z.number().int().min(1).max(1_000_000),
    publicKey: z.string().regex(HEX64),
    signature: z.string().regex(/^[0-9a-f]{128}$/u)
  })
  .strict();
/** The most directory versions one seat's retirement signatures are kept for, newest first: enough for honest re-signing, too few to crowd out another seat. */
const VERSIONS_KEPT_PER_SEAT = 4;

/** Mounts the routes a signer's approval, and the retirement signatures that ride with it, are sent and kept through. */
export function approvalRoutes(router: express.Router, deps: ProposalRelayDeps, steps: RelaySteps): void {
  const { json, requireProposal, proposalIn, actingSeat, onTheNewest, held, parsed, relay, readTheChain, written } =
    steps;
  const gate = steps.proposalGate;
  /*
   * Keeps a retirement signature beside its proposal under the signed-in seat's own filing key, replacing its earlier one for
   * that version: kept and served as given, since this service judges no signature and every device checks each.
   */
  const withRetirementSignature = (p: SealedProposal, kept: z.infer<typeof RETIREMENT_SIGNATURE>): SealedProposal => {
    const all = [
      ...(p.retirementSignatures ?? []).filter((x) => x.signedFor !== kept.signedFor || x.publicKey !== kept.publicKey),
      { ...kept, publicKey: kept.publicKey as Hex, signature: kept.signature as Hex }
    ];
    const newest = all
      .filter((x) => x.publicKey === kept.publicKey)
      .map((x) => x.signedFor)
      .sort((a, b) => b - a)
      .slice(0, VERSIONS_KEPT_PER_SEAT);
    return {
      ...p,
      retirementSignatures: all.filter((x) => x.publicKey !== kept.publicKey || newest.includes(x.signedFor))
    };
  };

  /* One approval as a signer's device built and proved it; the chain counts one per signer, and the answer is the standing read after. */
  router.post(
    '/api/accounts/:id/proposals/:proposal/approve',
    deps.signedIn,
    json,
    deps.refuseSigningSecret,
    ...gate,
    async (req, res) => {
      const b = parsed(
        res,
        z.object({ tx: TX, filer: FILER, retirement: RETIREMENT_SIGNATURE.optional() }).strict(),
        req.body,
        'an approval to send'
      );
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
            if (b.retirement !== undefined && b.retirement.publicKey !== b.filer) {
              throw new NothingWasSent(
                'the retirement signature this approval carries is not under the key of the seat sending it. Nothing was sent.'
              );
            }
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
              /* Kept before the approval is relayed: an approval the chain counted is never answered as refused for its signature. */
              if (b.retirement !== undefined)
                await ops.putProposal(withRetirementSignature(p, b.retirement), versionOf(p));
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

  /* A retirement signed again over the next directory version, with no approval sent; kept whatever the status, as a carried-out removal still needs it. */
  router.post('/api/accounts/:id/proposals/:proposal/retirement', deps.signedIn, json, ...gate, async (req, res) => {
    const b = parsed(
      res,
      z.object({ signature: RETIREMENT_SIGNATURE, filer: FILER }).strict(),
      req.body,
      'a retirement signature'
    );
    if (b === null) return;
    await answerASend(
      req,
      res,
      async () => {
        const asked = steps.proposalAsked(req, res);
        const { id, scope } = asked;
        await beforeSending(async () => {
          const p = await requireProposal(scope, id);
          await actingSeat(asked, b.filer);
          if (b.signature.publicKey !== b.filer) {
            throw new NothingWasSent(
              'this retirement signature is not under the key of the seat sending it. Nothing was sent.'
            );
          }
          if (p.status === 'cancelled')
            throw new NothingWasSent('this proposal was withdrawn, so its retirement is not signed. Nothing was sent.');
        });
        return standingOf(await onTheNewest(scope, id, (p) => withRetirementSignature(p, b.signature)));
      },
      deps.recordRefusal
    );
  });

  /* Where a proposal stands on the chain now, read and written down; sends nothing, so a device asks here until its approval is counted. */
  router.post('/api/accounts/:id/proposals/:proposal/standing', deps.signedIn, json, ...gate, async (req, res) => {
    if (parsed(res, z.object({}).strict(), req.body, 'a question about a proposal') === null) return;
    const { id, scope } = steps.proposalAsked(req, res);
    const p = await requireProposal(scope, id);
    const answer: ProposalStanding = standingOf(await written(scope, p.id, await readTheChain(scope)));
    res.json(answer);
  });
}
