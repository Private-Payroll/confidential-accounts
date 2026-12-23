/**
 * Why a call to the company account is refused before it is built, each refusal naming what was refused, with nothing
 * built or sent.
 */
import { bytesOf, toHex } from 'vaults-core/core/crypto.js';
import { raiseMayStillLandAt } from 'vaults-core/core/proposal-filing.js';

import { sameGovernance } from './governance-compared.js';
import {
  adoptionPayloadOf,
  assetKeyMadeHere,
  governancePayloadOf,
  payKeyPayloadOf,
  policyBarOf,
  policyBarPayloadOf,
  policyCommitmentMadeHere,
  removalPayloadOf,
  removalThresholdOf,
  spendingPolicyPayloadOf,
  thresholdOf,
  vaultThresholdPayloadOf
} from './governance-payload.js';
import { raisedChange, runPartsOf } from './governed-call-arguments.js';
import type { GovernedCallDeps } from './governed-call-builder.js';
import {
  type GovernedCallOrder,
  NotWhatThisDeviceOpened,
  type OpenedRound,
  raisesARun,
  RecordDoesNotAddUp,
  type RoundChangeOnTheWire
} from './governed-call-wire.js';

/** A field an approval never reads: reading one means the circuit changed under this device, so no value is guessed. */
export class NotReadByAnApproval extends Error {
  constructor(readonly field: string) {
    super(
      `approving a proposal read "${field}" from this device, and an approval has never needed it. ` +
        "The company's contract is not the one this page was built for; nothing was built or sent. " +
        'Reload the page to use the current build.'
    );
    this.name = 'NotReadByAnApproval';
  }
}

/** A circuit that changed the record it was handed, which this design would drop. */
export class RecordChangedByTheCall extends Error {
  constructor(readonly circuit: string) {
    super(
      `the "${circuit}" call changed this device's record for the company, and nothing here keeps a ` +
        'record between calls, so the change would be lost. Nothing was proved or sent. The ' +
        "company's contract is not the one this page was built for."
    );
    this.name = 'RecordChangedByTheCall';
  }
}

export const ACCOUNT_FIELDS = [
  'assetBlinding',
  'assetId',
  'proposalSalt',
  'changeAmount',
  'changeBatchDigest'
] as const;

/**
 * Thrown when anything handed to the page's builder carries a wallet's coin secret key, which spends every shielded coin
 * the person owns; only their own wallet proves a seat with it.
 */
export class WalletKeyNotForAPage extends Error {
  constructor() {
    super(
      'this page was handed the key a wallet takes an invited seat with, and that key spends every coin the wallet holds, so ' +
        'nothing was built or sent. Take the seat from your own wallet, never from a page; if a page asked you for it, do not ' +
        'use that page again.'
    );
    this.name = 'WalletKeyNotForAPage';
  }
}

export const refuseAWalletsCoinKey = (...given: unknown[]): void => {
  if (given.some((x) => typeof x === 'object' && x !== null && 'invite' in x)) throw new WalletKeyNotForAPage();
};

/** The record, with the invitation a wallet takes a seat by a refusal rather than a value: no circuit this page builds reads it. */
export const withNoInvitation = <T extends object>(record: T): T =>
  Object.defineProperty(record, 'invite', {
    enumerable: false,
    get: () => {
      throw new WalletKeyNotForAPage();
    }
  });

/** What each call is called in a sentence a person reads. */
const CALLED: Readonly<Record<string, string>> = {
  approve: 'approval',
  propose: 'proposal',
  removeSignerAndSetThreshold: 'removal',
  setThreshold: 'threshold change',
  adopt: 'adoption of the vault',
  setVaultThreshold: "change of a vault's approvals needed",
  cancel: 'withdrawal',
  setPolicy: 'spending policy',
  setPolicyBar: 'change of the approvals a policy change needs'
};

/**
 * Why a call could not be built, in the contract's or the witness's own words: a witness's refusal arrives one level
 * down inside a generic failure, so its sentence is brought up.
 */
export class CallNotBuilt extends Error {
  constructor(
    readonly circuit: string,
    why: string,
    options?: { cause?: unknown }
  ) {
    super(
      `this ${CALLED[circuit] ?? 'proposal'} could not be built on this device: ${why}. Nothing was proved or sent.`,
      options
    );
    this.name = 'CallNotBuilt';
  }
}

