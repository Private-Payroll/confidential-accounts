/**
 * What a governed call is called with: the circuit's arguments from its order, a proposal's identity and the keys a
 * spending policy is kept under, each made by the account's own functions.
 */
import { bytesOf, toHex } from 'vaults-core/core/crypto.js';
import { policyOpeningFromWire, type PolicyOpeningOnTheWire } from 'vaults-core/midnight/spending-policy-record.js';

import {
  assetKeyMadeHere,
  digitsOf,
  governancePayloadOf,
  policyBarOf,
  policyCommitmentMadeHere,
  removalThresholdOf,
  thresholdOf
} from './governance-payload.js';
import { type GovernedCallDeps, ZERO_32 } from './governed-call-builder.js';
import {
  type GovernedCallOrder,
  type RaiseAdoptionOrder,
  type RaiseGovernanceOrder,
  type RaisePayKeyOrder,
  type RaiseRunOrder,
  raisesARun,
  type RoundChangeOnTheWire
} from './governed-call-wire.js';

/** The last chain time a raise may land at, refused unless this device read it from the proposal's record. */
export const deadlineOf = (raiseBy: string | undefined): bigint => {
  if (raiseBy === undefined) {
    throw new Error(
      "this proposal's record does not carry a signed time of writing, so the time the chain takes its raise by is " +
        "not known and it can never be raised. Nothing was built or sent. Write the change down again from a signer's device, " +
        'which signs its record, and raise that one.'
    );
  }
  return digitsOf('time to send it by', raiseBy);
};

/** What a raise passes after its parts: the deadline read from its record, then the record anchor's head it read. */
export const raiseTailOf = (raiseBy: string | undefined, head: Uint8Array | undefined): [bigint, Uint8Array] => {
  const deadline = deadlineOf(raiseBy);
  if (head === undefined) {
    throw new Error("the record anchor's head this raise is built over was not read, so nothing was built or sent.");
  }
  return [deadline, head];
};

/**
 * The circuit's arguments, from the order and, for a raise, the `raiseBy` the device read from the
 * proposal's own record, which is the circuit's last argument, its `deadline`.
 */
export function argumentsFor(order: GovernedCallOrder, raiseBy?: string, head?: Uint8Array): unknown[] {
  const parts = partsFor(order);
  return order.circuit === 'propose' ? [...parts, ...raiseTailOf(raiseBy, head)] : parts;
}

/** Stand-ins in a governance raise's arguments, replaced with the contract's own values before the call is built. */
const GOVERNANCE_PAYLOAD = Symbol('the governance payload');
const NO_VAULT = Symbol('no vault');

/** The circuit's arguments but a raise's deadline, from the order and from nothing else. */
function partsFor(order: GovernedCallOrder): unknown[] {
  if (order.circuit === 'approve' || order.circuit === 'cancel')
    return [bytesOf("proposal's identity", order.proposal)];
  if (order.circuit === 'removeSignerAndSetThreshold') {
    /* A removal marks the leaf's own slot vacant. */
    return [
      bytesOf("signer's leaf", order.leaf),
      removalThresholdOf(order.threshold),
      bytesOf("leaving signer's retirement", order.retirement),
      bytesOf("proposal's identity", order.proposal)
    ];
  }
  if (order.circuit === 'setThreshold') {
    return [thresholdOf(order.threshold), bytesOf("proposal's identity", order.proposal)];
  }
  if (order.circuit === 'setVaultThreshold') {
    return [
      bytesOf('vault', order.vault),
      thresholdOf(order.threshold),
      bytesOf("proposal's identity", order.proposal)
    ];
  }
  if (order.circuit === 'adopt') {
    return [bytesOf('vault', order.vault), bytesOf("proposal's identity", order.proposal)];
  }
  if (order.circuit === 'setPolicy') {
    return [
      bytesOf('vault', order.vault),
      bytesOf("policy's commitment", order.commitment),
      bytesOf("proposal's identity", order.proposal)
    ];
  }
  if (order.circuit === 'setPolicyBar') {
    return [policyBarOf(order.bar), bytesOf("proposal's identity", order.proposal)];
  }
  if (order.circuit === 'rotateCompanyKeys') {
    return [bytesOf("new pay key's commitment", order.commitment), bytesOf("proposal's identity", order.proposal)];
  }
  if (!raisesARun(order)) {
    // A governance raise passes the payload, empty run parts and the vault no vault can equal; both stand-ins are
    // replaced with the contract's own values where the call is built.
    return [GOVERNANCE_PAYLOAD, ZERO_32, 0n, 0n, 0n, 0n, false, NO_VAULT];
  }
  return [...runPartsOf(order)];
}

