/**
 * Charges an approved run to its vault's spending-policy period on a signer's device, and works out again what a period
 * has been charged; a run is paid only once the chain the person's own wallet reads holds it as charged.
 */
import { type AssetId, assetIdHex } from '../../../src/core/assets.js';
import type { KeysHeld } from '../../../src/core/company-key.js';
import type { Hex } from '../../../src/core/crypto.js';
import { assetOfLeg, isRunLeg } from '../../../src/core/run-legs.js';
import type { PayrollRun } from '../../../src/core/types.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import type { PrivatePaymentOrderOnTheWire } from '../../../src/midnight/private-payment-wire.js';
import { type Vouched, vouchedFreshOf, vouchedRefusal } from '../../../src/midnight/record-tree.js';
import { periodOf, periodWindowOf } from '../../../src/midnight/spending-policy-record.js';
import { handedOver, type HandOver } from './hand-over.js';
import type { KeptOnThisDevice } from './in-flight-on-this-device.js';
import {
  type OneOffBelieved,
  oneOffOfTheProposalHere,
  OneOffRefused,
  oneOffsHere,
  refuseAOneOffToAnotherVendorHere
} from './one-off-here.js';
import type { RunToChargeOnTheWire, RunTreeOnTheWire } from './run-charge-builder.js';
import {
  believedProposalIdsOnChainHere,
  believedRunsHere,
  type CompanyRecordsHere,
  payKeysHere
} from './run-rebuilt-here.js';
import { refuseARunALeaverRaisedHere } from './seats-leaving-here.js';
import { spendingPolicyHere } from './spending-policy-read-here.js';
import { type BuiltOnHereDoors, type Pacing, until } from './vault-doors.js';
import { DEPOSIT_TIME_TO_LIVE_MS } from './vault-private-deposit.js';
import { chainAtOneBlockHere } from './vault-read-here.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/** Why this device did not charge a run to its period. Nothing was sent. */
export class RunNotChargedHere extends Error {
  readonly nothingWasSent = true as const;
  constructor(why: string, options?: { cause?: unknown }) {
    super(
      `${why.replace(/\s*Nothing was (proved|built) or sent\.\s*$/u, '').replace(/\.?\s*$/u, '.')} Nothing was sent.`,
      options
    );
    this.name = 'RunNotChargedHere';
  }
}

/** What reading a vault's policy and the company's runs needs of this device. */
interface RecordsHereDoors {
  readonly records: CompanyRecordsHere;
  readonly accountId: string;
  readonly viewingKey: KeysHeld;
}

/** A charge this device relayed and has not yet seen land: its proposal's identity on the chain and when it was kept. */
export interface ChargeInFlight {
  readonly proposal: string;
  readonly recordedAt: number;
}

/** One charge in flight per vault on this device, changed or forgotten only under the claim it was kept with. */
export type ChargesInFlight = KeptOnThisDevice<ChargeInFlight>;

/** What charging a run needs of this device beyond the records. */
export interface ChargeDoors extends BuiltOnHereDoors, Pacing {
  readonly builder: BuiltOnHereDoors['builder'] & Pick<VaultBuilderClient, 'clearRun' | 'runCharged'>;
  /**
   * The company's service's route a proven charge is relayed by: it sends the
   * call and takes the run's proposal, still open on the chain, as charged.
   */
  readonly charge?: (proposalId: string, body: { tx: string; filer: string }) => Promise<unknown>;
  /** Where the proven charge goes: to `charge` (the default), or straight to the chain from the person's wallet. */
  readonly handOver?: HandOver;
  /** The filing key of the seat this device files under, sent with the charge so the service pays for that seat. */
  readonly filer: Hex;
  /** Where this device keeps a charge it relayed until the chain shows it. A vault under a policy pays nothing without it. */
  readonly chargesInFlight?: ChargesInFlight;
  readonly now?: () => Date;
}

/** **THE CHARGE WAS RELAYED, OR MAY HAVE BEEN, AND THE CHAIN THE WALLET READS DOES NOT SHOW IT YET.** Nothing was paid. */
export class ChargeNotYetSeen extends Error {
  constructor(
    readonly vault: string,
    why: string
  ) {
    super(
      `${why} Nothing was paid. Try again in a minute: paying again waits for this charge, and does not charge the ` +
        'run again while it can still land.'
    );
    this.name = 'ChargeNotYetSeen';
  }
}

const sentNothing = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && 'nothingWasSent' in e && e.nothingWasSent === true;

