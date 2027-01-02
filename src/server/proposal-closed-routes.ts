import type express from 'express';
import type { Hex } from 'vaults-core/core/crypto.js';
import { chainHoldsIt, type ProposalStanding, standingOf } from 'vaults-core/core/proposal-standing.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { z } from 'zod';

import type { ClosedOnChain } from './proposal-closed-on-chain.js';
import { FILER, HEX64, type ProposalRelayDeps, type RelaySteps } from './proposal-relay-steps.js';
import { companyScopeOf } from './request-scope.js';

/**
 * The public parts of a secret run, as the call that set the vault's secret disclosed them. `previous` is given only
 * when that call replaced a secret.
 */
const SECRET_RUN_PARTS = z
  .object({
    root: z.string().regex(HEX64),
    opensAt: z.string().regex(/^[0-9]{1,20}$/u),
    closesAt: z.string().regex(/^[0-9]{1,20}$/u),
    salt: z.string().regex(HEX64),
    nonce: z.string().regex(HEX64),
    copiesRoot: z.string().regex(HEX64),
    count: z.string().regex(/^[0-9]{1,20}$/u),
    previous: z.string().regex(HEX64).optional()
  })
  .strict();

/**
 * Adds the routes that record where a proposal stands, from this service's own read of the chain. None of them sends
 * anything.
 */