export const theWitnessSaid = (circuit: string, e: unknown): unknown => {
  if (typeof e !== 'object' || e === null || !('_tag' in e) || e._tag !== 'ContractRuntimeError' || !('cause' in e))
    return e;
  const inner = e.cause;
  return inner instanceof Error && inner.message.length > 0
    ? new CallNotBuilt(circuit, inner.message, { cause: e })
    : e;
};

/** The identity the change or run and the salt `order` was handed make, by the contract's own functions. */
function identityOrdered(
  deps: Pick<GovernedCallDeps, 'accountPure'>,
  order: Exclude<GovernedCallOrder, { readonly circuit: 'cancel' }>
): Uint8Array {
  const P = deps.accountPure;
  if (order.circuit === 'approve') {
    return P.proposalIdOf(
      governancePayloadOf(deps, order.of!.governance),
      P.noVault(),
      bytesOf("proposal's salt", order.of!.proposalSalt)
    );
  } else if (order.circuit === 'propose' && raisesARun(order)) {
    const [, root, payees, opensAt, closesAt, required, , vault] = runPartsOf(order);
    return P.proposalIdOf(
      P.runPayload(root, payees, opensAt, closesAt, required),
      vault,
      bytesOf("proposal's salt", order.half.proposalSalt)
    );
  } else if (order.circuit === 'propose') {
    return P.proposalIdOf(
      governancePayloadOf(deps, raisedChange(order)),
      P.noVault(),
      bytesOf("proposal's salt", order.half.proposalSalt)
    );
  } else if (order.circuit === 'removeSignerAndSetThreshold') {
    return P.proposalIdOf(
      removalPayloadOf(deps, order.leaf, removalThresholdOf(order.threshold), order.retirement),
      P.noVault(),
      bytesOf("proposal's salt", order.proposalSalt)
    );
  } else if (order.circuit === 'adopt') {
    return P.proposalIdOf(
      adoptionPayloadOf(deps, order.vault),
      P.noVault(),
      bytesOf("proposal's salt", order.proposalSalt)
    );
  } else if (order.circuit === 'setVaultThreshold') {
    return P.proposalIdOf(
      vaultThresholdPayloadOf(deps, order.vault, order.threshold),
      P.noVault(),
      bytesOf("proposal's salt", order.proposalSalt)
    );
  } else if (order.circuit === 'setPolicy') {
    return P.proposalIdOf(
      spendingPolicyPayloadOf(
        deps,
        order.vault,
        assetKeyMadeHere(deps, order.asset, order.assetBlinding),
        order.commitment
      ),
      P.noVault(),
      bytesOf("proposal's salt", order.proposalSalt)
    );
  } else if (order.circuit === 'rotateCompanyKeys') {
    return P.proposalIdOf(
      payKeyPayloadOf(deps, order.commitment),
      P.noVault(),
      bytesOf("proposal's salt", order.proposalSalt)
    );
  } else if (order.circuit === 'setPolicyBar') {
    return P.proposalIdOf(
      policyBarPayloadOf(deps, order.bar),
      P.noVault(),
      bytesOf("proposal's salt", order.proposalSalt)
    );
  } else {
    return P.proposalIdOf(
      P.setThresholdPayload(thresholdOf(order.threshold)),
      P.noVault(),
      bytesOf("proposal's salt", order.proposalSalt)
    );
  }
}

/**
 * A call is built only for the proposal the service wrote down: the identity its change or run and salt make here must
 * be the recorded one, since the chain would otherwise hold or act on a proposal the record does not describe.
 */
export function refuseARaiseThatIsNotTheRecordedOne(
  deps: Pick<GovernedCallDeps, 'accountPure'>,
  order: GovernedCallOrder
): void {
  if ((order.circuit === 'approve' && order.of === undefined) || order.circuit === 'cancel') return;
  const made = identityOrdered(deps, order);
  if (toHex(made) !== String(order.proposal).toLowerCase()) {
    throw new Error(
      order.circuit === 'propose'
        ? 'the proposal this device was asked to raise is not the one the company wrote down: its parts and its salt ' +
            'make another identity. Nothing was built or sent. Reload the page and try again.'
        : order.circuit === 'approve'
          ? 'the proposal this device was asked to approve is not for the change asked for here. Nothing was built or ' +
            'sent. Reload the page and try again; if it happens again, do not approve it.'
          : 'the approved proposal this device was asked to act on is not for this change: the change and its salt make ' +
            'another identity. Nothing was built or sent. Reload the page and try again.'
    );
  }
}