/** Where the chain the person's own wallet reads holds a run's proposal now, at one block. */
async function standingHere(doors: ChargeDoors, vault: Hex, proposal: string) {
  const chain = await chainAtOneBlockHere(doors, vault);
  return doors.builder.runCharged({ accountState: chain.accountState, proposal });
}

/**
 * Waits until the chain the wallet reads no longer holds the proposal open, waiting past failed reads; answers null
 * when the wait ends unseen, so a charge on its way is never forgotten, nor a second one sent, because a read failed.
 */
async function whereItStandsOnceSeen(
  doors: ChargeDoors,
  vault: Hex,
  proposal: string
): Promise<{ readonly where: 'charged' | 'not-open' | null; readonly failed: string | null }> {
  let failed: string | null = null;
  const where = await until(doors, async () => {
    try {
      const now = await standingHere(doors, vault, proposal);
      return now === 'open' ? null : now;
    } catch (e) {
      failed = messageOf(e).replace(/\.\s*$/u, '');
      return null;
    }
  });
  return { where, failed };
}

const butRead = (failed: string | null): string =>
  failed === null ? '' : ` The last read of it did not finish (${failed}).`;

/** Settles a charge this device relayed earlier from this vault: forgotten once landed or unable to land, else waited for. */
async function earlierChargeSettled(doors: ChargeDoors, kept: ChargesInFlight, vault: Hex): Promise<void> {
  const earlier = await kept.get(vault);
  if (earlier === null) return;
  const now = (doors.now?.() ?? new Date()).getTime();
  const timedOut = now > earlier.recordedAt + DEPOSIT_TIME_TO_LIVE_MS;
  const seen = timedOut ? null : await whereItStandsOnceSeen(doors, vault, earlier.proposal);
  if (seen !== null && seen.where === null) {
    throw new ChargeNotYetSeen(
      vault,
      'a charge of a run from this vault was sent from this device and the chain your wallet ' +
        `reads does not show it yet, so no run from this vault is charged or paid from here until it does.${butRead(seen.failed)}`
    );
  }
  await kept.forget(vault, earlier.claim);
}

type Period = { readonly from: bigint; readonly until: bigint };

const insideWindow = (w: { readonly opensAt: bigint; readonly closesAt: bigint }, period: Period): boolean =>
  w.opensAt >= period.from && w.closesAt <= period.until;

/* A retry's tree from the leg it pays again, by its places there; null when the leg no longer holds one of them. */
const retryTreeOf = (
  leg: { readonly leaves: readonly string[]; readonly amounts: readonly string[] },
  r: { readonly root: string; readonly originalIndices: readonly number[] }
): RunTreeOnTheWire | null =>
  r.originalIndices.some((i) => leg.leaves[i] === undefined || leg.amounts[i] === undefined)
    ? null
    : {
        root: r.root,
        leaves: r.originalIndices.map((i) => leg.leaves[i]!),
        amounts: r.originalIndices.map((i) => leg.amounts[i]!)
      };

/**
 * For a retry, the leg it pays again and that leg's other retries in the vault, currency and period, from the runs this
 * device believes; nothing for a run of its own, refused when no believed run raised the proposal.
 */
function raisedAsHere(
  runs: readonly PayrollRun[],
  proposalId: string,
  input: {
    readonly vault: string;
    readonly asset: string;
    readonly window: { readonly from: bigint; readonly until: bigint } | null;
    /** The identity on chain of every proposal this device believes, by the company's name for it. */
    readonly chainIds: ReadonlyMap<string, string>;
  }
): Pick<RunToChargeOnTheWire, 'retry'> {
  const vault = input.vault.toLowerCase();
  const period = input.window;
  for (const run of runs) {
    for (const [leg, payout] of Object.entries(run.payout ?? {})) {
      if (payout === undefined) continue;
      const amounts = payout.facts.map((f) => f.amount.toString());
      if (run.proposalIds[leg as keyof typeof run.proposalIds] === proposalId) return {};
      const retry = payout.retries?.find((r) => r.proposalId === proposalId);
      if (retry === undefined) continue;
      if (!isRunLeg(leg)) {
        throw new RunNotChargedHere(`the leg this retry pays again is kept under "${leg}", which is not a leg`);
      }
      if (assetIdHex(assetOfLeg(leg)).toLowerCase() !== input.asset.toLowerCase()) {
        throw new RunNotChargedHere(
          'the leg this retry pays again is in another currency than the retry, so it cannot be charged against it'
        );
      }
      const others = (payout.retries ?? [])
        .filter((r) => r !== retry && r.vault.toLowerCase() === vault && period !== null && insideWindow(r, period))
        .flatMap((r) => {
          const tree = retryTreeOf({ leaves: payout.leaves, amounts }, r);
          return tree === null
            ? []
            : [{ ...tree, proposal: r.proposalId === undefined ? null : (input.chainIds.get(r.proposalId) ?? null) }];
        });
      return { retry: { leg: { root: payout.root, leaves: [...payout.leaves], amounts }, others } };
    }
  }
  throw new RunNotChargedHere(
    'no payroll run of this company that this device believes raised this proposal, so this device cannot ' +
      'say what it pays. Reload the page and try again'
  );
}

