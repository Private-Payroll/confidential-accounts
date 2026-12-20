/** An approved leg's payments, and who it has paid, made on a signer's device from the company's records it opened. */

import { keyOf, type KeysHeld } from '../../../src/core/company-key.js';
import { fromHex, type Hex, parseCanonical, type Sealed, toHex, unseal } from '../../../src/core/crypto.js';
import type { PaymentsAmong, StateChange } from '../../../src/core/ledger.js';
import {
  assetOfLeg,
  legChoiceOf,
  legEmployees,
  legFieldsOf,
  payRecordsOf,
  raisedLegOf
} from '../../../src/core/run-legs.js';
import { openRecord } from '../../../src/core/sealed-records.js';
import type { PayrollRun, RunLeg, SealedProposal } from '../../../src/core/types.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import {
  buildRetryRun,
  buildRun,
  type DetailsOfKind,
  type PaymentFacts,
  rootOfPayments
} from '../../../src/midnight/payout-tree.js';
import {
  assemblePrivatePayments,
  type PrivatePaymentOrderOnTheWire
} from '../../../src/midnight/private-payment-wire.js';
import { type Vouched, vouchedRefusal } from '../../../src/midnight/record-tree.js';
import { type PayRecord, payRecordNonceOf } from '../../../src/midnight/run-keys.js';
import { type RunInputs, type RunPayments, runPayments, type RunWindow } from '../../../src/midnight/run-status.js';
import { type LegNamed, NotMadeHere } from './material-made-here.js';
import { paymentsReadFor } from './payments-read-here.js';
import {
  type CompanyRecordsHere,
  openedRunHere,
  payKeyAt,
  payKeysHere,
  proposalsListedHere
} from './run-rebuilt-here.js';
import { refusedForItsKey } from './vault-page-doors.js';

/** What paying a leg is made with on this device: the vault's and the account's own circuits, and a read of the chain. */
export interface PaymentsHereDeps {
  /** The vault's two details circuits, which each payee's leaf is made with. */
  readonly detailsOf: DetailsOfKind;
  /** The account's own payload of a round and its identity, from which a round over these leaves is named. */
  readonly runPayload: (
    root: Uint8Array,
    payees: bigint,
    opensAt: bigint,
    closesAt: bigint,
    required: bigint
  ) => Uint8Array;
  readonly proposalIdOf: (payload: Uint8Array, vault: Uint8Array, salt: Uint8Array) => Uint8Array;
  /** Which of these leaves the company's account records as paid, as this device read it; null when it cannot say. */
  readonly paidAmong: (leaves: readonly Hex[]) => Promise<PaymentsAmong | null>;
}

/**
 * A raised round of the company opened here: its identity, salt and vault. The approvals its run needs are read from
 * the run's own record, the one approving devices rebuild the proposal from.
 */
interface RoundHere {
  readonly chainId: Hex;
  readonly salt: Hex;
  readonly vault: Hex;
  readonly raisedAt?: string;
  readonly status: string;
  /** What its salt was made from, sealed beside the salt; absent on a proposal raised before it was. */
  readonly vouched?: Vouched;
}

const roundOf = async (
  records: CompanyRecordsHere,
  accountId: string,
  proposalId: string,
  viewingKey: KeysHeld
): Promise<RoundHere | null> => {
  if (records.proposals === undefined) {
    throw new NotMadeHere(
      "This page cannot read the company's proposals, so it cannot make a payment here. Reload the page " +
        'to get the current version.'
    );
  }
  const listed = await proposalsListedHere({ ...records, proposals: records.proposals });
  const rec: SealedProposal | undefined = listed.find((p) => p.id === proposalId);
  if (rec === undefined) refusedForItsKey(listed, proposalId, 'proposal');
  if (rec === undefined || rec.accountId !== accountId) return null;
  let envelope: { kind: string; vault: Hex; sealedPayload: Sealed };
  let payload: { __change?: StateChange };
  try {
    const key = keyOf(viewingKey, rec.keyEpoch);
    envelope = openRecord('proposals', rec.accountId, rec.sealed, key);
    payload = parseCanonical(unseal(envelope.sealedPayload, key));
  } catch {
    throw new NotMadeHere(
      "This device cannot read the company's record of the proposal this leg was raised as. Reload the page " +
        'and try again.'
    );
  }
  if (envelope.kind !== 'payroll' || payload.__change === undefined) return null;
  return {
    chainId: rec.chainId,
    salt: payload.__change.salt,
    vault: envelope.vault,
    status: rec.status,
    ...(vouchedRefusal(payload.__change.vouched) !== null ? {} : { vouched: payload.__change.vouched! }),
    /* When the chain first held it, as the chain says (`proposalsListedHere`): never a time the service wrote, plain or sealed. */
    ...(rec.raisedAt === undefined ? {} : { raisedAt: rec.raisedAt })
  };
};

/**
 * The identity a round over `leaves` in `window` would have under a raised round's vault and salt, at `required`: the
 * approvals the run's record says the leg or retry was raised needing.
 */
