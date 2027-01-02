/** What a signer's device builds a raise, a retry or a seat change from, made here from the company records it opened. */
import type { AssetRegistry, LedgerForm } from 'vaults-core/core/assets.js';
import { assetIdBytes, symbolOf } from 'vaults-core/core/assets.js';
import { keyOf, type KeysHeld } from 'vaults-core/core/company-key.js';
import { HEX64, parseCanonical, type Sealed, unseal } from 'vaults-core/core/crypto.js';
import { paymentChecked, paymentsOnTheWire } from 'vaults-core/core/device-raise.js';
import type { StateChange } from 'vaults-core/core/ledger.js';
import { RefusedBecause } from 'vaults-core/core/refused-because.js';
import { isLiveRound } from 'vaults-core/core/retry-cover.js';
import {
  assetOfLeg,
  legChoiceOf,
  legEmployees,
  legFieldsOf,
  legName,
  legOf,
  legOfRound,
  legsOfRun,
  raisedLegOf
} from 'vaults-core/core/run-legs.js';
import { openRecord } from 'vaults-core/core/sealed-records.js';
import type { PayrollRun, RunLeg, SealedProposal } from 'vaults-core/core/types.js';
import type { PaymentFacts } from 'vaults-core/midnight/payout-tree.js';

import type { GovernedCallOrder, OpenedRound } from './governed-call-builder.js';
import { payableFactsHere } from './payees-here.js';
import { payrollRoundsHere, type RoundIdentity } from './payroll-rounds-here.js';
import type { LegPaymentsOnTheWire, RaiseOrderOnTheWire, RetryOrderOnTheWire } from './payroll-run-on-device.js';
import { assetBlindingHere, type CompanyRecordsHere, openedRunHere, proposalsListedHere } from './run-rebuilt-here.js';

/** Why this device could not make what a raise, a retry or a seat is built from. Nothing is built without it. */
export class NotMadeHere extends RefusedBecause {
  constructor(why: string) {
    super(why, 'Nothing was built or sent.');
    this.name = 'NotMadeHere';
  }
}

/** One leg of a run, as this device reads it. */
interface LegHere {
  readonly leg: RunLeg;
  readonly asset: string;
  readonly form: LedgerForm;
  readonly symbol: string;
  /** Who is on the leg, by roster entry. */
  readonly people: readonly string[];
  readonly total: bigint;
  readonly proposalId: string | null;
}

/** A proposal of the company opened here: its record, what it says, and the change sealed in it. */
interface ProposalHere {
  readonly rec: SealedProposal;
  readonly kind: string;
  readonly raisedAt?: string;
  readonly change: StateChange;
  readonly sealedPayload: Sealed;
}

/** Which leg a request names: its token, and its form where the run pays that token both ways. */
export interface LegNamed {
  readonly asset?: string;
  readonly form?: LedgerForm;
}

const registryOf = (records: CompanyRecordsHere): AssetRegistry | undefined => records.registry;

const proposalsOf = async (records: CompanyRecordsHere): Promise<readonly SealedProposal[]> => {
  if (records.proposals === undefined) {
    throw new NotMadeHere(
      "This page cannot read the company's proposals, so it cannot make this here. Reload the page to " +
        'get the current version.'
    );
  }
  return proposalsListedHere({ ...records, proposals: records.proposals });
};

/** One of the company's proposals, opened here with the company's key of the epoch it was sealed at. */
const openedProposal = (rec: SealedProposal, accountId: string, viewingKey: KeysHeld): ProposalHere => {
  if (rec.accountId !== accountId) throw new NotMadeHere('A proposal this run names belongs to another company.');
  let envelope: { kind: string; raisedAt?: string; sealedPayload: Sealed };
  let change: StateChange | undefined;
  try {
    const key = keyOf(viewingKey, rec.keyEpoch);
    envelope = openRecord('proposals', rec.accountId, rec.sealed, key);
    change = parseCanonical<{ __change?: StateChange }>(unseal(envelope.sealedPayload, key)).__change;
  } catch {
    throw new NotMadeHere(
      "This device cannot read the company's record of a proposal this run names. Reload the page and " + 'try again.'
    );
  }
  if (change === undefined || !HEX64.test(String(change.salt))) {
    throw new NotMadeHere(
      "A proposal this run names is incomplete in the company's records. Withdraw it and raise the run " + 'again.'
    );
  }
  return {
    rec,
    kind: envelope.kind,
    change,
    sealedPayload: envelope.sealedPayload,
    /* When the chain was first seen to hold it is kept plain on the record; a record written before that kept it sealed. */
    ...((rec.raisedAt ?? envelope.raisedAt) ? { raisedAt: (rec.raisedAt ?? envelope.raisedAt)! } : {})
  };
};