/**
 * Every leg and retry this device believes from this vault, in this currency, whose window lies in the period, whatever
 * its proposal's status now, with the root, leaves and amounts the worker makes its total from.
 */
export function runsInThePeriod(
  runs: readonly PayrollRun[],
  input: { readonly vault: string; readonly asset: string; readonly from: bigint; readonly until: bigint }
): RunTreeOnTheWire[] {
  const vault = input.vault.toLowerCase();
  const asset = input.asset.toLowerCase();
  const found: RunTreeOnTheWire[] = [];
  for (const run of runs) {
    for (const [leg, payout] of Object.entries(run.payout ?? {})) {
      if (payout === undefined) continue;
      if (!isRunLeg(leg))
        throw new RunNotChargedHere(`a run of the company's records pays under "${leg}", which is not a leg`);
      if (assetIdHex(assetOfLeg(leg)).toLowerCase() !== asset) continue;
      const amounts = payout.facts.map((f) => f.amount.toString());
      if (payout.vault.toLowerCase() === vault && insideWindow(payout, input)) {
        found.push({ root: payout.root, leaves: [...payout.leaves], amounts });
      }
      for (const r of payout.retries ?? []) {
        if (r.vault.toLowerCase() !== vault || !insideWindow(r, input)) continue;
        const tree = retryTreeOf({ leaves: payout.leaves, amounts }, r);
        if (tree !== null) found.push(tree);
      }
    }
  }
  return found;
}

/** Every one-off payment this device believes from this vault, in this currency, whose window lies in the period. */
function oneOffsInThePeriod(
  oneOffs: readonly OneOffBelieved[],
  input: { readonly vault: string; readonly asset: string; readonly from: bigint; readonly until: bigint }
): RunTreeOnTheWire[] {
  const vault = input.vault.toLowerCase();
  const asset = input.asset.toLowerCase();
  return oneOffs
    .filter(
      (o) =>
        o.oneOff.vault === vault &&
        assetIdHex(o.oneOff.asset).toLowerCase() === asset &&
        insideWindow(o.oneOff.run, input)
    )
    .map((o) => ({ root: o.tree.tree.root, leaves: [...o.tree.tree.leaves], amounts: [o.oneOff.amount.toString()] }));
}

/** Whether any of the company's runs this device believes names `proposalId` as a leg's or a retry's. */
const aRunClaims = (runs: readonly PayrollRun[], proposalId: string): boolean =>
  runs.some(
    (r) =>
      Object.values(r.proposalIds ?? {}).includes(proposalId) ||
      Object.values(r.payout ?? {}).some((p) => (p?.retries ?? []).some((x) => x.proposalId === proposalId))
  );

/** The vault's policy for the currency, opened here, refused unless the vault has one for it. */
async function policySetHere(doors: RecordsHereDoors, vault: string, asset: string) {
  const standing = await spendingPolicyHere(doors, { vault, asset: asset as AssetId });
  if (standing.state === 'none') return null;
  if (standing.state === 'not-for-this-currency') {
    throw new RunNotChargedHere(
      'the vault this run is paid from has a spending policy, but none for the currency it pays in, so ' +
        'the chain will not charge it and the vault will not pay it. Set a policy for this currency first'
    );
  }
  return standing;
}

/** What charging an approved run did: no policy to charge it to, already charged, or charged now. */
type RunCharged =
  | { readonly state: 'no-policy' }
  | { readonly state: 'already-charged' }
  | { readonly state: 'charged'; readonly spentBefore: bigint };

/**
 * The one-off payment this proposal was raised as, or null for a payroll run's leg. Refused when what this device was
 * asked to charge, or a payroll run of the company's, says it is something else, and when it pays another vendor.
 */