const same = (a: unknown, b: unknown): boolean => String(a).toLowerCase() === String(b).toLowerCase();
const changeNamed = (g: RoundChangeOnTheWire | undefined): string =>
  g?.kind === 'threshold' || g?.kind === 'vault-threshold'
    ? 'threshold'
    : g?.kind === 'adopt-vault'
      ? 'vault adopted'
      : g?.kind === 'pay-key'
        ? 'pay-record key'
        : g?.kind === 'spending-policy'
          ? 'policy'
          : g?.kind === 'policy-bar'
            ? 'policy bar'
            : g?.kind === 'recover-anchor'
              ? 'recovery'
              : g?.kind === 'add-signer'
                ? 'invitation'
                : g?.kind === 'retire-vault'
                  ? 'vault retired'
                  : 'leaf';

/**
 * Each carrying out is held to the change this device opened and refused by name where it differs; answers whether
 * `order` is one of them, so its check is done.
 */
type CarryingOut = Extract<
  GovernedCallOrder,
  {
    readonly circuit:
      | 'removeSignerAndSetThreshold'
      | 'setThreshold'
      | 'setVaultThreshold'
      | 'adopt'
      | 'setPolicy'
      | 'setPolicyBar'
      | 'rotateCompanyKeys';
  }
>;
const carryingOutRefused = (
  deps: Pick<GovernedCallDeps, 'accountPure'>,
  order: GovernedCallOrder,
  g: OpenedRound['governance'],
  refuse: (value: string) => never
): order is CarryingOut => {
  if (order.circuit === 'removeSignerAndSetThreshold') {
    if (g?.kind !== 'remove-signer' || order.removing !== true || !same(order.leaf, g.leaf)) refuse('leaf');
    /* The threshold carried out is the one the removal was raised with: none or 0 keeps the threshold in force. */
    const raised = g?.kind === 'remove-signer' ? (g.threshold ?? '0') : '0';
    if (removalThresholdOf(order.threshold) !== removalThresholdOf(raised)) refuse('threshold');
    if (g?.kind !== 'remove-signer' || !same(order.retirement, g.retirement)) refuse('retirement');
    return true;
  }
  if (order.circuit === 'setThreshold') {
    if (g?.kind !== 'threshold' || thresholdOf(order.threshold) !== thresholdOf(g.threshold)) {
      refuse('threshold');
    }
    return true;
  }
  if (order.circuit === 'setVaultThreshold') {
    if (
      g?.kind !== 'vault-threshold' ||
      !same(order.vault, g.vault) ||
      thresholdOf(order.threshold) !== thresholdOf(g.threshold)
    ) {
      refuse('threshold');
    }
    return true;
  }
  if (order.circuit === 'adopt') {
    if (g?.kind !== 'adopt-vault' || !same(order.vault, g.vault)) refuse('vault adopted');
    return true;
  }
  if (order.circuit === 'setPolicy') {
    // The vault, the currency's key made here and the commitment the opening this device holds makes must all be the
    // approved proposal's own.
    if (
      g?.kind !== 'spending-policy' ||
      !same(order.vault, g.vault) ||
      !same(order.commitment, g.commitment) ||
      !same(assetKeyMadeHere(deps, order.asset, order.assetBlinding), g.assetKey) ||
      !same(policyCommitmentMadeHere(deps, order.policy), g.commitment)
    ) {
      refuse('policy');
    }
    return true;
  }
  if (order.circuit === 'setPolicyBar') {
    if (g?.kind !== 'policy-bar' || policyBarOf(order.bar) !== policyBarOf(g.bar)) refuse('policy bar');
    return true;
  }
  if (order.circuit === 'rotateCompanyKeys') {
    const made = deps.accountPure.payKeyCommitmentOf?.(bytesOf('pay key', order.payKey));
    if (
      g?.kind !== 'pay-key' ||
      !same(order.commitment, g.commitment) ||
      made === undefined ||
      !same(toHex(made), g.commitment)
    ) {
      refuse('pay-record key');
    }
    return true;
  }
  return false;
};

