/**
 * Charges an approved run to its vault's period, built and proved on a signer's device. The period's total is worked
 * out again here from the chain's marks and the company's records, and used only when it opens the chain's.
 */
import type { Ledger, pureCircuits, RunTerms } from 'vaults-contracts/account';
import type { AccountPrivateState, PolicyOpening } from 'vaults-contracts/witnesses';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { RefusedBecause } from 'vaults-core/core/refused-because.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { SPENDS_NO_COIN } from 'vaults-core/midnight/contract-calls.js';
import { HEX64 } from 'vaults-core/midnight/directory-change-shape.js';
import { payKeyCheckedAt } from 'vaults-core/midnight/pay-key-epochs.js';
import { sumTreeOfLeaves } from 'vaults-core/midnight/payout-tree.js';
import {
  NO_LEG,
  periodOf,
  policyOpeningFromWire,
  type PolicyOpeningOnTheWire,
  retryArgsOf
} from 'vaults-core/midnight/spending-policy-record.js';

import { recordAnswering } from './account-record.js';
import { refuseAnAssetBlindingNotOfThePayKey } from './governance-payload.js';
import { type AccountCallChain, type GovernedCallDeps } from './governed-call-builder.js';
import { throwawayKeys } from './vault-builder.js';

const DIGITS = /^[0-9]+$/u;

/** A run of the company's, as its record names it: its root, and the leaves and amounts of its tree, in the tree's order. */
export interface RunTreeOnTheWire {
  readonly root: string;
  readonly leaves: readonly string[];
  /** Each leaf's amount, in the asset's smallest unit, as decimal digits. */
  readonly amounts: readonly string[];
}

/** The approved run to charge, as the paying device opened it from the company's records. */
export interface RunToChargeOnTheWire extends RunTreeOnTheWire {
  /** Its identity on the chain. */
  readonly proposal: string;
  readonly vault: string;
  readonly salt: string;
  /** The approvals it was raised needing, as decimal digits. */
  readonly required: string;
  /** Its window, in seconds since the Unix epoch, as decimal digits. */
  readonly opensAt: string;
  readonly closesAt: string;
  /** The token it pays, and the account's blinding the token's key is made with. */
  readonly asset: string;
  readonly assetBlinding: string;
  /** The company's pay keys this device holds, by the chain's epoch, null where it holds none. */
  readonly payKeys: readonly (string | null)[];
  /** The opening of its vault's policy for that token, opened on this device. */
  readonly policy: PolicyOpeningOnTheWire;
  /** The fresh half of its salt, from its record: every run's salt is `retrySaltOf(leg or none, fresh)`. */
  readonly fresh: string;
  /** For a retry: the leg it pays again, and the leg's other retries, from which what they have taken is worked out. */
  readonly retry?: { readonly leg: RunTreeOnTheWire; readonly others: readonly OtherRetryOnTheWire[] };
}

/** Another retry of the same leg: its tree, and its proposal's identity on chain, or null where no believed record names it. */
type OtherRetryOnTheWire = RunTreeOnTheWire & { readonly proposal: string | null };

/** What the period's running total is worked out for: a vault's policy for one token, one period, and the company's runs. */
interface PeriodTotalAskOnTheWire {
  readonly vault: string;
  readonly asset: string;
  readonly assetBlinding: string;
  readonly payKeys: readonly (string | null)[];
  readonly policy: PolicyOpeningOnTheWire;
  /** The period, counted from the policy's first, as decimal digits. */
  readonly period: string;
  /** Every run of the company's that may have been charged to this vault and token: what the total is summed over. */
  readonly runs: readonly RunTreeOnTheWire[];
}

/** Why this device did not charge a run, or could not say what a period has been charged. Nothing was sent. */
class ChargeNotBuilt extends RefusedBecause {
  constructor(why: string, options?: { cause?: unknown }) {
    super(why.replace(/\.?\s*$/u, '.'), 'Nothing was proved or sent.', options);
    this.name = 'ChargeNotBuilt';
  }
}

