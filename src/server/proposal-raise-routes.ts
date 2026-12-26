import type express from 'express';
import { canonical } from 'vaults-core/core/crypto.js';
import { isProposalFiling, isRunFiling } from 'vaults-core/core/filings-checked.js';
import { NothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { proposalFilingRefusal, type SignedProposalFiling } from 'vaults-core/core/proposal-filing.js';
import { standingOf } from 'vaults-core/core/proposal-standing.js';
import { runFilingRefusal, sameRunFiling, type SignedRunFiling } from 'vaults-core/core/run-filing.js';
import type { SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import { type ManifestEntry, proposalEntry, runEntry } from 'vaults-core/midnight/record-manifest.js';
import { z } from 'zod';

import { NotEntered } from '../db/company-store/manifest.js';
import { type CompanyOps, versionOf } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { entriesSentWith, notEnteredSaid } from './entered-with-its-filing.js';
import { answerAChange, HEX64, type ProposalRelayDeps, type RelaySteps } from './proposal-relay-steps.js';

/** What a raise is written down with beside its proposal: the run it raises, or the vault of a one-off's, and the salt. */
interface RaiseGiven {
  readonly run?: SignedRunFiling;
  readonly vault?: string;
  readonly salt: string;
}

/** Mounts the route a proposal is written down through; its raise goes from the person's own wallet. */
export function raiseRoutes(router: express.Router, deps: ProposalRelayDeps, steps: RelaySteps): void {
  const { json, requireProposal, actingSeat, parsed } = steps;

  /*
   * A run raised from a device is filed with its proposal or not at all: re-filed by the same seat, the company's run for the
   * same period, unpaid, adding exactly this proposal. What it pays is checked on the raising device, never sent here.
   */
  const runRaisedWith = async (
    ops: CompanyOps,
    company: string,
    filing: SignedProposalFiling,
    run: SignedRunFiling
  ): Promise<{ run: SignedRunFiling; kept: SealedRun }> => {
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
    b: { run?: SignedRunFiling }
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

  /*
   * The record of the same change, closed first when the chain already closed its proposal: a message lost after a change was
   * carried out or withdrawn never stops the change from being raised again.
   */
  const closedIfTheChainClosedIt = async (scope: CompanyWriteScopeOf, filing: SignedProposalFiling): Promise<void> => {
    const live = await deps.store.at(scope).read((ops) => ops.liveProposalForChange(filing.digest));
    if (live === null || live === filing.id || deps.closedOnChain === undefined) return;
    const { chainId } = await requireProposal(scope, live);
    const read = await deps.closedOnChain(scope.company, chainId);
    if (read === 'carried' || read === 'withdrawn') await steps.closedAsRead(scope, live, read);
  };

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
    given: SignedRunFiling | undefined
  ): Promise<boolean> => {
    if (given === undefined) return filing.pays === undefined;
    const kept = await ops.getRun(given.id);
    return kept !== null && sameRunFiling(company, kept, given);
  };

  /*
   * The filing's checks of what the company holds and its write, in one of the company's transactions, so two filings of one
   * change, or two raises of one run, cannot both be written; a retry of a filing written already answers as written.
   */
  const fileTheRaise = async (
    ops: CompanyOps,
    company: string,
    filing: SignedProposalFiling,
    b: RaiseGiven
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

  /** The entries of the run and the proposal a raise writes down, each signed by the proposal's own filer, or refused. */
  const entriesOfTheRaise = (
    company: string,
    filing: SignedProposalFiling,
    run: SignedRunFiling | undefined,
    sent: unknown
  ): readonly ManifestEntry[] => {
    const filer = filing.filedBy.publicKey;
    const given = entriesSentWith(company, sent, [
      ...(run === undefined ? [] : [(e: ManifestEntry) => ({ own: runEntry(company, run, e.version), filer })]),
      () => ({ own: proposalEntry(company, filing), filer })
    ]);
    if ('why' in given)
      throw new NothingWasSent(`this proposal is not written down: ${given.why}. Nothing was written down or sent.`);
    return given.entries;
  };

  /** The raise and its entries written in one transaction, so no run or proposal is kept that the company's records do not name. */
  const writtenAndEntered = async (
    scope: CompanyWriteScopeOf,
    filing: SignedProposalFiling,
    b: RaiseGiven,
    sent: unknown
  ): Promise<string> => {
    try {
      return await deps.store.at(scope).write(async (ops) => {
        const written = await fileTheRaise(ops, scope.company, filing, b);
        await ops.enterWithItsFiling(entriesOfTheRaise(scope.company, filing, b.run, sent));
        return written;
      });
    } catch (e) {
      if (!(e instanceof NotEntered)) throw e;
      throw new NothingWasSent(notEnteredSaid(e.refusal, 'Nothing was written down or sent.').error);
    }
  };

  /*
   * Files a proposal a signer's device wrote down only when its filing key is the one the directory holds for the signed-in
   * person's seat now; a proposal already open for the same change is not filed beside it.
   */
  router.post('/api/accounts/:id/proposals', deps.signedIn, deps.member, json, async (req, res) => {
    const b = parsed(
      res,
      z
        .object({
          proposal: z.unknown(),
          /* The proposal's salt, holding a change's or a vault's secret run's chain identity to its vault (or none); a run's is not used here. */
          salt: z.string().regex(HEX64),
          /* A run's raise: the run re-filed with it and nothing it pays; a body naming its payments is refused like any unknown field. */
          run: z.unknown().optional(),
          vault: z.string().regex(HEX64).optional(),
          /* The signed entry of the run, when there is one, then the proposal's: written with them, or nothing is. */
          entries: z.unknown().optional()
        })
        .strict(),
      req.body,
      'a proposal to write down'
    );
    if (b === null) return;
    await answerAChange(
      req,
      res,
      async () => {
        const checked = steps.checkedOf(res);
        const { scope } = checked;
        const { company } = scope;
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
        const { run, entries: sent, ...rest } = b;
        if (run !== undefined && rest.vault !== undefined) {
          throw new NothingWasSent(
            'a payroll proposal is written down with its run, and its vault is sealed in its records, never named beside it. Nothing was written down or sent.'
          );
        }
        if (run !== undefined && !isRunFiling(company, run)) {
          throw new NothingWasSent(
            `this is not a run this company can keep: ${runFilingRefusal(company, run)}. Nothing was written down or sent.`
          );
        }
        await closedIfTheChainClosedIt(scope, filing);
        const id = await writtenAndEntered(scope, filing, { ...rest, ...(run === undefined ? {} : { run }) }, sent);
        return standingOf(await requireProposal(scope, id));
      },
      deps.recordRefusal
    );
  });
}