async function oneOffChargedHere(
  doors: RecordsHereDoors & ChargeDoors,
  run: { readonly order: PrivatePaymentOrderOnTheWire; readonly proposalId: string },
  runs: Awaited<ReturnType<typeof believedRunsHere>>,
  believed: Awaited<ReturnType<typeof oneOffsHere>>['believed']
): Promise<OneOffBelieved | null> {
  // A one-off payment only when its proposal's sealed body names that record, tied both ways, so no record takes over a
  // payroll leg's charge, and never one a payroll run also claims.
  let oneOff: OneOffBelieved | null;
  try {
    oneOff = await oneOffOfTheProposalHere(doors.records, doors.accountId, doors.viewingKey, run.proposalId, believed);
  } catch (e) {
    throw new RunNotChargedHere(messageOf(e).replace(/\.$/u, ''), { cause: e });
  }
  if (
    oneOff !== null &&
    (oneOff.oneOff.proposal.chainId !== String(run.order.proposal).toLowerCase() || aRunClaims(runs, run.proposalId))
  ) {
    throw new RunNotChargedHere(
      'this proposal is raised as a one-off payment, and what this device was asked to charge, or a payroll run of the ' +
        "company's, says it is something else, so it is not charged. Reload the page and try again"
    );
  }
  if (oneOff !== null) {
    try {
      await refuseAOneOffToAnotherVendorHere(doors.records, oneOff.oneOff);
    } catch (e) {
      if (e instanceof OneOffRefused) throw new RunNotChargedHere(e.message.replace(/\.$/u, ''), { cause: e });
      throw e;
    }
  }
  return oneOff;
}

/**
 * The charge built here, handed over to be sent, kept on this device until the chain the person's own wallet reads holds
 * the run as charged; `charged` only then.
 */
async function chargeSentAndSeen(
  doors: RecordsHereDoors & ChargeDoors,
  sending: { readonly kept: ChargesInFlight; readonly charge: NonNullable<ChargeDoors['charge']> },
  { vault, proposal, proposalId }: { readonly vault: Hex; readonly proposal: string; readonly proposalId: string },
  built: { readonly tx: string; readonly spent: string | null },
  account: Awaited<ReturnType<typeof chainAtOneBlockHere>>['account']
): Promise<RunCharged> {
  const claim = await sending.kept.claim(vault, { proposal, recordedAt: (doors.now?.() ?? new Date()).getTime() });
  if (claim === null) {
    throw new RunNotChargedHere(
      'another charge from this vault is being sent from this browser. Try again in a minute'
    );
  }
  try {
    const { tx } = built;
    const { charge } = sending;
    await handedOver(doors.handOver, {
      tx,
      call: { kind: 'account-call', contract: account, circuit: 'clearRun' },
      viaService: () => charge(proposalId, { tx, filer: doors.filer }),
      after: async () => undefined
    });
  } catch (e) {
    if (sentNothing(e)) await sending.kept.forget(vault, claim);
    throw e;
  }
  /* ---- the run is paid only once the chain the wallet reads holds it as charged ---- */
  const { where: seen, failed } = await whereItStandsOnceSeen(doors, vault, proposal);
  if (seen === null) {
    throw new ChargeNotYetSeen(
      vault,
      'the charge of this run to its period was sent, and the chain your wallet reads does not show ' +
        `it yet.${butRead(failed)}`
    );
  }
  await sending.kept.forget(vault, claim);
  if (seen === 'not-open') {
    throw new Error(
      "the charge was sent, and the chain your wallet reads no longer holds this run's proposal open, so it cannot " +
        'be paid as it stands. Reload the run to see where it stands. Nothing was paid.'
    );
  }
  return { state: 'charged', spentBefore: BigInt(built.spent ?? '0') };
}

/** Refuses a run, never a one-off payment, whose record does not say how its salt was made. */
function refuseAnUnvouchedRun(
  oneOff: Awaited<ReturnType<typeof oneOffChargedHere>>,
  run: { readonly vouched?: Vouched }
): void {
  if (oneOff === null && (run.vouched === undefined || vouchedRefusal(run.vouched) !== null)) {
    throw new RunNotChargedHere(
      "the company's record of this run's proposal does not say how its salt was made, so the chain will " +
        'not charge it and this device cannot. It was raised before this version: withdraw it and raise it again'
    );
  }
}