/** The account's own functions the charge and the total are made with. */
type ChargePure = GovernedCallDeps['accountPure'] & {
  assetKeyOf(asset: Uint8Array, blinding: Uint8Array): Uint8Array;
  policyKeyOf(vault: Uint8Array, assetKey: Uint8Array): Uint8Array;
  policyCommitmentOf(policy: PolicyOpening): Uint8Array;
  periodKeyOf(policyKey: Uint8Array, commitment: Uint8Array, period: bigint): Uint8Array;
  totalBlindingOf: (typeof pureCircuits)['totalBlindingOf'];
  periodTotalOf(total: bigint, blinding: Uint8Array): Uint8Array;
  chargedKeyOf(periodKey: Uint8Array, root: Uint8Array): Uint8Array;
  chargedMark(): Uint8Array;
  legTakenOf(total: bigint, blinding: Uint8Array): Uint8Array;
  retrySaltOf(legRoot: Uint8Array, fresh: Uint8Array): Uint8Array;
  runIdOf: (typeof pureCircuits)['runIdOf'];
  payKeyCommitmentOf(key: Uint8Array): Uint8Array;
};

const CHARGE_FUNCTIONS = [
  'assetKeyOf',
  'policyKeyOf',
  'policyCommitmentOf',
  'periodKeyOf',
  'totalBlindingOf',
  'periodTotalOf',
  'chargedKeyOf',
  'chargedMark',
  'legTakenOf',
  'retrySaltOf',
  'runIdOf',
  'payKeyCommitmentOf'
] as const;

/**
 * The most other retries of one leg whose totals are tried: a bound chosen, not measured, since the work doubles with each
 * retry; a leg retried more often is refused, not charged.
 */
const MOST_RETRIES_OF_A_LEG = 20;

const chargesWith = (P: Partial<ChargePure>): P is ChargePure =>
  CHARGE_FUNCTIONS.every((f) => typeof P[f] === 'function');

const pureOf = (deps: Pick<GovernedCallDeps, 'accountPure'>): ChargePure => {
  const P: Partial<ChargePure> = deps.accountPure;
  if (!chargesWith(P)) {
    throw new ChargeNotBuilt("this device was not given the account's functions for charging a run to its period");
  }
  return P;
};

/** The account's state, as its own ledger reads it: the maps a charge reads. */
type ChargeLedgerView = Pick<Ledger, 'proposals' | 'proposalState' | 'signerRoles' | 'payKeyEpochs'>;

const viewOf = (
  deps: Pick<GovernedCallDeps, 'runtimeState' | 'accountLedger'>,
  accountState: Uint8Array
): ChargeLedgerView => {
  if (deps.accountLedger === undefined) {
    throw new ChargeNotBuilt("this device was not given the account's reader, so it cannot read what the chain holds");
  }
  return deps.accountLedger(deps.runtimeState.deserialize(accountState).data);
};

const bytesOf = (name: string, value: string): Uint8Array => {
  if (typeof value !== 'string' || !HEX64.test(value))
    throw new ChargeNotBuilt(`the ${name} this device was handed is not thirty-two bytes`);
  return fromHex(value);
};
const digitsOf = (name: string, value: string): bigint => {
  if (typeof value !== 'string' || !DIGITS.test(value))
    throw new ChargeNotBuilt(`the ${name} this device was handed is not a whole number`);
  return BigInt(value);
};
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** A run's tree made again from its leaves and amounts in `asset`: its total and top node, or null where they miss its root. */
const treeOf = (run: RunTreeOnTheWire, asset: string): { root: string; total: bigint; top: bigint } | null => {
  if (
    !Array.isArray(run.leaves) ||
    !Array.isArray(run.amounts) ||
    run.leaves.length === 0 ||
    run.leaves.length !== run.amounts.length ||
    !run.leaves.every((l) => HEX64.test(String(l))) ||
    !run.amounts.every((a) => DIGITS.test(String(a))) ||
    !HEX64.test(String(run.root))
  )
    return null;
  try {
    const tree = sumTreeOfLeaves(
      [...run.leaves],
      run.amounts.map((a) => BigInt(a)),
      asset
    );
    if (tree.root.toLowerCase() !== run.root.toLowerCase()) return null;
    return { root: tree.root.toLowerCase(), total: tree.total, top: tree.top };
  } catch {
    return null;
  }
};

/**
 * The blinding a running total is kept under, and where the chain keeps two things for one vault and one token: the
 * policy, and one period's running total. All made by the contract's own functions.
 */
interface PeriodKeys {
  readonly policyKey: Uint8Array;
  readonly commitment: Uint8Array;
  readonly periodKey: Uint8Array;
  readonly blinding: Uint8Array;
  readonly blindings: readonly Uint8Array[];
}