/** The legs of a run, side by side, each with its token, form, symbol, people, total and proposal. */
export async function legsHere(
  records: CompanyRecordsHere,
  accountId: string,
  runId: string,
  viewingKey: KeysHeld
): Promise<LegHere[]> {
  const run = await openedRunHere(records, accountId, runId, viewingKey);
  return legsOfRun(run).map((leg) => {
    const people = legEmployees(run, leg);
    return {
      ...legFieldsOf(leg),
      symbol: symbolOf(assetOfLeg(leg), registryOf(records)),
      people: people.map((e) => e.id),
      total: people.reduce((sum, e) => sum + e.amount, 0n),
      proposalId: run.proposalIds[leg] ?? null
    };
  });
}

/**
 * Whether a leg is raised from what it was raised over: its round, or an earlier one, may still be on chain as the chain
 * says (`proposalsListedHere`, `payrollRoundsHere`), judged by this device's clock.
 */
const raisedFromItsRecord = (
  run: PayrollRun,
  leg: RunLeg,
  proposals: readonly SealedProposal[],
  accountId: string,
  viewingKey: KeysHeld,
  identity: RoundIdentity
): boolean => {
  if (run.payout?.[leg] === undefined) return false;
  const pointed = run.proposalIds[leg];
  const at = { identity, nowInSeconds: BigInt(Math.floor(Date.now() / 1000)) };
  if (pointed !== undefined) {
    const round = payrollRoundsHere(
      proposals.filter((p) => p.id === pointed),
      accountId,
      viewingKey,
      at
    )[0];
    return round !== undefined && round.status !== 'cancelled';
  }
  return payrollRoundsHere(proposals, accountId, viewingKey, at).some(
    (round) => round.runId === run.id && legOfRound(round) === leg && round.retry === undefined && isLiveRound(round)
  );
};

/**
 * What raising one leg asks its vault to pay: a kind, token and amount for each payment, in the leg's order. Taken from
 * the record when the leg is raised from it, otherwise from each person's pay as this device works it out.
 */
export async function legPaymentsHere(
  records: CompanyRecordsHere,
  accountId: string,
  runId: string,
  viewingKey: KeysHeld,
  which?: LegNamed
): Promise<LegPaymentsOnTheWire> {
  const run = await openedRunHere(records, accountId, runId, viewingKey);
  const leg = legOf(run, legChoiceOf(which ?? {}), registryOf(records));
  let facts: readonly PaymentFacts[];
  if (raisedFromItsRecord(run, leg, await proposalsOf(records), accountId, viewingKey, records.roundIdentity)) {
    facts = run.payout![leg]!.facts;
  } else {
    facts = await payableFactsHere(
      records,
      run,
      legEmployees(run, leg),
      'Put their record right before this run is raised.',
      'This device will not raise a run it would not pay.'
    );
  }
  return { ...legFieldsOf(leg), payments: paymentsOnTheWire(facts.map(paymentChecked)) };
}

/**
 * **WHAT A RETRY OF SOME OF ONE LEG'S PEOPLE WILL ASK ITS VAULT TO PAY**: the
 * leg's recorded payment of each person it names, in the order it names them.
 */
export async function retryPaymentsHere(
  records: CompanyRecordsHere,
  accountId: string,
  runId: string,
  viewingKey: KeysHeld,
  indices: readonly number[],
  which?: LegNamed
): Promise<LegPaymentsOnTheWire> {
  const run = await openedRunHere(records, accountId, runId, viewingKey);
  const leg = legOf(run, legChoiceOf(which ?? {}), registryOf(records));
  const recorded = run.payout?.[leg];
  if (recorded === undefined) {
    throw new NotMadeHere(
      `The ${legName(leg, registryOf(records))} leg of this run has not been raised, so there is nobody on ` +
        'it to retry. Raise the leg first.'
    );
  }
  if (indices.length === 0 || new Set(indices).size !== indices.length) {
    throw new NotMadeHere('A retry names each person it pays once, and at least one. Reload the run and choose again.');
  }
  const payments = indices.map((i) => {
    const f = Number.isInteger(i) && i >= 0 ? recorded.facts[i] : undefined;
    if (f === undefined) {
      throw new NotMadeHere(
        `This run pays ${recorded.facts.length} people in this leg, so there is no person #${Number(i) + 1} ` +
          'on it to retry. Reload the run and choose again.'
      );
    }
    return paymentChecked(f);
  });
  return { ...legFieldsOf(leg), payments: paymentsOnTheWire(payments) };
}

/** The account's half of a raise: the change sealed in the proposal, and the asset blinding of the state its founding seat signed. */
const halfOf = async (records: CompanyRecordsHere, accountId: string, viewingKey: KeysHeld, p: ProposalHere) => {
  const assetBlinding = await assetBlindingHere(records, accountId, viewingKey);
  /* The account's own name for the asset, which is what the asset witness answers with. */
  const named = { assetId: assetIdBytes(p.change.asset) };
  return {
    assetId: Array.from(named.assetId, (x) => x.toString(16).padStart(2, '0')).join(''),
    assetBlinding,
    proposalSalt: p.change.salt,
    changeAmount: String(p.change.amount),
    changeBatchDigest: p.change.batchDigest
  };
};

const NOTHING_WAITING =
  'This run has no proposal written down that is waiting to be sent to the chain: it has been sent ' +
  'already, or withdrawn. Reload the run to see where it stands.';

