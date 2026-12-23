import type express from 'express';
import { canonical } from 'vaults-core/core/crypto.js';
import { DEVICE_RAISE_VERSION, reloadThePage } from 'vaults-core/core/device-raise.js';
import { isProposalFiling, isRunFiling } from 'vaults-core/core/filings-checked.js';
import { NothingWasSent } from 'vaults-core/core/jobs.js';
import { proposalFilingRefusal, type SignedProposalFiling } from 'vaults-core/core/proposal-filing.js';
import {
  chainHoldsIt,
  notSentBecauseItIs,
  type ProposalStanding,
  standingOf,
  THE_CHAIN_ALREADY_HOLDS_IT
} from 'vaults-core/core/proposal-standing.js';
import { runFilingMessage, runFilingRefusal, type SignedRunFiling } from 'vaults-core/core/run-filing.js';
import type { SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import { z } from 'zod';

import { type CompanyOps, versionOf } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import {
  answerASend,
  beforeSending,
  FILER,
  HEX64,
  type ProposalRelayDeps,
  type RelaySteps,
  TX
} from './proposal-relay-steps.js';

/** Mounts the routes a proposal is written down and raised through, and the one that sends a raise written down already. */
export function raiseRoutes(router: express.Router, deps: ProposalRelayDeps, steps: RelaySteps): void {
  const { json, requireProposal, proposalIn, actingSeat, onTheNewest, held, parsed, relay, readTheChain, written } =
    steps;
  const gate = steps.proposalGate;

  /* Sent only for a proposal written down, open and not seen on the chain; one a device already sent goes again only when the chain does not hold it. */
  /** A proposal's raise, sent once the person is known to act for its company. */
  const sendTheRaise = async (scope: CompanyWriteScopeOf, id: string, tx: string): Promise<ProposalStanding> => {
    const claim = await beforeSending(async () => {
      const p = await requireProposal(scope, id);
      if (p.status !== 'open') throw new NothingWasSent(notSentBecauseItIs(p.status));
      const h = p.raisedAt ? 'present' : p.txRef ? chainHoldsIt(p, await readTheChain(scope)) : 'absent';
      if (h === 'present') throw new NothingWasSent(THE_CHAIN_ALREADY_HOLDS_IT);
      if (h === 'unknown') {
        throw new NothingWasSent(
          `this proposal was already sent from a device, as ${p.txRef}, and the chain did not answer ` +
            'whether it holds it. Sending it again now would be a guess. Nothing was sent. Try again once the chain answers.'
        );
      }
      /* The last look, in the transaction the send is claimed in. */
      return held(scope, `send ${id}`, 'this proposal', async (ops) => {
        const now2 = await proposalIn(ops, id);
        if (now2.status !== 'open' || now2.raisedAt || now2.txRef !== p.txRef) {
          throw new NothingWasSent(
            'this proposal changed while the chain was being asked about it, so it was not sent. Nothing ' +
              'was sent. Reload the page and look at where it stands.'
          );
        }
        return now2;
      });
    });
    try {
      const sent = await relay(scope.company, tx, 'propose', 'this proposal', claim.renewed);
      await onTheNewest(scope, id, (fresh) => ({ ...fresh, txRef: sent.ref }));
    } finally {
      await claim.release();
    }
    return standingOf(await written(scope, id, await readTheChain(scope)));
  };

  router.post('/api/accounts/:id/proposals/:proposal/send', deps.signedIn, json, ...gate, async (req, res) => {
    const b = parsed(
      res,
      z.object({ tx: TX, version: z.unknown().optional(), filer: FILER }).strict(),
      req.body,
      'a proposal to send'
    );
    if (b === null) return;
    await answerASend(
      req,
      res,
      async () => {
        const asked = steps.proposalAsked(req, res);
        const { id, scope } = asked;
        await beforeSending(async () => {
          if (b.version !== DEVICE_RAISE_VERSION)
            throw new NothingWasSent(reloadThePage(b.version, 'Nothing was sent.'));
          await requireProposal(scope, id);
          await actingSeat(asked, b.filer);
        });
        return sendTheRaise(scope, id, b.tx);
      },
      deps.recordRefusal
    );
  });

  /*
   * A run raised from a device is filed with its proposal or not at all: re-filed by the same seat, the company's run for the
   * same period, unpaid, adding exactly this proposal. What it pays is checked on the raising device, never sent here.
   */
  const runRaisedWith = async (
    ops: CompanyOps,
    company: string,
    filing: SignedProposalFiling,
    given: unknown
  ): Promise<{ run: SignedRunFiling; kept: SealedRun }> => {
    if (!isRunFiling(company, given)) {
      throw new NothingWasSent(
        `this is not a run this company can keep: ${runFilingRefusal(company, given)}. Nothing was written down or sent.`
      );
    }
    const run = given;
    if (run.filedBy.publicKey.toLowerCase() !== filing.filedBy.publicKey.toLowerCase()) {
      throw new NothingWasSent(
        'this run and its proposal are signed by two different keys. Nothing was written down or sent.'
      );
    }
    const kept = await ops.getRun(run.id);
    if (kept === null || kept.accountId !== company) {
      throw new NothingWasSent('this company keeps no payroll run by that name. Nothing was written down or sent.');
    }
    if (run.period !== kept.period) {
      throw new NothingWasSent(
        'this run is not the run this company keeps under that name, for the period it keeps it for. Reload the ' +
          'page and raise it again. Nothing was written down or sent.'
      );
    }
    if (kept.status === 'settled' || run.status !== 'proposed' || run.settledAt !== undefined) {
      throw new NothingWasSent(
        'a run is raised while it is unpaid, and is kept as raised. Nothing was written down or sent.'
      );
    }
    /* Only a withdrawn proposal, whose leg this raises again, may leave the run's list. */
    const before = new Set(kept.proposalIds ?? []);
    const after = new Set(run.proposalIds ?? []);
    const dropped = await Promise.all([...before].filter((id) => !after.has(id)).map((id) => ops.getProposal(id)));
    const added = [...after].filter((id) => !before.has(id));
    if (added.length !== 1 || added[0] !== filing.id || dropped.some((p) => p?.status !== 'cancelled')) {
      throw new NothingWasSent(
        'this run does not add exactly this proposal to the ones it names. Nothing was written down or sent.'
      );
    }
    if (filing.pays === undefined) {
      throw new NothingWasSent(
        "this run's proposal does not commit to what it pays, so no signer's device could hold it to the " +
          'run. Reload the page and raise it again. Nothing was written down or sent.'
      );
    }
    return { run, kept };
  };

  /** Writes the proposal down, with the run it raises when it raises one, in the transaction its checks ran in. */
  const writeTheRaiseDown = async (
    ops: CompanyOps,
    company: string,
    filing: SignedProposalFiling,
    b: { run?: unknown }
  ): Promise<void> => {
    const raised = b.run === undefined ? undefined : await runRaisedWith(ops, company, filing, b.run);
    const proposal: SealedProposal = {
      id: filing.id,
      accountId: company,
      status: 'open',
      createdAt: filing.createdAt,
      digest: filing.digest,
      chainId: filing.chainId,
      approvalCount: 0,
      keyEpoch: filing.keyEpoch,
      sealed: filing.sealed,
      filedBy: { publicKey: filing.filedBy.publicKey, signature: filing.filedBy.signature },
      ...(filing.pays === undefined ? {} : { pays: filing.pays }),
      wiring: deps.ledger.wiring
    };
    if (raised === undefined) {
      await ops.putProposal(proposal, 0);
      return;
    }
    /* The run and its proposal are written in one write or neither: only while the run is as read and the name is free. */
    if (
      !(await ops.putRaisedRunAndProposal({ ...raised.run, wiring: deps.wiring() }, versionOf(raised.kept), proposal))
    ) {
      throw new NothingWasSent(
        `another raise of run ${raised.run.id} was written down while this one was checked, so this ` +
          'one was not. Reload the page to see the run as it is now. Nothing was written down or sent.'
      );
    }
  };

  const runFilingOf = (company: string, r: SealedRun | SignedRunFiling): string =>
    canonical({
      run: runFilingMessage(company, r),
      filedBy: { publicKey: r.filedBy?.publicKey, signature: r.filedBy?.signature }
    });

  /** The parts of a filing a retry of it carries the same, as the proposal they were written down in keeps them. */
  const filingOf = (p: SignedProposalFiling | SealedProposal): string =>
    canonical({
      id: p.id,
      createdAt: p.createdAt,
      digest: p.digest,
      chainId: p.chainId,
      keyEpoch: p.keyEpoch,
      sealed: p.sealed,
      pays: p.pays ?? null,
      filedBy: { publicKey: p.filedBy?.publicKey, signature: p.filedBy?.signature }
    });

  /** Whether a filing written down already was written with the same run as this retry of it carries, or with none as it carries none. */
  const sameRunKept = async (
    ops: CompanyOps,
    company: string,
    filing: SignedProposalFiling,
    given: unknown
  ): Promise<boolean> => {
    if (given === undefined) return filing.pays === undefined;
    if (!isRunFiling(company, given)) return false;
    const kept = await ops.getRun(given.id);
    return kept !== null && runFilingOf(company, kept) === runFilingOf(company, given);
  };

  /*
   * The filing's checks of what the company holds and its write, in one of the company's transactions, so two filings of one
   * change, or two raises of one run, cannot both be written; a retry of a filing written already answers as written.
   */
  const fileTheRaise = async (
    ops: CompanyOps,
    company: string,
    filing: SignedProposalFiling,
    b: { readonly run?: unknown; readonly vault?: string; readonly salt: string }
  ): Promise<string> => {
    const same = await ops.getProposal(filing.id);
    if (same !== null) {
      if (filingOf(same) !== filingOf(filing)) {
        throw new NothingWasSent('a proposal by this name is already written down. Nothing was written down or sent.');
      }
      if (!(await sameRunKept(ops, company, filing, b.run))) {
        throw new NothingWasSent(
          'this proposal is already written down with another run than this one. Reload the page to see the run as it ' +
            'is now. Nothing was written down or sent.'
        );
      }
      return filing.id;
    }
    const live = await ops.liveProposalForChange(filing.digest);
    if (live !== null) {
      throw new NothingWasSent(
        `this company already holds proposal ${live} open for the same change, so another is not ` +
          'written down beside it. Raise or approve that one. Nothing was written down or sent.'
      );
    }
    /*
     * A proposal filed with no run is a change to the company, or a one-payee run for the vault named; no run record is kept.
     * That vault is not signed: it shows the filing is consistent, never that the vault is this company's.
     */
    if (b.run !== undefined && b.vault !== undefined) {
      throw new NothingWasSent(
        'a payroll proposal is written down with its run, and its vault is sealed in its records, never named beside it. Nothing was written down or sent.'
      );
    }
    if (
      b.run === undefined &&
      (filing.pays !== undefined ||
        deps.proposalIdOf(filing.digest, b.salt, b.vault).toLowerCase() !== filing.chainId.toLowerCase())
    ) {
      throw new NothingWasSent(
        filing.pays !== undefined
          ? 'a proposal that says what it pays is a payroll proposal, written down only with the run it raises, and this one ' +
              'comes with none. Raise it from the run. Nothing was written down or sent.'
          : "this proposal's identity on the chain is not the one its parts, its salt and the vault it is written down for " +
              'make. Reload the page and raise it again. Nothing was written down or sent.'
      );
    }
    await writeTheRaiseDown(ops, company, filing, b);
    return filing.id;
  };

  /*
   * Files a proposal a signer's device wrote down only when its filing key is the one the directory holds for the signed-in
   * person's seat now, and sends its raise; a proposal already open for the same change is not filed beside it.
   */
  router.post('/api/accounts/:id/proposals', deps.signedIn, deps.member, json, async (req, res) => {
    const b = parsed(
      res,
      z
        .object({
          proposal: z.unknown(),
          tx: TX.optional(),
          version: z.unknown().optional(),
          /* The proposal's salt, holding a change's or a vault's secret run's chain identity to its vault (or none); a run's is not used here. */
          salt: z.string().regex(HEX64),
          /* A run's raise: the run re-filed with it and nothing it pays; a body naming its payments is refused like any unknown field. */
          run: z.unknown().optional(),
          vault: z.string().regex(HEX64).optional()
        })
        .strict(),
      req.body,
      'a proposal to write down'
    );
    if (b === null) return;
    await answerASend(
      req,
      res,
      async () => {
        const checked = steps.checkedOf(res);
        const { scope } = checked;
        const { company } = scope;
        const id = await beforeSending(async () => {
          if (b.tx !== undefined && b.version !== DEVICE_RAISE_VERSION)
            throw new NothingWasSent(reloadThePage(b.version, 'Nothing was sent.'));
          if (!isProposalFiling(company, b.proposal)) {
            throw new NothingWasSent(
              `this is not a proposal this company can write down: ${proposalFilingRefusal(company, b.proposal)}. Nothing was written down or sent.`
            );
          }
          const filing = b.proposal;
          /* The seat whose filing key signed the proposal, among every entry the signed-in person filed. */
          await actingSeat(
            checked,
            filing.filedBy.publicKey,
            "this proposal is signed by a key that is not your seat's in the company's directory. Nothing was written down or sent."
          );
          if ((await deps.store.at(scope).read((r) => r.getAccount())) === null) {
            throw new NothingWasSent('this service holds no company by that name. Nothing was written down or sent.');
          }
          return deps.store.at(scope).write((ops) => fileTheRaise(ops, company, filing, b));
        });
        if (b.tx === undefined) return standingOf(await requireProposal(scope, id));
        return sendTheRaise(scope, id, b.tx);
      },
      deps.recordRefusal
    );
  });
}