const idFromFor =
  (deps: PaymentsHereDeps, round: RoundHere, required: bigint, facts: readonly PaymentFacts[], leg: RunLeg) =>
  (leaves: Hex[], w: RunWindow): Hex =>
    toHex(
      deps.proposalIdOf(
        deps.runPayload(
          fromHex(rootOfPayments(leaves, facts, assetOfLeg(leg))),
          BigInt(leaves.length),
          w.from,
          w.until,
          required
        ),
        fromHex(round.vault),
        fromHex(round.salt)
      )
    );

/** The leg named, its record, and the run it is on. */
const raisedLeg = async (
  records: CompanyRecordsHere,
  accountId: string,
  runId: string,
  viewingKey: KeysHeld,
  which?: LegNamed
) => {
  const run = await openedRunHere(records, accountId, runId, viewingKey);
  const leg = raisedLegOf(run, legChoiceOf(which ?? {}), records.registry);
  const payout = leg ? run.payout?.[leg] : undefined;
  return { run, leg, payout };
};

/** The leg built again here from its record, under the pay key of the epoch it was raised under. */
const builtAgain = (
  accountId: string,
  deps: PaymentsHereDeps,
  run: PayrollRun,
  leg: RunLeg,
  payKeys: readonly (Hex | null)[]
) => {
  const payout = run.payout![leg]!;
  return buildRun(
    { accountId, runId: payout.runId, payKeyEpoch: payout.payKeyEpoch },
    [...payout.facts],
    deps.detailsOf,
    {
      key: payKeyAt(payKeys, payout.payKeyEpoch),
      records: [...(payout.records ?? payRecordsOf(run, legEmployees(run, leg)))]
    },
    assetOfLeg(leg)
  );
};

const NOTHING_TO_PAY =
  'This run has no round on the chain a vault can pay yet. It is paid once it has been raised and approved.';

const hexOf = (b: Uint8Array): string => toHex(b).toLowerCase();

/**
 * Refuses to pay anybody whose payment for the month the account, or the account it replaces, records under any epoch's
 * pay key, as the person's own wallet reads it; a person already paid by this leg or retry is passed over.
 */
async function refusePayingAgain(
  records: CompanyRecordsHere,
  payKeys: readonly Hex[],
  round: { readonly leaves: readonly Hex[]; readonly records: readonly PayRecord[] }
): Promise<void> {
  const { paidOnceOf, paidMovementOf } = records.payments;
  const people = round.leaves.map((leaf, j) => ({
    mark: hexOf(paidMovementOf(fromHex(leaf))),
    entries: payKeys.map((_, e) =>
      hexOf(paidOnceOf(fromHex(payRecordNonceOf(payKeyAt(payKeys, e), round.records[j]!))))
    ),
    month: round.records[j]!.month
  }));
  const asked = [...new Set(people.flatMap((p) => [p.mark, ...p.entries]))];
  const held = new Set<string>();
  try {
    const read = await paymentsReadFor(records.payments, asked);
    for (const e of [...(read?.held ?? []), ...(read?.heldBefore ?? [])]) held.add(e.toLowerCase());
  } catch (e) {
    throw new NotMadeHere(
      `Your wallet could not read whether the people on this run were already paid (${messageOf(e)}). Try again in a minute.`
    );
  }
  const again = people.find((p) => !held.has(p.mark) && p.entries.some((e) => held.has(e)));
  if (again !== undefined)
    throw new NotMadeHere(
      `This run pays somebody already recorded as paid for ${again.month}, so it is not paid again.`
    );
}

/**
 * What a vault is handed to pay one approved leg, or only the retry raised as the proposal `retry` names; refused
 * unless the leg built again here is the one its signers approved.
 */
export async function privatePaymentsHere(
  records: CompanyRecordsHere,
  accountId: string,
  runId: string,
  viewingKey: KeysHeld,
  deps: PaymentsHereDeps,
  which?: LegNamed,
  retry?: string
): Promise<PrivatePaymentOrderOnTheWire> {
  return (await legToPayHere(records, accountId, runId, viewingKey, deps, which, retry)).order;
}

/**
 * One approved leg, or one retry on it, as the paying device opens it: the vault's order, carrying the approvals the
 * run's record says it was raised needing, with the company's name for its proposal; what a run is charged with.
 */