/** The pay keys handed in, each checked against its epoch on the chain; the first and the newest must be among them. */
function payKeysHeldIn(
  P: ChargePure,
  view: ChargeLedgerView,
  handed: readonly (string | null)[]
): ReadonlyMap<number, Uint8Array> {
  if (!Array.isArray(handed)) throw new ChargeNotBuilt("this device was handed no list of the company's pay keys");
  const held = new Map<number, Uint8Array>();
  handed.forEach((key, epoch) => {
    if (key === null) return;
    try {
      held.set(epoch, fromHex(payKeyCheckedAt(view, P, epoch, toHex(bytesOf('pay key', String(key).toLowerCase())))));
    } catch (e) {
      if (e instanceof ChargeNotBuilt) throw e;
      throw new ChargeNotBuilt(messageOf(e), { cause: e });
    }
  });
  for (const epoch of new Set([0, Number(view.payKeyEpochs.size()) - 1])) {
    if (!held.has(epoch))
      throw new ChargeNotBuilt(
        "this device does not hold the company's pay key this run is charged under, so it cannot charge it"
      );
  }
  return held;
}

/* A total is written under the newest epoch's key, so one written before a rotation opens only under an older one. */
const blindingsOf = (P: ChargePure, held: ReadonlyMap<number, Uint8Array>, policyKey: Uint8Array, period: bigint) =>
  [...held].sort(([a], [b]) => b - a).map(([, key]) => P.totalBlindingOf(key, policyKey, period));

/** The blinding the period's stored total opens under, refused by name when it opens under none this device holds. */
function blindingThatOpens(
  P: ChargePure,
  view: ChargeLedgerView,
  total: { readonly stored: Uint8Array; readonly spent: bigint; readonly blindings: readonly Uint8Array[] },
  held: ReadonlyMap<number, Uint8Array>
): Uint8Array {
  const opens = total.blindings.find((b) => same(total.stored, P.periodTotalOf(total.spent, b)));
  if (opens !== undefined) return opens;
  const unheld = Array.from({ length: Number(view.payKeyEpochs.size()) }, (_, e) => e).filter((e) => !held.has(e));
  if (unheld.length > 0) {
    throw new ChargeNotBuilt(
      "this device does not hold all of the company's pay keys, and the period's total opens under none it holds, " +
        'so it cannot say what the period has been charged'
    );
  }
  throw new ChargeNotBuilt(
    "the company's records do not account for everything the chain has charged to this vault in this " +
      'period, so this device cannot say what the period has been charged. Reload the page and try again; if it happens ' +
      "again, a run charged to this period is missing from the company's records"
  );
}

/**
 * Works the period's running total out again: the sum of every distinct run the chain marks as charged in it, whatever
 * became of their proposals since. Used only when it opens the commitment the chain holds.
 */
function periodTotalIn(
  deps: Pick<GovernedCallDeps, 'accountPure'>,
  view: ChargeLedgerView,
  ask: PeriodTotalAskOnTheWire
): {
  readonly spent: bigint;
  readonly keys: PeriodKeys;
  readonly policy: PolicyOpening;
  readonly period: bigint;
  readonly held: ReadonlyMap<number, Uint8Array>;
} {
  const P = pureOf(deps);
  const held = payKeysHeldIn(P, view, ask.payKeys);
  refuseAnAssetBlindingNotOfThePayKey(deps, toHex(held.get(0)!), ask.assetBlinding);
  const policy = policyOpeningFromWire(ask.policy);
  const period = digitsOf('period', ask.period);
  const asset = String(ask.asset).toLowerCase();
  const assetKey = P.assetKeyOf(
    bytesOf('currency', asset),
    bytesOf("account's asset blinding", String(ask.assetBlinding).toLowerCase())
  );
  const policyKey = P.policyKeyOf(bytesOf('vault', String(ask.vault).toLowerCase()), assetKey);
  if (!view.signerRoles.member(policyKey)) {
    throw new ChargeNotBuilt(
      'the chain holds no spending policy for this vault in the currency this run pays in, so there is no ' +
        'period to charge it to. Set a policy for this currency first'
    );
  }
  const commitment = view.signerRoles.lookup(policyKey);
  if (!same(commitment, P.policyCommitmentOf(policy))) {
    throw new ChargeNotBuilt(
      'the policy this device opened is not the one the chain holds for this vault and currency. Reload the ' +
        'page to get the current policy and try again'
    );
  }
  const periodKey = P.periodKeyOf(policyKey, commitment, period);
  const counted = new Set<string>();
  let spent = 0n;
  for (const run of ask.runs) {
    const tree = treeOf(run, asset);
    if (tree === null || counted.has(tree.root)) continue;
    if (!view.signerRoles.member(P.chargedKeyOf(periodKey, fromHex(tree.root)))) continue;
    counted.add(tree.root);
    spent += tree.total;
  }
  const blindings = blindingsOf(P, held, policyKey, period);
  const at = { policyKey, commitment, periodKey, blindings };
  if (!view.signerRoles.member(periodKey)) {
    if (spent !== 0n) throw new ChargeNotBuilt('the chain marks runs charged to this period and holds no total for it');
    return { spent, keys: { ...at, blinding: blindings[0]! }, policy, period, held };
  }
  const blinding = blindingThatOpens(P, view, { stored: view.signerRoles.lookup(periodKey), spent, blindings }, held);
  return { spent, keys: { ...at, blinding }, policy, period, held };
}