/**
 * What a written-down proposal commits to paying, read from its filing. Throws when the filing does not say, because
 * there is then nothing to hold the send to.
 */
const writtenDownPays = (rec: SealedProposal): string => {
  if (typeof rec.pays !== 'string' || !/^[0-9a-f]{64}$/iu.test(rec.pays)) {
    throw new NotMadeHere(
      'The proposal written down for this run does not say what it pays, so this device cannot hold what ' +
        'it sends to it. Withdraw the proposal and raise the run again.'
    );
  }
  return rec.pays.toLowerCase();
};

/**
 * What a signer's device builds one leg's proposal from, when the proposal is written down but not yet sent: the run,
 * and the account's half of the call.
 */
export async function raiseOrderHere(
  records: CompanyRecordsHere,
  accountId: string,
  runId: string,
  viewingKey: KeysHeld,
  which?: LegNamed
): Promise<RaiseOrderOnTheWire> {
  const run = await openedRunHere(records, accountId, runId, viewingKey);
  const leg = raisedLegOf(run, legChoiceOf(which ?? {}), registryOf(records));
  const payout = leg ? run.payout?.[leg] : undefined;
  const proposalId = leg ? run.proposalIds[leg] : undefined;
  const rec = proposalId === undefined ? undefined : (await proposalsOf(records)).find((p) => p.id === proposalId);
  if (payout === undefined || rec === undefined) throw new NotMadeHere(NOTHING_WAITING);
  const opened = openedProposal(rec, accountId, viewingKey);
  if (opened.raisedAt !== undefined || rec.status !== 'open') throw new NotMadeHere(NOTHING_WAITING);
  return {
    proposalId: rec.id,
    chainId: rec.chainId,
    order: {
      circuit: 'propose',
      run: {
        root: payout.root,
        payees: payout.payees.toString(),
        opensAt: payout.opensAt.toString(),
        closesAt: payout.closesAt.toString(),
        vault: payout.vault,
        ...(payout.required ? { required: payout.required.toString() } : {})
      },
      half: await halfOf(records, accountId, viewingKey, opened),
      proposal: rec.chainId
    },
    pays: writtenDownPays(rec)
  };
}

/**
 * What a signer's device builds a retry's proposal from, when the retry is written down but not yet sent: the retry
 * itself, its run, and the people it pays, as positions in the leg.
 */
export async function retryOrderHere(
  records: CompanyRecordsHere,
  accountId: string,
  runId: string,
  viewingKey: KeysHeld,
  proposalId: string,
  which?: LegNamed
): Promise<RetryOrderOnTheWire> {
  const run = await openedRunHere(records, accountId, runId, viewingKey);
  const leg = raisedLegOf(run, legChoiceOf(which ?? {}), registryOf(records));
  const payout = leg ? run.payout?.[leg] : undefined;
  const retry = payout?.retries?.find((r) => r.proposalId === proposalId);
  const rec = retry === undefined ? undefined : (await proposalsOf(records)).find((p) => p.id === proposalId);
  if (payout === undefined || retry === undefined || rec === undefined) throw new NotMadeHere(NOTHING_WAITING);
  const opened = openedProposal(rec, accountId, viewingKey);
  if (opened.raisedAt !== undefined || rec.status !== 'open') throw new NotMadeHere(NOTHING_WAITING);
  return {
    proposalId: rec.id,
    chainId: rec.chainId,
    order: {
      circuit: 'propose',
      run: {
        root: retry.root,
        payees: retry.payees.toString(),
        opensAt: retry.opensAt.toString(),
        closesAt: retry.closesAt.toString(),
        vault: retry.vault,
        ...(retry.required ? { required: retry.required.toString() } : {})
      },
      half: await halfOf(records, accountId, viewingKey, opened),
      proposal: rec.chainId
    },
    indices: [...retry.originalIndices],
    pays: writtenDownPays(rec)
  };
}

/**
 * What carries out an approved threshold change, from the proposal as this device opened it. An invitation is never
 * carried out here: the invitee takes the seat from their own wallet.
 */
export function carryOrderHere(opened: OpenedRound): GovernedCallOrder {
  const g = opened.governance;
  if (g?.kind === 'threshold')
    return { circuit: 'setThreshold', threshold: g.threshold, proposal: opened.chainId, proposalSalt: opened.salt };
  if (g?.kind === 'vault-threshold') {
    return {
      circuit: 'setVaultThreshold',
      vault: g.vault,
      threshold: g.threshold,
      proposal: opened.chainId,
      proposalSalt: opened.salt
    };
  }
  if (g?.kind === 'policy-bar')
    return { circuit: 'setPolicyBar', bar: g.bar, proposal: opened.chainId, proposalSalt: opened.salt };
  /* A spending policy is carried out with the policy's opening, which only the company's record of it holds (`spending-policy-here.ts`). */
  throw new NotMadeHere(
    'This proposal does not change the approvals required, so there is nothing to carry out from here. ' +
      'A person invited as a signer takes their seat from their own wallet.'
  );
}
