/** Test builders for a leg or a retry of a run drawn here, written down with its proposal as a signer's device writes them before it sends anything. */
import { pureCircuits } from 'vaults-contracts/account';
import { type AssetId, sumChangeAmount } from 'vaults-core/core/assets.js';
import { fromHex, type Hex, randomBytes, toHex } from 'vaults-core/core/crypto.js';
import { paymentChecked, paymentsOnTheWire } from 'vaults-core/core/device-raise.js';
import {
  batchDigestOf,
  newProposalId,
  paysCommitmentOf,
  sealPayrollProposal,
  type SignedProposalFiling,
  signProposalFiling
} from 'vaults-core/core/proposal-filing.js';
import {
  assetOfLeg,
  formOfLeg,
  legChoiceOf,
  legEmployees,
  legOf,
  openSealedRun,
  sealedRunOf
} from 'vaults-core/core/run-legs.js';
import { receiptsOf } from 'vaults-core/core/run-raising.js';
import type { Employee, PayrollRun, RosterEmployee, RunLeg, ShieldedEntry } from 'vaults-core/core/types.js';
import { buildRetryRun, buildRun, type PaymentFacts } from 'vaults-core/midnight/payout-tree.js';
import { vouchedFreshOf } from 'vaults-core/midnight/record-tree.js';
import { NO_LEG } from 'vaults-core/midnight/spending-policy-record.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';

import type { CompanyWritesAt } from '../db/company-at.js';
import { versionOf } from '../db/postgres-store.js';
import { aLegRaisedHere, type CompanyHere } from './payslips-of-a-run-drawn-here.js';

/** A proposal written down for a leg or a retry of it: its name at the service, its identity on the chain, its salt, its change and its signed filing. */
interface WrittenDownHere {
  readonly proposalId: string;
  readonly filing: SignedProposalFiling;
  readonly chainId: Hex;
  readonly salt: Hex;
  readonly amount: bigint;
  readonly batchDigest: Hex;
}

/** Who writes a proposal down, and when (now when not given): the seat, and its filing key. */
interface WrittenBy {
  readonly seat: string;
  readonly signingSecret: Hex;
  readonly createdAt?: string;
}

/**
 * Writes down and keeps the proposal of a round over `paid` (a leg's people, or a retry's) as the device's raise does.
 * @returns the proposal written down.
 */
const proposalWrittenDown = async (
  at: Pick<CompanyWritesAt, 'write'>,
  c: CompanyHere,
  run: PayrollRun,
  leg: RunLeg,
  r: {
    readonly id: string;
    readonly keyEpoch: number;
    readonly paid: readonly Employee[];
    readonly facts: readonly PaymentFacts[];
    readonly root: Hex;
    readonly payees: bigint;
    readonly opensAt: bigint;
    readonly closesAt: bigint;
    readonly vault: Hex;
    readonly legRoot: Uint8Array;
    readonly retry?: readonly number[];
    readonly createdAt: string;
  } & WrittenBy
): Promise<WrittenDownHere> => {
  const entries: ShieldedEntry[] = r.paid.map((e) => ({
    id: `ent_${toHex(randomBytes(8))}`,
    kind: 'payroll',
    asset: e.asset,
    amount: e.amount,
    counterparty: e.name,
    memo: `${run.period} salary`,
    at: r.createdAt,
    runId: run.id,
    recipientId: e.id
  }));
  const vouched = { head: toHex(randomBytes(32)), r: toHex(randomBytes(32)) };
  const salt = toHex(pureCircuits.retrySaltOf(r.legRoot, fromHex(vouchedFreshOf(vouched.head, vouched.r))));
  const asset = assetOfLeg(leg);
  const change = {
    asset,
    amount: sumChangeAmount(
      entries.map((e) => e.amount),
      "this run's change"
    ),
    batchDigest: batchDigestOf(entries),
    salt,
    vouched
  };
  const digest = toHex(pureCircuits.runPayload(fromHex(r.root), r.payees, r.opensAt, r.closesAt, 0n));
  const chainId = toHex(pureCircuits.proposalIdOf(fromHex(digest), fromHex(r.vault), fromHex(salt)));
  const payments = paymentsOnTheWire(r.facts.map(paymentChecked));
  const summary =
    r.retry === undefined
      ? `Payroll ${run.period}, ${entries.length} recipients`
      : `Payroll ${run.period}, retry for ${entries.length} recipients`;
  const filing = signProposalFiling(
    c.accountId,
    {
      id: r.id,
      digest,
      chainId,
      keyEpoch: r.keyEpoch,
      createdAt: r.createdAt,
      pays: paysCommitmentOf({ vault: r.vault, asset, payments }, salt, c.assetBlinding),
      sealed: sealPayrollProposal({
        accountId: c.accountId,
        viewingKey: c.viewingKey,
        vault: r.vault,
        summary,
        payload: {
          runId: run.id,
          form: formOfLeg(leg),
          entries,
          ...(r.retry === undefined ? {} : { retry: [...r.retry] }),
          window: { root: r.root, payees: String(r.payees), opensAt: String(r.opensAt), closesAt: String(r.closesAt) }
        },
        change,
        required: 0n,
        proposedBy: r.seat
      })
    },
    r.signingSecret
  );
  await at.write((ops) =>
    ops.putProposal(
      {
        id: filing.id,
        accountId: c.accountId,
        status: 'open',
        createdAt: r.createdAt,
        digest,
        chainId,
        approvalCount: 0,
        keyEpoch: filing.keyEpoch,
        sealed: filing.sealed,
        filedBy: filing.filedBy,
        pays: filing.pays,
        wiring: null
      },
      0
    )
  );
  return { proposalId: r.id, filing, chainId, salt, amount: change.amount, batchDigest: change.batchDigest };
};