/** Where the chain holds a run's proposal: open and charged to its period, open and not charged yet, or not open. */
export type RunChargeStanding = 'charged' | 'open' | 'not-open';

const standingIn = (view: ChargeLedgerView, id: Uint8Array): RunChargeStanding => {
  if (!view.proposals.member(id) || !view.proposalState.member(id)) return 'not-open';
  return view.proposalState.lookup(id).charged ? 'charged' : 'open';
};

/**
 * What the earlier retries of a leg have taken: the sum of some of its other retries in the records that opens the
 * chain's commitment. If none does, a retry the chain counted is missing here, and nothing is charged.
 */
function legTakenHere(
  P: ChargePure,
  view: ChargeLedgerView,
  input: {
    readonly keys: PeriodKeys;
    readonly asset: string;
    readonly leg: { readonly root: string; readonly total: bigint };
    readonly run: { readonly root: string; readonly total: bigint };
    readonly others: readonly OtherRetryOnTheWire[];
  }
): { readonly taken: bigint; readonly blinding: Uint8Array | null } {
  const chargedLeg = P.chargedKeyOf(input.keys.periodKey, fromHex(input.leg.root));
  if (!view.signerRoles.member(chargedLeg)) return { taken: 0n, blinding: null };
  const stored = view.signerRoles.lookup(chargedLeg);
  if (same(stored, P.chargedMark())) return { taken: 0n, blinding: null };
  /* A retry the chain holds open has taken nothing, so it is left out; one no longer open stays, since a total it did not
     take only widens the search, never the charge. */
  const others = input.others
    .filter(
      (o) => o.proposal === null || standingIn(view, bytesOf("a retry's identity", o.proposal.toLowerCase())) !== 'open'
    )
    .map((o) => treeOf(o, input.asset))
    .filter((t): t is NonNullable<typeof t> => t !== null);
  const missing = (why: string): never => {
    throw new ChargeNotBuilt(
      `what the chain keeps for the earlier retries of this run's leg is not ${why}, so a retry of this leg ` +
        "that was charged is missing from the company's records this device believes. This retry was not charged as a run of its " +
        `own instead: that would charge its whole ${input.run.total} to the period, counting its people a second time. Reload the ` +
        "page and try again; if it happens again, find the missing retry's record before paying these people"
    );
  };
  if (others.length > MOST_RETRIES_OF_A_LEG)
    missing(`worked out over more than ${MOST_RETRIES_OF_A_LEG} retries of one leg`);
  /* Every total some of the other retries make together, up to the leg's own total, which the chain never lets them pass. */
  let totals = new Set<bigint>([0n]);
  for (const o of others) {
    const next = new Set(totals);
    for (const t of totals) if (t + o.total <= input.leg.total) next.add(t + o.total);
    totals = next;
  }
  for (const t of [...totals].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const blinding = input.keys.blindings.find((b) => same(stored, P.legTakenOf(t, b)));
    if (blinding !== undefined) return { taken: t, blinding };
  }
  return missing("any total of the leg's other retries in the company's records");
}