/** A run raise's arguments, on the merged circuit's run branch. */
export function runPartsOf(
  order: RaiseRunOrder
): readonly [Uint8Array, Uint8Array, bigint, bigint, bigint, bigint, boolean, Uint8Array] {
  const r = order.run;
  const payees = digitsOf('number of people paid', r.payees);
  const opensAt = digitsOf("window's opening", r.opensAt);
  const closesAt = digitsOf("window's close", r.closesAt);
  if (payees < 1n) throw new Error('a run pays at least one person, and this one names none. Nothing was built.');
  if (opensAt >= closesAt) throw new Error("this run's window closes before it opens. Nothing was built.");
  /* The merged circuit on its run branch: no opaque payload, and `isRun` set. */
  const required = digitsOf('approvals the run needs', r.required ?? '0');
  return [
    ZERO_32,
    bytesOf('payout root', r.root),
    payees,
    opensAt,
    closesAt,
    required,
    true,
    bytesOf('vault', r.vault)
  ];
}

/** What a raise that is not a run changes: a seat or a threshold, a vault adopted, or the pay-record key committed. */
export const raisedChange = (
  order: RaiseGovernanceOrder | RaiseAdoptionOrder | RaisePayKeyOrder
): RoundChangeOnTheWire => ('adoption' in order ? order.adoption : 'payKey' in order ? order.payKey : order.governance);

/** A governance proposal's payload and its identity on the chain, each the hexadecimal of its thirty-two bytes. */
export interface ProposalIdentity {
  readonly digest: string;
  readonly chainId: string;
  /** The value a governance proposal names in place of a vault. */
  readonly noVault: string;
}

/**
 * The payload a governance change commits to and its identity under `salt`, by the contract's own functions, so what a
 * device files is what the chain will compute.
 */
export function identityOfAChange(
  deps: Pick<GovernedCallDeps, 'accountPure'>,
  change: RoundChangeOnTheWire,
  salt: string
): ProposalIdentity {
  const P = deps.accountPure;
  const digest = governancePayloadOf(deps, change);
  const noVault = P.noVault();
  return {
    digest: toHex(digest),
    chainId: toHex(P.proposalIdOf(digest, noVault, bytesOf("proposal's salt", salt))),
    noVault: toHex(noVault)
  };
}

/** The approvals a run of `total` needs under `policy`, or null above every band, each by the contract's own function. */
const bandApprovalsMadeHere = (
  deps: Pick<GovernedCallDeps, 'accountPure'>,
  policy: PolicyOpeningOnTheWire,
  total: string
): string | null => {
  const P = deps.accountPure;
  if (typeof P.bandApprovals !== 'function') {
    throw new Error(
      "this device was not given the account's functions for a policy's bands, so nothing was worked out."
    );
  }
  const { bands } = policyOpeningFromWire(policy).terms;
  const amount = digitsOf("run's total", total);
  return P.fitsABand(bands, amount) ? P.bandApprovals(bands, amount).toString() : null;
};

/**
 * Where the chain keeps one vault's spending policy for one currency and what a policy commits to, each by the
 * contract's own function; given an opening and a run's total, the approvals its band needs too.
 */
export interface SpendingPolicyKeys {
  readonly assetKey: string;
  readonly policyKey: string;
  readonly onKey: string;
  readonly barKey: string;
  readonly commitment: string | null;
  /** The approvals the band a run's total fits needs, as digits, or null above every band: a run never charged. */
  readonly required?: string | null;
}

export function spendingPolicyKeysOf(
  deps: Pick<GovernedCallDeps, 'accountPure'>,
  input: {
    readonly vault: string;
    readonly asset: string;
    readonly assetBlinding: string;
    readonly policy?: PolicyOpeningOnTheWire;
    /** A run's total, as decimal digits; with `policy`, the approvals its band needs are worked out too. */
    readonly total?: string;
  }
): SpendingPolicyKeys {
  const P = deps.accountPure;
  if (
    typeof P.policyKeyOf !== 'function' ||
    typeof P.policyOnKeyOf !== 'function' ||
    typeof P.policyBarKey !== 'function'
  ) {
    throw new Error(
      "this device was not given the account's functions for a spending policy, so nothing was worked out."
    );
  }
  const assetKey = assetKeyMadeHere(deps, input.asset, input.assetBlinding);
  return {
    assetKey,
    policyKey: toHex(P.policyKeyOf(bytesOf('vault', input.vault), bytesOf("currency's key", assetKey))),
    onKey: toHex(P.policyOnKeyOf(bytesOf('vault', input.vault))),
    barKey: toHex(P.policyBarKey()),
    commitment: input.policy === undefined ? null : policyCommitmentMadeHere(deps, input.policy),
    ...(input.policy === undefined || input.total === undefined
      ? {}
      : { required: bandApprovalsMadeHere(deps, input.policy, input.total) })
  };
}

/** The arguments as the circuit is handed them, with the contract's own payload and no-vault in place. */
export const argumentsBuilt = (deps: Pick<GovernedCallDeps, 'accountPure'>, order: GovernedCallOrder): unknown[] => {
  const args = partsFor(order);
  if (order.circuit !== 'propose' || raisesARun(order)) return args;
  return args.map((a) =>
    a === GOVERNANCE_PAYLOAD
      ? governancePayloadOf(deps, raisedChange(order))
      : a === NO_VAULT
        ? deps.accountPure.noVault()
        : a
  );
};