const keptRun = async (at: Pick<CompanyWritesAt, 'read'>, c: CompanyHere, runId: string) => {
  const kept = await at.read((r) => r.getRun(runId));
  if (kept === null) throw new Error(`no run ${runId} is kept`);
  return { kept, run: openSealedRun(kept, c.viewingKey) };
};

/** Raises the leg of the kept run (the one leg, or `asset`'s) and writes its proposal down as `seat`. */
export const aLegWrittenDownHere = async (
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
  } & WrittenBy
): Promise<WrittenDownHere> => {
  const id = newProposalId();
  const tree = await aLegRaisedHere(at, c, runId, people, { ...o, proposalId: id });
  const { kept, run } = await keptRun(at, c, runId);
  const leg = legOf(run, legChoiceOf(o.asset === undefined ? {} : { asset: o.asset }), c.registry);
  return proposalWrittenDown(at, c, run, leg, {
    ...o,
    id,
    keyEpoch: kept.keyEpoch,
    paid: legEmployees(run, leg),
    facts: run.payout![leg]!.facts,
    root: tree.root,
    payees: tree.payees,
    legRoot: NO_LEG(),
    createdAt: o.createdAt ?? new Date().toISOString()
  });
};

/** Enters a retry of the people at `indices` on the raised leg, seals every slip's receipt again and writes its proposal down as `seat`. */
export const aRetryWrittenDownHere = async (
  at: Pick<CompanyWritesAt, 'read' | 'write'>,
  c: CompanyHere,
  runId: string,
  indices: readonly number[],
  o: {
    readonly asset?: string;
    readonly opensAt: bigint;
    readonly closesAt: bigint;
    readonly vault: Hex;
    readonly account: string | null;
  } & WrittenBy
): Promise<WrittenDownHere> => {
  const { kept, run } = await keptRun(at, c, runId);
  const leg = legOf(run, legChoiceOf(o.asset === undefined ? {} : { asset: o.asset }), c.registry);
  const recorded = run.payout?.[leg];
  if (recorded === undefined)
    throw new Error(`the leg of run ${runId} is not raised, so there is nobody on it to retry`);
  const identity = { accountId: c.accountId, runId: recorded.runId, payKeyEpoch: recorded.payKeyEpoch };
  const whole = buildRun(
    identity,
    [...recorded.facts],
    vaultDetails,
    { key: c.payKey, records: [...(recorded.records ?? [])] },
    assetOfLeg(leg) as AssetId
  );
  const retry = buildRetryRun(whole, [...indices]);
  const id = newProposalId();
  const createdAt = o.createdAt ?? new Date().toISOString();
  const withRetry: PayrollRun = {
    ...run,
    payout: {
      ...run.payout,
      [leg]: {
        ...recorded,
        retries: [
          ...(recorded.retries ?? []),
          {
            originalIndices: [...indices],
            root: retry.tree.root,
            payees: retry.tree.payees,
            opensAt: o.opensAt,
            closesAt: o.closesAt,
            vault: o.vault,
            required: 0n,
            payKeyEpoch: retry.identity.payKeyEpoch,
            leaves: retry.tree.leaves,
            proposalId: id,
            proposedBy: o.seat,
            at: createdAt
          }
        ]
      }
    }
  };
  const raised = {
    ...withRetry,
    payslips: receiptsOf(withRetry, new Map([[recorded.payKeyEpoch, c.payKey]]), undefined, {
      company: o.account,
      label: c.label
    })
  };
  await at.write((ops) =>
    ops.putRun({ ...kept, ...sealedRunOf(raised, c.viewingKey, kept.keyEpoch) }, versionOf(kept))
  );
  const onTheLeg = legEmployees(run, leg);
  return proposalWrittenDown(at, c, run, leg, {
    ...o,
    id,
    keyEpoch: kept.keyEpoch,
    paid: indices.map((i) => onTheLeg[i]!),
    facts: retry.facts,
    root: retry.tree.root,
    payees: retry.tree.payees,
    legRoot: fromHex(whole.tree.root),
    retry: indices,
    createdAt
  });
};