/** Whether the chain holds a run as charged, read from one block's state: what a relaying device waits on before paying. */
export function runChargeStandingOf(
  deps: Pick<GovernedCallDeps, 'accountPure' | 'runtimeState' | 'accountLedger'>,
  input: { readonly accountState: Uint8Array; readonly proposal: string }
): RunChargeStanding {
  return standingIn(
    viewOf(deps, input.accountState),
    bytesOf("proposal's identity", String(input.proposal).toLowerCase())
  );
}

/** The record for one charge, composed now and used once; reading any field a charge never needs is a refusal. */
const recordForACharge = (
  fields: Required<
    Pick<
      AccountPrivateState,
      'assetId' | 'assetBlinding' | 'policy' | 'periodSpent' | 'legTaken' | 'payKeys' | 'totalBlinding'
    >
  >
): AccountPrivateState =>
  Object.freeze(
    recordAnswering(
      fields,
      (field) => new ChargeNotBuilt(`charging a run read "${field}" from this device, and a charge has never needed it`)
    )
  );

/** What the contract said refusing the charge: the first of the causes compact-runtime threw, in its words, else the message. */
const whatTheContractSaid = async (e: unknown): Promise<string> => {
  const { CompactError } = await import('@midnight-ntwrk/compact-runtime');
  let x: unknown = e;
  for (let depth = 0; typeof x === 'object' && x !== null && depth < 8; depth += 1) {
    if (CompactError.is(x)) return x.message.replace(/^failed assert: /u, '');
    x = 'cause' in x ? x.cause : undefined;
  }
  return messageOf(e);
};

/** What charging a run did: the proven charge, or null when the chain already holds the run as charged; and the period's total before it. */
interface ChargeBuilt {
  readonly proven: Uint8Array | null;
  readonly spent: bigint | null;
}

/**
 * The run is charged as what it was raised as: its salt made again from its record's fresh half and the leg it pays
 * again, or none. Answers the fresh half and the leg's tree, or null for a run of its own.
 */
const raisedAs = (P: ChargePure, r: RunToChargeOnTheWire, asset: string) => {
  const fresh = bytesOf("run's fresh salt", String(r.fresh ?? '').toLowerCase());
  const leg = r.retry === undefined ? null : treeOf(r.retry.leg, asset);
  if (r.retry !== undefined && leg === null) {
    throw new ChargeNotBuilt(
      'the leg this retry pays again does not make the root its record names, so this device cannot say what ' +
        'the retry may take without a charge. Reload the page and try again; if it happens again, do not pay it'
    );
  }
  if (
    !same(
      P.retrySaltOf(leg === null ? NO_LEG() : fromHex(leg.root), fresh),
      bytesOf("proposal's salt", String(r.salt).toLowerCase())
    )
  ) {
    throw new ChargeNotBuilt(
      leg === null
        ? "this run's proposal was not raised as a run of its own with the salt its record holds, so the chain will not charge it. If it " +
            'was raised before this version, withdraw it and raise it again'
        : "this retry's proposal was not raised over the leg its record names, so the chain will not charge it. If it was raised " +
            'before this version, withdraw it and raise it again'
    );
  }
  return { fresh, leg };
};

/** The run to charge, checked to be the proposal its identity names, with a window inside one period of its policy. */
const runAsRaised = (deps: Pick<GovernedCallDeps, 'accountPure'>, named: string, r: RunToChargeOnTheWire) => {
  const account = String(named).toLowerCase();
  if (!HEX64.test(account)) throw new ChargeNotBuilt('this charge is not for a company account this device can name');
  const asset = String(r.asset).toLowerCase();
  const vault = String(r.vault).toLowerCase();
  const tree = treeOf(r, asset);
  if (tree === null) throw new ChargeNotBuilt("this run's leaves and amounts do not make the root its record names");
  const terms = {
    proposal: bytesOf("proposal's identity", String(r.proposal).toLowerCase()),
    runVault: bytesOf('vault', vault),
    root: fromHex(tree.root),
    payees: BigInt(r.leaves.length),
    opensAt: digitsOf("window's opening", r.opensAt),
    closesAt: digitsOf("window's closing", r.closesAt),
    required: digitsOf('approvals needed', r.required),
    salt: bytesOf("proposal's salt", String(r.salt).toLowerCase())
  } satisfies RunTerms;
  if (!same(pureOf(deps).runIdOf(terms), terms.proposal)) {
    throw new ChargeNotBuilt(
      'this run, its window, its vault or the approvals it needs are not the ones its proposal was raised ' +
        'with. Reload the page and try again; if it happens again, do not pay it'
    );
  }
  const opening = policyOpeningFromWire(r.policy);
  const period = periodOf(opening, terms);
  if (period === null) {
    throw new ChargeNotBuilt(
      "this run's window does not lie inside one period of its vault's spending policy, so it cannot be " +
        'charged; raise it again inside one period'
    );
  }
  return { account, r, asset, vault, terms, tree, opening, period };
};

