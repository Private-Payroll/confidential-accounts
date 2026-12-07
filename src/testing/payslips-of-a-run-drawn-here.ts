/** Test builders for a run drawn and a leg of it raised as a signer's device makes them, for tests of what a payslip says. */
import type { CompanyLabel } from 'midnight-identity/profile/company-label';

import type { AssetRegistry } from '../core/assets.js';
import { type Hex, randomBytes, type Sealed, toHex } from '../core/crypto.js';
import { openStateRecord } from '../core/founding-state.js';
import { newProposalId } from '../core/proposal-filing.js';
import { amountOnTheRun, assembledRun, peopleOnTheRun } from '../core/run-drawing.js';
import {
  assetOfLeg,
  factsOfThePaid,
  legChoiceOf,
  legEmployees,
  legOf,
  openSealedRun,
  payRecordsOf,
  runIdForLeg,
  sealedRunOf
} from '../core/run-legs.js';
import { receiptsOf } from '../core/run-raising.js';
import type { PayrollRun, RosterEmployee } from '../core/types.js';
import type { CompanyWritesAt } from '../db/company-at.js';
import { versionOf } from '../db/postgres-store.js';
import type { Payee } from '../midnight/payee-address.js';
import { buildRun, type PayoutTree } from '../midnight/payout-tree.js';
import { currentPayoutSeed, type PayoutSeed } from '../midnight/run-keys.js';
import { vaultDetails } from './vault-details.js';

/** A company as a signer's device holds it to draw and raise: its key, its label, its account now, and its paying state. */
export interface CompanyHere {
  readonly accountId: string;
  readonly viewingKey: Hex;
  readonly label: CompanyLabel;
  readonly registry: AssetRegistry;
  /** The payout seeds, the pay-record key and the asset blinding, opened from the state the company was founded with. */
  readonly seeds: PayoutSeed[];
  readonly payKey: Hex;
  readonly assetBlinding: Hex;
}

/** The payout seeds, pay-record key and asset blinding a run is raised with, opened from the company's sealed first state. */
export const payingStateOf = (
  sealedState: Sealed,
  viewingKey: Hex
): Pick<CompanyHere, 'seeds' | 'payKey' | 'assetBlinding'> => {
  const { blinding } = openStateRecord({ sealed: sealedState }, viewingKey);
  return {
    seeds: [...(blinding.payoutSeeds ?? [])],
    payKey: String(blinding.payRecordKey) as Hex,
    assetBlinding: String(blinding.assetBlinding) as Hex
  };
};

/** One person as a device's admission leaves them: what they are paid, where, and the key their slips are sealed to. */
export const payeeHere = (
  c: Pick<CompanyHere, 'accountId'>,
  p: {
    readonly name: string;
    readonly email: string;
    readonly asset: string;
    readonly baseAmount: bigint;
    readonly address: Payee;
    readonly payslipKey: Hex;
    readonly keyFrom: string | null;
    readonly startDate?: string;
  }
): RosterEmployee => ({
  id: `emp_${toHex(randomBytes(8))}`,
  accountId: c.accountId,
  name: p.name,
  email: p.email,
  title: 'Engineer',
  asset: p.asset,
  baseAmount: p.baseAmount,
  startDate: p.startDate ?? '2026-01-01',
  status: 'active',
  wrappingPublicKey: p.payslipKey,
  payslipKeyFrom: p.keyFrom,
  handedOverBy: null,
  admittedBy: 'usr_ada',
  admittedAt: '2026-09-24T00:00:00.000Z',
  selfRaised: false,
  address: p.address
});

/** A run for `period` over `people`, drawn as the device draws one, kept in the company `at`; its id. */
export const aRunDrawnHere = async (
  at: Pick<CompanyWritesAt, 'write'>,
  c: CompanyHere,
  period: string,
  people: readonly RosterEmployee[],
  account: string | null
): Promise<string> => {
  const runId = `run_${toHex(randomBytes(6))}`;
  const { employees, payslips } = peopleOnTheRun({
    runId,
    period,
    specs: people.map((p) => ({ name: p.name, asset: p.asset, amount: amountOnTheRun(p, period) })),
    roster: people,
    assets: c.registry,
    company: { account, label: c.label }
  });
  await at.write((ops) =>
    ops.putRun(
      sealedRunOf(assembledRun({ runId, accountId: c.accountId, period, employees, payslips }), c.viewingKey, 0),
      0
    )
  );
  return runId;
};

/**
 * Raises one leg of the kept run (the one leg, or `asset`'s) as the device's raise writes it, and keeps the run.
 * @returns the leg's payout tree.
 */
export const aLegRaisedHere = async (
  at: Pick<CompanyWritesAt, 'read' | 'write'>,
  c: CompanyHere,
  runId: string,
  people: readonly RosterEmployee[],
  o: {
    readonly asset?: string;
    readonly opensAt: bigint;
    readonly closesAt: bigint;
    readonly vault: Hex;
    readonly account: string | null;
    readonly proposalId?: string;
  }
): Promise<PayoutTree> => {
  const kept = await at.read((r) => r.getRun(runId));
  if (kept === null) throw new Error(`no run ${runId} is kept`);
  const run = openSealedRun(kept, c.viewingKey);
  const leg = legOf(run, legChoiceOf(o.asset === undefined ? {} : { asset: o.asset }), c.registry);
  const paid = legEmployees(run, leg);
  const facts = factsOfThePaid(paid, (id) => people.find((p) => p.id === id), c.registry);
  const identity = { accountId: c.accountId, runId: runIdForLeg(run, leg), epoch: currentPayoutSeed(c.seeds).epoch };
  const records = payRecordsOf(run, paid);
  const { tree } = buildRun(c.seeds, identity, facts, vaultDetails, { key: c.payKey, records }, assetOfLeg(leg));
  const company = o.account;
  const raised: PayrollRun = {
    ...run,
    payslips: receiptsOf(
      run,
      c.seeds,
      c.payKey,
      { leg, leaves: tree.leaves, closesAt: o.closesAt, company, identity, records },
      { company, label: c.label }
    ),
    payout: {
      ...(run.payout ?? {}),
      [leg]: {
        root: tree.root,
        payees: tree.payees,
        opensAt: o.opensAt,
        closesAt: o.closesAt,
        vault: o.vault,
        required: 0n,
        leaves: tree.leaves,
        facts,
        records,
        runId: identity.runId,
        epoch: identity.epoch,
        company
      }
    },
    status: 'proposed',
    proposalIds: { ...run.proposalIds, [leg]: o.proposalId ?? newProposalId() }
  };
  await at.write((ops) =>
    ops.putRun({ ...kept, ...sealedRunOf(raised, c.viewingKey, kept.keyEpoch) }, versionOf(kept))
  );
  return tree;
};
