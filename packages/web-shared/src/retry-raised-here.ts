import type { AssetId, LedgerForm } from '../../../src/core/assets.js';
import type { KeysHeld } from '../../../src/core/company-key.js';
import type { Hex } from '../../../src/core/crypto.js';
import { assetOfLeg, legChoiceOf, legEmployees, legName, legOf, payRecordsOf } from '../../../src/core/run-legs.js';
import {
  receiptsOf,
  refuseARetryOfALegNeverOnChain,
  refuseARetryOfNobody,
  refuseRetryMaterialThatIsNotItsPeople
} from '../../../src/core/run-raising.js';
import type { PayrollRun, RunPayout, SealedProposal } from '../../../src/core/types.js';
import type { RoundOnThePage } from './governed-call-on-device.js';
import { LegNotRaisedHere, type LegRaiseDoors } from './leg-raise-doors.js';
import { writtenProvedAndFiled } from './raise-written-here.js';
import {
  approvalsItsBandNeeds,
  madeAndCheckedHere,
  payKeysByEpoch,
  paymentsTheVaultPays,
  raiseAsked,
  raised,
  refuseWhereNoVaultCanPay,
  vouchedHere
} from './run-raised-here.js';
import { keptRunHere, payKeyAt, type PayKeysHere, payKeysHere, proposalsListedHere } from './run-rebuilt-here.js';

/**
 * A retry of exactly these people written down that the chain has never held is sent as itself, not raised again,
 * until its window closes: its proof may still be sent, so withdrawing it on the service's word frees nobody.
 */
const refuseAnUnsentRetryOfThem = (
  retries: Readonly<NonNullable<RunPayout['retries']>>,
  indices: readonly number[],
  proposals: readonly SealedProposal[],
  now: Date
): void => {
  const nowInSeconds = BigInt(Math.floor(now.getTime() / 1000));
  const unsent = retries.find(
    (r) =>
      r.proposalId !== undefined &&
      nowInSeconds < BigInt(r.closesAt) &&
      r.originalIndices.length === indices.length &&
      r.originalIndices.every((i, at) => i === indices[at]) &&
      proposals.some((p) => p.id === r.proposalId && p.status === 'open' && !p.raisedAt)
  );
  if (unsent !== undefined) {
    throw new LegNotRaisedHere(
      `a retry of these people is already written down, as ${unsent.proposalId}, and the chain has never ` +
        `held it. Send that one; until its window closes at ${new Date(Number(unsent.closesAt) * 1000).toISOString()} it may still ` +
        'be sent, so no other retry of them is raised'
    );
  }
};

/** Refused when the leg lists another number of people than the leaves it was raised over (`recorded`). */
const refuseALegOfOtherPeople = (named: string, people: number, recorded: readonly string[]): void => {
  if (people !== recorded.length) {
    throw new LegNotRaisedHere(
      `${named} lists ${people} people and was raised ` +
        `over ${recorded.length} leaves, so which person each leaf belongs to cannot be said`
    );
  }
};

/** Refused when the leg's leaves built again here are not the leaves it was raised over (`recorded`). */
const refuseLeavesNotBuiltAgain = (named: string, leaves: readonly string[], recorded: readonly string[]): void => {
  if (leaves.some((l, i) => l.toLowerCase() !== String(recorded[i]).toLowerCase())) {
    throw new LegNotRaisedHere(
      `${named} does not build its own leaves again from its record ` +
        'here, so a retry built from it would pay these people at other leaves, which the chain does not refuse'
    );
  }
};

/** The chain's pay keys held here, with the leg's key and the newest: a retry's people are made again under the newest. */
const payKeysOfARetry = (state: PayKeysHere, legEpoch: number) => {
  const onTheChain = state.payKeys;
  const newest = onTheChain.length - 1;
  return { onTheChain, newest, leg: payKeyAt(onTheChain, legEpoch), newer: payKeyAt(onTheChain, newest) };
};

/**
 * A retry of some of a leg's people, over a tree of only them at the leaves the leg gave them (`indices`, their places in
 * the leg); refused, with nothing written down, as a leg's raise is and when the leg cannot be retried for them.
 */