/** The vault, asset and policy a run is charged under, once nothing this device relayed earlier is still in flight; null with no policy. */
async function chargeableHere(
  doors: RecordsHereDoors & ChargeDoors,
  run: {
    readonly order: PrivatePaymentOrderOnTheWire;
    readonly proposalId: string;
    /** What the proposal's salt was made from, as its filing seals it beside the salt (`legToPayHere`). */
    readonly vouched?: Vouched;
  }
): Promise<{
  order: PrivatePaymentOrderOnTheWire;
  vault: Hex;
  asset: string;
  standing: NonNullable<Awaited<ReturnType<typeof policySetHere>>>;
  kept: NonNullable<ChargeDoors['chargesInFlight']>;
  charge: NonNullable<ChargeDoors['charge']>;
} | null> {
  await refuseARunALeaverRaisedHere(doors.records, doors.accountId, doors.viewingKey, run.proposalId);
  const { order } = run;
  const vault = order.vault.toLowerCase() as Hex;
  const asset = order.asset.toLowerCase();
  const standing = await policySetHere(doors, vault, asset);
  if (standing === null) return null;
  const kept = doors.chargesInFlight;
  if (doors.charge === undefined || kept === undefined) {
    throw new RunNotChargedHere(
      "this page cannot charge a run to its vault's period, and a vault under a spending policy pays " +
        'only a run that is charged. Reload the page to get the current version'
    );
  }
  await earlierChargeSettled(doors, kept, vault);
  return { order, vault, asset, standing, kept, charge: doors.charge };
}

/**
 * Charges an approved run, or a one-off payment as a first payment, to its vault's period from this device, and answers
 * `charged` only once the chain the person's own wallet reads holds it so; a vault with no policy charges nothing.
 */
export async function chargeTheRunHere(
  doors: RecordsHereDoors & ChargeDoors,
  run: {
    readonly order: PrivatePaymentOrderOnTheWire;
    readonly proposalId: string;
    /** What the proposal's salt was made from, as its filing seals it beside the salt (`legToPayHere`). */
    readonly vouched?: Vouched;
  }
): Promise<RunCharged> {
  const ready = await chargeableHere(doors, run);
  if (ready === null) return { state: 'no-policy' };
  const { order, vault, asset, standing, kept, charge } = ready;
  const opensAt = BigInt(order.opensAt);
  const closesAt = BigInt(order.closesAt);
  const [runs, state, chain, oneOffs] = await Promise.all([
    believedRunsHere(doors.records, doors.accountId, doors.viewingKey),
    payKeysHere(doors.records, doors.accountId, doors.viewingKey),
    chainAtOneBlockHere(doors, vault),
    oneOffsHere(doors.records, doors.accountId)
  ]);
  const oneOff = await oneOffChargedHere(doors, run, runs, oneOffs.believed);
  const { payKeys } = state;
  // Asked first, so nothing only the charge needs can stop a run the chain already holds as charged from being paid.
  if ((await doors.builder.runCharged({ accountState: chain.accountState, proposal: order.proposal })) === 'charged') {
    return { state: 'already-charged' };
  }
  refuseAnUnvouchedRun(oneOff, run);
  /* The runs that may share the run's period; a run in no single period is refused by the worker, with nothing summed. */
  const period = periodOf(standing.policy, { opensAt, closesAt });
  const window = period === null ? null : periodWindowOf(standing.policy, period);
  /* What its proposal was raised as: a run of its own, a retry of a leg, or a one-off payment, which is never a retry. */
  const raisedAs =
    oneOff !== null
      ? {}
      : raisedAsHere(runs, run.proposalId, {
          vault,
          asset,
          window,
          chainIds: await believedProposalIdsOnChainHere(doors.records, doors.accountId)
        });
  const fresh = oneOff !== null ? oneOff.secrets.fresh : vouchedFreshOf(run.vouched!.head, run.vouched!.r);
  let built: { tx: string | null; spent: string | null };
  try {
    built = await doors.builder.clearRun({
      account: chain.account,
      run: {
        proposal: order.proposal,
        vault,
        salt: order.salt,
        required: order.required ?? '0',
        opensAt: opensAt.toString(),
        closesAt: closesAt.toString(),
        asset,
        assetBlinding: state.assetBlinding,
        payKeys,
        policy: standing.opening,
        root: order.root,
        leaves: order.payments.map((p) => p.leaf),
        amounts: order.payments.map((p) => p.amount),
        /* The fresh half of its salt: made from what a run's raiser sealed beside it, or from a one-off's seed. */
        fresh,
        ...raisedAs
      },
      runs:
        window === null
          ? []
          : [
              ...runsInThePeriod(runs, { vault, asset, ...window }),
              ...oneOffsInThePeriod(oneOffs.believed, { vault, asset, ...window })
            ],
      chain: { accountState: chain.accountState, parameters: chain.parameters }
    });
  } catch (e) {
    throw new RunNotChargedHere(messageOf(e), { cause: e });
  }
  if (built.tx === null) return { state: 'already-charged' };
  const proposal = String(order.proposal).toLowerCase();
  return chargeSentAndSeen(
    doors,
    { kept, charge },
    { vault, proposal, proposalId: run.proposalId },
    { ...built, tx: built.tx },
    chain.account
  );
}