/**
 * Every value the service sent must be the one this device opened, or the call is refused naming it, but two: the
 * account's asset blinding, which is the service's, and the run itself, only as good as the record it is kept beside.
 */
export function refuseWhatThisDeviceDidNotOpen(
  deps: Pick<GovernedCallDeps, 'accountPure'>,
  order: GovernedCallOrder,
  opened: OpenedRound
): void {
  if (typeof opened !== 'object' || opened === null) {
    throw new Error(
      "this device could not read the company's record of this proposal, so nothing was built or sent. " +
        'Reload the page and try again.'
    );
  }
  const P = deps.accountPure;
  const c = order.circuit;
  const refuse = (value: string): never => {
    throw new NotWhatThisDeviceOpened(value, c);
  };
  const made = toHex(
    P.proposalIdOf(
      bytesOf("proposal's payload", opened.digest),
      bytesOf('vault', opened.vault),
      bytesOf("proposal's salt", opened.salt)
    )
  );
  if (!same(made, opened.chainId)) throw new RecordDoesNotAddUp(c);
  if (!same(order.proposal, opened.chainId)) refuse('proposal identity');
  const saltHanded =
    order.circuit === 'propose'
      ? order.half.proposalSalt
      : order.circuit === 'approve'
        ? order.of?.proposalSalt
        : order.circuit === 'cancel'
          ? undefined
          : order.proposalSalt;
  if (saltHanded !== undefined && !same(saltHanded, opened.salt)) refuse('salt');
  const g = opened.governance;
  if (g !== undefined) {
    if (!same(opened.vault, toHex(P.noVault()))) refuse('vault');
    if (!same(toHex(governancePayloadOf(deps, g)), opened.digest)) refuse(changeNamed(g));
  }
  if (order.circuit === 'approve') {
    if (order.of !== undefined && (g === undefined || !sameGovernance(order.of.governance, g))) {
      refuse(changeNamed(order.of.governance));
    }
    return;
  }
  /* A withdrawal names only the proposal, and the proposal is the one this device opened. */
  if (order.circuit === 'cancel') return;
  if (carryingOutRefused(deps, order, g, refuse)) return;
  if (raisesARun(order)) {
    if (g !== undefined) refuse('change');
    const [, root, payees, opensAt, closesAt, required, , vault] = runPartsOf(order);
    if (!same(toHex(P.runPayload(root, payees, opensAt, closesAt, required)), opened.digest)) refuse('run');
    if (!same(toHex(vault), opened.vault)) refuse('run vault');
  } else if (g === undefined || !sameGovernance(raisedChange(order), g)) {
    refuse(changeNamed(raisedChange(order)));
  }
  const h = opened.half;
  if (h === undefined) {
    throw new Error(
      "this device could not read the change sealed in the company's record of this proposal, so it cannot " +
        'send it. Nothing was built or sent. Reload the page and try again.'
    );
  }
  if (!same(order.half.assetId, h.assetId)) refuse('asset');
  if (String(order.half.changeAmount) !== String(h.changeAmount)) refuse('amount');
  if (!same(order.half.changeBatchDigest, h.changeBatchDigest)) refuse('payments digest');
}

/** A raise refused before it is built: by this device's clock the chain no longer takes it, and never will. */
export class RaiseTooLate extends Error {
  readonly nothingWasSent = true;
  constructor(readonly raiseBy: string) {
    super(
      `the chain takes this proposal's raise only before ${new Date(Number(raiseBy) * 1000).toISOString()}, and by this ` +
        "device's clock that time has passed, so it can never be raised. Nothing was built or sent. Withdraw it if it is " +
        'written down, and raise it again.'
    );
    this.name = 'RaiseTooLate';
  }
}

/** Refuses a raise once this device's clock has reached the deadline it would carry. */
export const refuseARaisePastItsTime = (deps: Pick<GovernedCallDeps, 'now'>, raiseBy: string): void => {
  if (!raiseMayStillLandAt(raiseBy, (deps.now ?? Date.now)())) throw new RaiseTooLate(raiseBy);
};