export function closedRoutes(router: express.Router, deps: ProposalRelayDeps, steps: RelaySteps): void {
  const { json, now, requireProposal, actingSeat, onTheNewest, parsed, readTheChain, written } = steps;
  const gate = steps.proposalGate;

  /*
   * Reads where a proposal stands on the chain now and records it. A device calls this to tell the service that the
   * chain moved.
   */
  router.post('/api/accounts/:id/proposals/:proposal/standing', deps.signedIn, json, ...gate, async (req, res) => {
    if (parsed(res, z.object({}).strict(), req.body, 'a question about a proposal') === null) return;
    const { id, scope } = steps.proposalAsked(req, res);
    const p = await requireProposal(scope, id);
    const answer: ProposalStanding = standingOf(await written(scope, p.id, await readTheChain(scope)));
    res.json(answer);
  });

  /** A refusal answered with nothing sent. */
  const refusing = (res: express.Response) => (status: number, error: string) => {
    res.status(status).json({ nothingWasSent: true, error });
  };
  /** The proposal the path names, once the filer is a seat that may act for its company; null once refused. */
  const proposalTheSeatMayActOn = async (
    req: express.Request,
    res: express.Response,
    filer: string
  ): Promise<SealedProposal | null> => {
    const asked = steps.proposalAsked(req, res);
    const p = await requireProposal(asked.scope, asked.id);
    const refuse = refusing(res);
    try {
      await actingSeat(asked, filer);
    } catch (e) {
      refuse(403, messageOf(e));
      return null;
    }
    return p;
  };

  /** What will tell whether the chain shows the vault's adoption or secret run done; undefined once refused. */
  const shownOnTheChain = (
    company: string,
    p: SealedProposal,
    b: { run?: z.infer<typeof SECRET_RUN_PARTS>; again?: string },
    vault: Hex,
    refuse: (status: number, error: string) => void
  ): (() => Promise<string | null>) | undefined => {
    let shown: () => Promise<string | null>;
    if (b.run === undefined) {
      if (deps.adoptionOf === undefined || deps.vaultsAdopted === undefined) {
        refuse(
          409,
          'this service cannot check which vaults the company adopted, so it does not mark the adoption done. The vault is not affected. ' +
            'Tell whoever runs this service'
        );
        return;
      }
      const round = deps.adoptionOf(vault, b.again?.toLowerCase() as Hex | undefined);
      if (
        round.proposal.toLowerCase() !== p.chainId.toLowerCase() ||
        round.payload.toLowerCase() !== p.digest.toLowerCase()
      ) {
        refuse(
          409,
          'this proposal is not the adoption of that vault, so it is not marked done here. The vault is not affected'
        );
        return;
      }
      const vaultsAdopted = deps.vaultsAdopted;
      shown = async () => {
        const adopted = await vaultsAdopted(company).catch(() => null);
        if (adopted === null) return null;
        return adopted.some((v) => v.toLowerCase() === vault)
          ? 'shown'
          : "the service's read of the chain does not show this vault adopted yet, so it does not mark the adoption done. The vault is not affected. " +
              'Press again in a minute';
      };
    } else {
      if (deps.firstSecretRunOf === undefined || deps.vaultSecretOf === undefined) {
        refuse(
          409,
          'this service cannot check which secret a vault holds, so it does not mark the secret run done. The vault is not affected. ' +
            'Tell whoever runs this service'
        );
        return;
      }
      const made = deps.firstSecretRunOf(vault, b.run);
      if (
        made.proposal.toLowerCase() !== p.chainId.toLowerCase() ||
        made.payload.toLowerCase() !== p.digest.toLowerCase()
      ) {
        refuse(
          409,
          'this proposal is not the secret run of that vault with those parts, so it is not marked done here. The vault is not affected'
        );
        return;
      }
      const vaultSecretOf = deps.vaultSecretOf;
      const root = b.run.root.toLowerCase();
      shown = async () => {
        const read = await vaultSecretOf(vault).catch(() => null);
        if (read === null) return null;
        const held = read.commitment;
        if (!/[1-9a-f]/u.test(held.toLowerCase())) {
          return (
            "the service's read of the chain does not show this vault's secret set yet, so it does not mark the secret run done. " +
            'The vault is not affected. Press again in a minute'
          );
        }
        if (made.rootUnder(held.toLowerCase()).toLowerCase() !== root) {
          return 'the secret this vault holds on the chain is not the one this run sets, so the run is not marked done. The vault is not affected';
        }
        return read.started
          ? 'shown'
          : "the service's read of the chain shows this vault's secret set and not every signer's sealed copy of it written, so the " +
              'secret run is not marked done until it is. The vault is not affected. Approving it again from the wallet writes the copies';
      };
    }
    return shown;
  };

  /* Records that the chain carried out a vault's adoption or secret run. It needs a seat that may act, the chain
   * showing the work done, and the proposal no longer open by this server's own read, which alone is not enough. */
  router.post('/api/accounts/:id/proposals/:proposal/carried', deps.signedIn, json, ...gate, async (req, res) => {
    const b = parsed(
      res,
      z
        .object({
          vault: z.string().regex(HEX64),
          filer: FILER,
          run: SECRET_RUN_PARTS.optional(),
          again: z.string().regex(HEX64).optional()
        })
        .strict(),
      req.body,
      "a vault's adoption or secret run carried out on the chain"
    );
    if (b === null) return;
    const p = await proposalTheSeatMayActOn(req, res, b.filer);
    if (p === null) return;
    const refuse = refusing(res);
    if (p.status === 'executed') {
      res.json(standingOf(p));
      return;
    }
    const vault = b.vault.toLowerCase() as Hex;
    const what = b.run === undefined ? 'adoption' : 'secret run';
    const scope = companyScopeOf(res);
    const shown = shownOnTheChain(scope.company, p, b, vault, refuse);
    if (shown === undefined) return;
    if (p.status !== 'open' && p.status !== 'approved') {
      refuse(
        409,
        `this ${what} is ${p.status} in the company's proposals, so it is not marked done. The vault is not affected`
      );
      return;
    }
    /*
     * This service never saw this proposal raised, so the account's own history must show that this very proposal was
     * carried out.
     */
    const history = async (): Promise<ClosedOnChain> =>
      p.raisedAt === undefined
        ? ((await deps.closedOnChain?.(scope.company, p.chainId).catch(() => {
            /* A history not read is unknown, which is refused below as a chain that did not answer. */
            return undefined;
          })) ?? 'unknown')
        : 'carried';
    const [status, seen, read] = await Promise.all([readTheChain(scope), shown(), history()]);
    if (status === null || seen === null || read === 'unknown') {
      refuse(
        503,
        `the service could not read the chain, so it does not mark the ${what} done yet. The vault is not affected. Press again in a minute`
      );
      return;
    }
    if (chainHoldsIt({ chainId: p.chainId }, status) !== 'absent') {
      refuse(
        409,
        `the service's read of the chain still shows this ${what} open, so it does not mark it done yet. The vault is not affected. Press again in a minute`
      );
      return;
    }
    if (seen !== 'shown') {
      refuse(409, seen);
      return;
    }
    if (read !== 'carried') {
      refuse(
        409,
        `the chain does not show this very ${what} carried out, so it is not marked done. The vault is not affected`
      );
      return;
    }
    /*
     * Written over the version read before the chain was asked. If another write came since, the record is read again
     * and marked carried out only if it is still open.
     */
    const carried = await onTheNewest(
      scope,
      p.id,
      (q) => (q.status === 'open' || q.status === 'approved' ? { ...q, status: 'executed', executedAt: now() } : q),
      p
    );
    res.json(standingOf(carried));
  });

  /* Closes the record of a proposal a wallet carried out or withdrew directly on the chain, by this service's own read
   * of the account's history, never the device's word. While the chain still holds it, the record is returned as is. */
  router.post('/api/accounts/:id/proposals/:proposal/closed', deps.signedIn, json, ...gate, async (req, res) => {
    const b = parsed(
      res,
      z.object({ filer: FILER, how: z.enum(['carried', 'withdrawn']).optional() }).strict(),
      req.body,
      'a proposal closed on the chain'
    );
    if (b === null) return;
    const p = await proposalTheSeatMayActOn(req, res, b.filer);
    if (p === null) return;
    const refuse = refusing(res);
    if (p.status === 'executed' || p.status === 'cancelled') {
      res.json(standingOf(p));
      return;
    }
    if (p.status !== 'open' && p.status !== 'approved') {
      refuse(409, `this proposal is ${p.status}, so it is not closed here. Nothing was closed.`);
      return;
    }
    if (deps.closedOnChain === undefined) {
      refuse(
        409,
        'this service cannot read how the chain closed a proposal, so it does not close it. Nothing was closed. ' +
          'Tell whoever runs this service'
      );
      return;
    }
    const scope = companyScopeOf(res);
    const read = await deps.closedOnChain(scope.company, p.chainId);
    if (read === 'open') {
      res.json(standingOf(await written(scope, p.id, await readTheChain(scope))));
      return;
    }
    if (read === 'unknown') {
      res.json(standingOf(p));
      return;
    }
    if (read === 'never') {
      refuse(409, 'the chain never held this proposal, so it is not closed here. Nothing was closed.');
      return;
    }
    if (b.how !== undefined && b.how !== read) {
      refuse(
        409,
        `the chain shows this proposal ${read === 'carried' ? 'carried out' : 'closed without being carried out'}, not as this request says, ` +
          'so it is not closed here. Nothing was closed. Read where it stands again'
      );
      return;
    }
    res.json(standingOf(await steps.closedAsRead(scope, p.id, read)));
  });
}