/** The charge built with the record handed in; the contract's refusal is told in its own words. */
const chargeBuilt = async (
  deps: GovernedCallDeps,
  account: string,
  chain: AccountCallChain,
  record: AccountPrivateState,
  args: unknown[]
): Promise<Awaited<ReturnType<GovernedCallDeps['contracts']['buildCall']>>> => {
  const { coinPublicKey, encryptionPublicKey } = throwawayKeys(deps);
  try {
    return await deps.contracts.buildCall(
      deps.accountZkConfig,
      {
        compiledContract: deps.accountCompiled,
        circuitId: 'clearRun',
        contractAddress: account,
        coinPublicKey,
        /* A charge moves no coin, so the builder is given no commitment tree to read. */
        network: deps.network,
        read: { contract: chain.accountState, zswap: SPENDS_NO_COIN, parameters: chain.parameters },
        initialPrivateState: record,
        args
      },
      encryptionPublicKey
    );
  } catch (e) {
    if (e instanceof ChargeNotBuilt) throw e;
    throw new ChargeNotBuilt(`this run could not be charged to its period: ${await whatTheContractSaid(e)}`, {
      cause: e
    });
  }
};

/**
 * One approved run charged to its period, built and proved here; refused before anything is built where the run, its
 * period or its total cannot be read, and not built at all where the chain already holds it as charged.
 */
export async function buildClearRun(
  deps: GovernedCallDeps,
  input: {
    readonly account: string;
    readonly run: RunToChargeOnTheWire;
    readonly runs: readonly RunTreeOnTheWire[];
    readonly chain: AccountCallChain;
  }
): Promise<ChargeBuilt> {
  const { account, r, asset, vault, terms, tree, opening, period } = runAsRaised(deps, input.account, input.run);
  const P = pureOf(deps);
  const view = viewOf(deps, input.chain.accountState);
  const standing = standingIn(view, terms.proposal);
  if (standing === 'not-open') {
    throw new ChargeNotBuilt('the chain holds no open proposal for this run, so there is nothing to charge');
  }
  if (standing === 'charged') return { proven: null, spent: null };
  const {
    spent,
    keys: periodKeys,
    held
  } = periodTotalIn(deps, view, {
    vault,
    asset,
    assetBlinding: r.assetBlinding,
    payKeys: r.payKeys,
    policy: r.policy,
    period: period.toString(),
    runs: input.runs
  });
  const { fresh, leg } = raisedAs(P, r, asset);
  const taken =
    leg === null
      ? { taken: 0n, blinding: null }
      : legTakenHere(P, view, {
          keys: periodKeys,
          leg,
          run: tree,
          others: r.retry!.others,
          asset
        });
  const record = recordForACharge({
    assetId: bytesOf('currency', asset),
    assetBlinding: bytesOf("account's asset blinding", String(r.assetBlinding).toLowerCase()),
    policy: opening,
    periodSpent: spent,
    legTaken: taken.taken,
    payKeys: Object.fromEntries([...held].map(([epoch, key]) => [String(epoch), key])),
    totalBlinding: taken.blinding ?? periodKeys.blinding
  });
  const built = await chargeBuilt(deps, account, input.chain, record, [
    terms,
    tree.top,
    tree.total,
    period,
    ...retryArgsOf(fresh, leg === null ? undefined : { leg: fromHex(leg.root), legTop: leg.top, legTotal: leg.total })
  ]);
  if (built.private.nextPrivateState !== record) {
    throw new ChargeNotBuilt(
      "the charge changed this device's record for the company, and nothing here keeps a record between calls"
    );
  }
  const proven = await deps.prove(built.private.unprovenTx, 'clearRun');
  return { proven: proven.serialize(), spent };
}