export async function raiseRetryHere(
  doors: LegRaiseDoors,
  input: {
    runId: string;
    viewingKey: KeysHeld;
    asset?: string;
    form?: LedgerForm;
    indices: readonly number[];
    vault: string;
    opensAt: string;
    closesAt: string;
  }
): Promise<RoundOnThePage> {
  const key = input.viewingKey;
  const { records, accountId } = doors;
  const { registry, window, vault, now } = raiseAsked(doors, input);
  const indices = [...input.indices];

  const { run } = await keptRunHere(records, accountId, input.runId, key);
  const leg = raised(() => legOf(run, legChoiceOf(input), registry));
  /* What the retry is decided on is read once: every refusal below, and the raise checks, judge this one read of the proposals. */
  const proposals = await proposalsListedHere(records);
  const legRound = run.payout?.[leg] === undefined ? undefined : proposals.find((p) => p.id === run.proposalIds[leg]);
  /* Before anything is built from the leg's record; the raise checks below judge it again, as every approver does. */
  raised(() => refuseARetryOfALegNeverOnChain(run, leg, legRound, registry));
  const recorded = run.payout![leg]!;
  raised(() => refuseARetryOfNobody(run, leg, recorded.leaves.length, indices, registry));
  refuseAnUnsentRetryOfThem(recorded.retries ?? [], indices, proposals, now);
  const onTheLeg = legEmployees(run, leg);
  const named = `the ${legName(leg, registry)} leg of run ${run.id}`;
  refuseALegOfOtherPeople(named, onTheLeg.length, recorded.leaves);
  /* The leg built again from its own record; whether this device would pay the people it names is a raise check, below. */
  const state = await payKeysHere(records, accountId, key);
  const asset = assetOfLeg(leg) as AssetId;
  const identity = { accountId, runId: recorded.runId, payKeyEpoch: recorded.payKeyEpoch };
  const { onTheChain, newest, leg: legKey, newer } = payKeysOfARetry(state, identity.payKeyEpoch);
  const payRecords = recorded.records ?? payRecordsOf(run, onTheLeg);
  const whole = raised(() =>
    doors.runs.buildRun(
      identity,
      [...recorded.facts],
      doors.runs.detailsOf,
      { key: legKey, records: [...payRecords] },
      asset
    )
  );
  refuseLeavesNotBuiltAgain(named, whole.tree.leaves, recorded.leaves);
  const retry = raised(() =>
    doors.runs.buildRetryRun(whole, indices, {
      payKeyEpoch: newest,
      key: newer,
      detailsOf: doors.runs.detailsOf
    })
  );
  const root = retry.tree.root;
  const payees = retry.tree.payees;
  refuseWhereNoVaultCanPay(doors, { root, vault, window }, now);
  raised(() =>
    refuseRetryMaterialThatIsNotItsPeople(
      run,
      leg,
      indices,
      { run: { root, payees }, leaves: retry.tree.leaves, identity: retry.identity },
      doors.runs.rootOfPayments
    )
  );

  const { required, policy } = await approvalsItsBandNeeds(doors, key, {
    vault,
    asset,
    total: retry.facts.reduce((a, f) => a + f.amount, 0n),
    window
  });
  /* What the proposal's salt is made from, beside the root of the leg it pays again. */
  const vouched = await vouchedHere(doors);
  const made = await madeAndCheckedHere(
    doors,
    key,
    { run, leg, vault, payKeys: onTheChain },
    {
      identity,
      facts: recorded.facts,
      records: payRecords,
      asset,
      opensAt: input.opensAt,
      closesAt: input.closesAt,
      required,
      retry: indices,
      retryPayKeyEpoch: newest
    },
    { proposals, spendingPolicy: policy }
  );

  const payments = await paymentsTheVaultPays(doors, registry, { vault, asset, payees }, retry.facts);

  const at = now.toISOString();
  return writtenProvedAndFiled(doors, key, {
    run,
    leg,
    entries: indices.map((i) => ({ e: onTheLeg[i]!, at })),
    root,
    payees,
    window,
    vault,
    asset,
    summary: `Payroll ${run.period}, retry for ${indices.length} recipients`,
    payments,
    retry: indices,
    vouched,
    legRoot: whole.tree.root.toLowerCase() as Hex,
    raisedRun: (proposalId) => {
      const withRetry: PayrollRun = {
        ...run,
        payout: {
          ...run.payout!,
          [leg]: {
            ...recorded,
            retries: [
              ...(recorded.retries ?? []),
              {
                originalIndices: [...indices],
                root,
                payees,
                opensAt: window.opensAt,
                closesAt: window.closesAt,
                vault,
                required: BigInt(made.required),
                payKeyEpoch: retry.identity.payKeyEpoch,
                leaves: retry.tree.leaves,
                proposalId,
                proposedBy: doors.filing.seat,
                at
              }
            ]
          }
        }
      };
      return {
        ...withRetry,
        payslips: receiptsOf(withRetry, payKeysByEpoch(onTheChain), undefined, {
          company: doors.company.account,
          label: doors.company.label
        })
      };
    },
    made,
    assetBlinding: state.assetBlinding
  });
}