export async function legToPayHere(
  records: CompanyRecordsHere,
  accountId: string,
  runId: string,
  viewingKey: KeysHeld,
  deps: PaymentsHereDeps,
  which?: LegNamed,
  retry?: string
): Promise<{
  readonly order: PrivatePaymentOrderOnTheWire;
  readonly proposalId: string;
  /** What the proposal's salt was made from, as its filing seals it: what a charge makes the salt again from. */
  readonly vouched?: Vouched;
}> {
  const { run, leg, payout } = await raisedLeg(records, accountId, runId, viewingKey, which);
  if (leg === null || payout === undefined) throw new NotMadeHere(NOTHING_TO_PAY);
  const entry = retry === undefined ? undefined : payout.retries?.find((r) => r.proposalId === retry);
  if (retry !== undefined && entry === undefined) {
    throw new NotMadeHere(
      'This run records no retry raised as that proposal, so there is nothing a vault can pay against it. ' +
        'Reload the run and choose again.'
    );
  }
  const proposalId = entry === undefined ? run.proposalIds[leg] : entry.proposalId;
  if (proposalId === undefined) throw new NotMadeHere(NOTHING_TO_PAY);
  const round = await roundOf(records, accountId, proposalId, viewingKey);
  if (round === null || round.raisedAt === undefined) throw new NotMadeHere(NOTHING_TO_PAY);
  const { payKeys } = await payKeysHere(records, accountId, viewingKey);
  const whole = builtAgain(accountId, deps, run, leg, payKeys);
  const shape =
    entry === undefined
      ? {
          root: payout.root,
          payees: payout.payees,
          opensAt: payout.opensAt,
          closesAt: payout.closesAt,
          vault: payout.vault
        }
      : {
          root: entry.root,
          payees: entry.payees,
          opensAt: entry.opensAt,
          closesAt: entry.closesAt,
          vault: entry.vault
        };
  const indices = entry === undefined ? undefined : [...entry.originalIndices];
  /* The approvals the leg, or the retry, was raised needing, as the run's own record holds them. */
  const required = (entry === undefined ? payout.required : entry.required) ?? 0n;
  /* A retry is paid over a tree of its own, of only the people it names, each at the leaf the leg gave them. */
  const leaves = entry === undefined ? [...payout.leaves] : [...entry.leaves];
  const facts = indices === undefined ? payout.facts : indices.map((i) => payout.facts[i]!);
  const paid = await deps.paidAmong(leaves);
  const assembled = assemblePrivatePayments({
    order: { ...legFieldsOf(leg), proposal: round.chainId, salt: round.salt, ...shape },
    leaves,
    window: { from: shape.opensAt, until: shape.closesAt },
    idFrom: idFromFor(deps, round, required, facts, leg),
    built:
      entry === undefined
        ? whole
        : buildRetryRun(whole, [...entry.originalIndices], {
            payKeyEpoch: entry.payKeyEpoch,
            key: payKeyAt(payKeys, entry.payKeyEpoch),
            detailsOf: deps.detailsOf
          }),
    facts,
    paid: paid?.known === true ? new Set(paid.paid) : null,
    ...(indices === undefined ? {} : { indices })
  });
  if ('refusal' in assembled) throw new NotMadeHere(assembled.refusal.replace(/ Nothing was sent\.$/u, ''));
  const legRecords = payout.records ?? payRecordsOf(run, legEmployees(run, leg));
  await refusePayingAgain(records, payKeys, {
    leaves,
    records: indices === undefined ? legRecords : indices.map((i) => legRecords[i]!)
  });
  /* The vault's payment and the run's charge each make the proposal's identity again with the approvals it was raised needing. */
  return {
    order: required === 0n ? assembled.order : { ...assembled.order, required: required.toString() },
    proposalId,
    ...(round.vouched === undefined ? {} : { vouched: round.vouched })
  };
}

/**
 * Who one raised leg has paid and still owes, over its own leaves and only when they rebuild the identity the chain
 * opened its round under, with every other attempt at the leg that can still pay somebody.
 */
export async function paymentViewHere(
  records: CompanyRecordsHere,
  accountId: string,
  runId: string,
  viewingKey: KeysHeld,
  deps: PaymentsHereDeps,
  which?: LegNamed
): Promise<RunPayments> {
  const { run, leg, payout } = await raisedLeg(records, accountId, runId, viewingKey, which);
  if (leg === null || payout === undefined) return runPayments(null, null);
  const own =
    run.proposalIds[leg] === undefined ? null : await roundOf(records, accountId, run.proposalIds[leg]!, viewingKey);
  const mayPay = (r: RoundHere | null) =>
    r !== null && r.raisedAt !== undefined && r.status !== 'cancelled' && r.status !== 'blocked';
  const retries: NonNullable<RunInputs['retries']> = [];
  for (const r of payout.retries ?? []) {
    if (r.proposalId !== undefined && mayPay(await roundOf(records, accountId, r.proposalId, viewingKey))) {
      retries.push({ indices: [...r.originalIndices], window: { from: r.opensAt, until: r.closesAt } });
    }
  }
  const inputs: RunInputs = {
    leaves: [...payout.leaves],
    window: { from: payout.opensAt, until: payout.closesAt },
    ...(own !== null && own.raisedAt !== undefined
      ? { proposal: { id: own.chainId, idFrom: idFromFor(deps, own, payout.required ?? 0n, payout.facts, leg) } }
      : {}),
    ...(retries.length > 0 ? { retries } : {})
  };
  return runPayments(inputs, await deps.paidAmong(inputs.leaves));
}
