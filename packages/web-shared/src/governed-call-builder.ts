/** A proposal raised or approved, built and proved on the signer's own device in the proving worker: each call is
 * handed a record composed for it alone, checked unchanged after it, and wiped. */
import {
  canonicalContractAddress,
  type CompactTypeBytes,
  type CompactTypeMerkleTreeDigest,
  type ContractState,
  encodeContractAddress,
  type StateBoundedMerkleTree
} from '@midnight-ntwrk/compact-runtime';
import type { Contract as CompiledCircuits } from '@midnightntwrk/compact-js';
import type * as Ledger from '@midnightntwrk/ledger-v9';

import type {
  Contract as AccountContract,
  ledger as accountLedgerOf,
  pureCircuits
} from '../../../contracts/managed/contract/index.js';
import type { AccountPrivateState, PolicyOpening } from '../../../contracts/src/witnesses.js';
import type { Hex } from '../../../src/core/crypto.js';
import { CIRCUITS_THAT_READ_NO_WITNESS } from '../../../src/midnight/governed-call.js';
import {
  cellsOf,
  maybeCellsOf,
  SEALED_KEY_BYTES,
  sealedPayKeyFrom,
  SEALING_KEY_BYTES,
  sealingKeyFrom
} from '../../../src/midnight/on-chain-seal.js';
import { newestPayKeyEpochIn } from '../../../src/midnight/pay-key-commitment.js';
import type { DetailsOfKind } from '../../../src/midnight/payout-tree.js';
import { policyOpeningFromWire } from '../../../src/midnight/spending-policy-record.js';
import { ACCOUNT_CIRCUITS_A_DEVICE_GOVERNS } from '../../../src/midnight/vault-contract.js';
import type { AccountStartPure, VaultStartPure } from '../../../src/midnight/vault-start.js';
import { AnchorNotBuilt, anchorPure } from './account-anchors-read.js';
import { anchorHeadIn } from './account-anchors-read.js';
import { ABSENT_FROM_A_SIGNERS_CALL, payKeysAtFounding, recordAnswering, signersRecord } from './account-record.js';
import { type ContractCalls, SPENDS_NO_COIN } from './contract-call-built.js';
import {
  bytesOf,
  digitsOf,
  governancePayloadOf,
  hexOf,
  invitationThresholdOf,
  refuseAnAssetBlindingNotOfThePayKey
} from './governance-payload.js';
import { argumentsBuilt, raiseTailOf } from './governed-call-arguments.js';
import {
  NotReadByAnApproval,
  RecordChangedByTheCall,
  refuseARaisePastItsTime,
  refuseARaiseThatIsNotTheRecordedOne,
  refuseAWalletsCoinKey,
  refuseWhatThisDeviceDidNotOpen,
  theWitnessSaid,
  withNoInvitation
} from './governed-call-refusals.js';
import { type AccountCallChain, type GovernedCallOrder, type OpenedRound, raisesARun } from './governed-call-wire.js';
import { signerHalfOf, type SignerMaterial } from './private-state.js';
import { refuseARunWindowPastTheCap } from './run-window-refused.js';
import { throwawayKeys } from './vault-builder.js';
import type { Provable } from './vault-proof-workers.js';
import { refuseWhatThisDeviceDidNotMake } from './what-this-device-made.js';
export {
  type AccountDeployed,
  accountDeployedIn,
  anchorHeadsAfter,
  type AnchorLanded,
  AnchorNotBuilt,
  anchorsLandedIn,
  type AnchorsOnChain,
  batchHoldersIn,
  type HeadStepAsked,
  lastRecoveryIn,
  seatsNamedBy,
  signerRootOf,
  signersMakeTheirRoot
} from './account-anchors-read.js';
export {
  type CallOnTheAccount,
  callsOnTheAccountIn,
  PROPOSAL_CLOSING_CIRCUITS,
  type RoundOnChain,
  runsOutrunIn,
  vouchedRunIdentityOf,
  type VouchedRunOnTheWire,
  type VouchingRun,
  vouchingRunsIn
} from './account-calls-read.js';
export {
  argumentsFor,
  identityOfAChange,
  type ProposalIdentity,
  type SpendingPolicyKeys,
  spendingPolicyKeysOf
} from './governed-call-arguments.js';
export {
  CallNotBuilt,
  NotReadByAnApproval,
  RaiseTooLate,
  RecordChangedByTheCall,
  refuseARaiseThatIsNotTheRecordedOne,
  refuseWhatThisDeviceDidNotOpen,
  WalletKeyNotForAPage
} from './governed-call-refusals.js';
export {
  type AccountCallChain,
  type GovernanceOnTheWire,
  type GovernedCallOrder,
  NotWhatThisDeviceOpened,
  type OpenedRound,
  type RaiseHalfOnTheWire,
  type RaiseRunOrder,
  raisesARun,
  RecordDoesNotAddUp,
  type RoundChangeOnTheWire,
  type RunOnTheWire
} from './governed-call-wire.js';

export { governancePayloadOf };

export type { SignerMaterial } from './private-state.js';

export const ZERO_32 = new Uint8Array(32);

export interface GovernedCallDeps {
  readonly ledger: typeof Ledger;
  readonly runtimeState: Pick<typeof ContractState, 'deserialize'>;
  /** The one call builder, the one that takes the record as a value: no entry point that reads or writes a store. */
  readonly contracts: Pick<ContractCalls, 'buildCall'>;
  /** The network the ask names, whose settings every call is built with. */
  readonly network: string;
  /** The company account's compiled contract, with the account's own witnesses. */
  readonly accountCompiled: unknown;
  /** Hands out the account circuits' verifying keys. */
  readonly accountZkConfig: unknown;
  /** Proves an unproven transaction for the circuit it names. */
  readonly prove: (unproven: Provable, circuit?: string) => Promise<{ serialize(): Uint8Array }>;
  /** The company account's own pure circuits, which make a proposal's identity from its parts. */
  readonly accountPure: {
    runPayload(root: Uint8Array, payees: bigint, opensAt: bigint, closesAt: bigint, required: bigint): Uint8Array;
    proposalIdOf(payload: Uint8Array, vault: Uint8Array, salt: Uint8Array): Uint8Array;
    /** A run's salt, `retrySaltOf(leg, fresh)`: asked for where a payroll run is raised, approved or charged. */
    retrySaltOf?(legRoot: Uint8Array, fresh: Uint8Array): Uint8Array;
    signerInvitePayload(address: Uint8Array, scope: Uint8Array, threshold: bigint): Uint8Array;
    /** Present where a signer's removal is built; asked for only then. */
    removeAndSetThresholdPayload?(leaf: Uint8Array, threshold: bigint, retirement: Uint8Array): Uint8Array;
    setThresholdPayload(threshold: bigint): Uint8Array;
    /** Present where a vault's own approvals needed are changed; asked for only then. */
    setVaultThresholdPayload?(vault: Uint8Array, threshold: bigint): Uint8Array;
    /** Present where a vault's adoption is built; asked for only then. */
    adoptVaultPayload?(vault: Uint8Array): Uint8Array;
    /** Present where a vault's retire is built; asked for only then. */
    vaultChangePayload?: (typeof pureCircuits)['vaultChangePayload'];
    /** Present where the pay-record key's round is built; asked for only then. */
    payKeyPayload?(commitment: Uint8Array): Uint8Array;
    /** The commitment to a pay-record key; asked for only when a payroll run is approved. */
    payKeyCommitmentOf?(key: Uint8Array): Uint8Array;
    /** Where the account marks a vault that pays only runs cleared against its spending policy. */
    policyOnKeyOf?(vault: Uint8Array): Uint8Array;
    /** Present where a spending policy or the approvals a policy change needs are set; asked for only then. */
    setPolicyPayload?(vault: Uint8Array, assetKey: Uint8Array, commitment: Uint8Array): Uint8Array;
    setPolicyBarPayload?(bar: bigint): Uint8Array;
    assetKeyOf?(asset: Uint8Array, blinding: Uint8Array): Uint8Array;
    assetBlindingOf?: (typeof pureCircuits)['assetBlindingOf'];
    policyCommitmentOf?(policy: PolicyOpening): Uint8Array;
    /** Where the chain keeps a vault's policy for one currency, and the approvals a policy change needs. */
    policyKeyOf?(vault: Uint8Array, assetKey: Uint8Array): Uint8Array;
    policyBarKey?(): Uint8Array;
    /** Where the account records the retirement of a seat it removed; asked for only where a directory is believed. */
    retiredSeatKeyOf?(leaf: Uint8Array): Uint8Array;
    /** The approvals a run of a total needs under a policy's bands: the first band its total fits. */
    bandApprovals?(bands: PolicyOpening['terms']['bands'], total: bigint): bigint;
    /** Whether a total fits a band of a policy's bands; one above every band is never charged. */
    fitsABand: (typeof pureCircuits)['fitsABand'];
    noVault(): Uint8Array;
    /** Where the account keeps its record anchor, and the head after one batch; asked for only where records are anchored. */
    anchorKey?(): Uint8Array;
    anchorHeadOf?(previous: Uint8Array, batch: Uint8Array): Uint8Array;
    /** What one anchor call folds into the head: the batch, who held the account as it was judged, and the anchoring seat's tag. */
    anchorHeldOf?(batch: Uint8Array, approvals: bigint, signerRoot: { field: bigint }, tag: Uint8Array): Uint8Array;
    /** What one recovery folds into the head: as `anchorHeldOf`, and the head it resumes from. */
    anchorRecoveredOf?(
      batch: Uint8Array,
      approvals: bigint,
      signerRoot: { field: bigint },
      tag: Uint8Array,
      resumesFrom: Uint8Array
    ): Uint8Array;
    /** The tag a seat anchors under in an account, and the key the account keeps the last one under. */
    anchorTagOf?(account: Uint8Array, pk: Uint8Array, blinding: Uint8Array): Uint8Array;
    anchorSeatKey?(): Uint8Array;
    /**
     * What a quorum approves to recover the record anchor from a head its devices checked to `batch`, before a latest
     * time, while the head the latest recovery carried out wrote is `lastRecovery`.
     */
    recoverAnchorPayload?(
      resumesFrom: Uint8Array,
      latest: bigint,
      lastRecovery: Uint8Array,
      batch: Uint8Array
    ): Uint8Array;
    /** Where the account keeps the head the latest recovery carried out wrote. */
    lastRecoveryKey?(): Uint8Array;
    /** A seat's public key on the account, from its secret, and the leaf its key, blinding and scope make. */
    signerPublicKey?(sk: Uint8Array): Uint8Array;
    signerLeaf?(pk: Uint8Array, blinding: Uint8Array, scope: Uint8Array): Uint8Array;
    /** The leaf a removed signer's slot holds, and the slot a signer's path leads to. */
    vacantSlot?(): Uint8Array;
    slotOf?(path: unknown): bigint;
    /** The entry the account records among its `movements` once the payment of one leaf has landed. */
    paidMovementOf?(leaf: Uint8Array): Uint8Array;
    /** One seat's approval marker for one proposal in one account, as the account writes it into `approvals`. */
    approvalNullifierOf?(sk: Uint8Array, account: Uint8Array, proposal: Uint8Array): Uint8Array;
    /**
     * One seat's withdraw secret for one proposal in one account, and the key made from it that a proposal's hold
     * carries from its raise: the account lets only the seat whose secret makes that key withdraw a change to the company.
     */
    withdrawSecretOf?(sk: Uint8Array, account: Uint8Array, proposal: Uint8Array): Uint8Array;
    withdrawKeyOf?(secret: Uint8Array): Uint8Array;
    /** The approvals a run needs before a vault pays or charges it, by the account's own count; never recomputed here. */
    runApprovalsNeeded?(
      neededWhenRaised: bigint,
      vaultBar: bigint,
      removalsNow: bigint,
      removalsWhenRaised: bigint
    ): bigint;
  };
  /**
   * `@midnight-ntwrk/compact-runtime`'s signer-tree pieces: a blank tree, a leaf's encoding and a root's reading.
   * Asked for only where who held the account is named in, or read off, a batch's header.
   */
  readonly accountTree?: {
    readonly StateBoundedMerkleTree: typeof StateBoundedMerkleTree;
    readonly CompactTypeBytes: typeof CompactTypeBytes;
    readonly CompactTypeMerkleTreeDigest: typeof CompactTypeMerkleTreeDigest;
  };
  /** Reads the account's ledger out of its contract state's data; what an approval is checked against on the chain. */
  readonly accountLedger?: typeof accountLedgerOf;
  /** The vault's two details circuits, which a payee's leaf is made with when a run is rebuilt here. */
  readonly vaultDetails?: DetailsOfKind;
  /** The vault's and the account's pure circuits, which a vault's first secret run is made again with. */
  readonly startPure?: { readonly vault: VaultStartPure; readonly account: AccountStartPure };
  readonly random?: (n: number) => Uint8Array;
  /** This device's clock, in milliseconds; a raise past its `raiseBy` by it is refused before it is built. */
  readonly now?: () => number;
}

/**
 * The record for one call, used once: the signer's three, the account's half this device opened for a raise, the
 * salt a carried-out proposal names; every other account field refuses. No membership path is taken from anything handed in.
 */
export function recordForOneCall(
  order: GovernedCallOrder,
  material: SignerMaterial,
  opened?: OpenedRound,
  newestEpoch?: bigint
): AccountPrivateState {
  refuseAWalletsCoinKey(material, opened);
  const signer = signerHalfOf(material);
  if (order.circuit === 'propose') {
    /* What this device opened, when it did; `buildGovernedCall` never builds without it. */
    const h = opened?.half ?? order.half;
    return withNoInvitation({
      ...signer,
      assetId: bytesOf('asset', h.assetId),
      assetBlinding: bytesOf("account's asset blinding", order.half.assetBlinding),
      proposalSalt: bytesOf("proposal's salt", opened?.salt ?? order.half.proposalSalt),
      changeAmount: digitsOf('change amount', h.changeAmount),
      changeBatchDigest: bytesOf('change digest', h.changeBatchDigest),
      pinnedPath: null
    });
  }
  const salt =
    order.circuit === 'removeSignerAndSetThreshold' ||
    order.circuit === 'setThreshold' ||
    order.circuit === 'adopt' ||
    order.circuit === 'setVaultThreshold' ||
    order.circuit === 'setPolicy' ||
    order.circuit === 'setPolicyBar' ||
    order.circuit === 'rotateCompanyKeys'
      ? bytesOf("proposal's salt", opened?.salt ?? order.proposalSalt)
      : null;
  /* Setting a policy reads the currency, the epoch-0 pay key the currency's key is derived from, and the policy's opening. */
  const policyFields: Partial<Pick<AccountPrivateState, 'assetId' | 'payKeys'>> =
    order.circuit === 'setPolicy'
      ? { assetId: bytesOf('currency', order.asset), payKeys: payKeysAtFounding(bytesOf('pay key', order.payKey)) }
      : order.circuit === 'rotateCompanyKeys'
        ? { payKeys: rotationKeysOf(order, newestEpoch) }
        : {};
  const record = withNoInvitation(
    signersRecord(
      signer,
      { ...policyFields, ...(salt === null ? {} : { proposalSalt: salt }) },
      (field) => new NotReadByAnApproval(field)
    )
  );
  if (order.circuit === 'setPolicy') {
    Object.defineProperty(record, 'policy', { enumerable: true, value: policyOpeningFromWire(order.policy) });
  }
  return record;
}

/**
 * The two keys a change of the pay key reads: the chain's newest epoch's, which it masks, and the next epoch's new one.
 * @throws when the chain's newest epoch was not read
 */
function rotationKeysOf(
  order: Extract<GovernedCallOrder, { readonly circuit: 'rotateCompanyKeys' }>,
  newestEpoch: bigint | undefined
): NonNullable<AccountPrivateState['payKeys']> {
  if (newestEpoch === undefined)
    throw new Error("the account's newest pay key was not read, so the pay key was not changed. Nothing was built.");
  return {
    [String(newestEpoch)]: bytesOf('pay key in force', order.previousPayKey),
    [String(newestEpoch + 1n)]: bytesOf('new pay key', order.payKey)
  };
}

/** Overwrites the signer's three in a record that is finished with. */
export const wipe = (record: Readonly<Pick<AccountPrivateState, 'secretKey' | 'blinding' | 'scope'>>): void => {
  for (const field of ['secretKey', 'blinding', 'scope'] as const) record[field].fill(0);
};

/** One governed call, built and proved here; a circuit a device does not govern, or one that reads no witness, is refused first. */
export async function buildGovernedCall(
  deps: GovernedCallDeps,
  input: {
    readonly account: string;
    readonly order: GovernedCallOrder;
    readonly material: SignerMaterial;
    readonly chain: AccountCallChain;
    /** What this device opened from the company's sealed records; see `refuseWhatThisDeviceDidNotOpen`. */
    readonly opened: OpenedRound;
  }
): Promise<{ proven: Uint8Array }> {
  const account = canonicalContractAddress(input.account);
  const circuit = input.order.circuit;
  if (!ACCOUNT_CIRCUITS_A_DEVICE_GOVERNS.includes(circuit) || CIRCUITS_THAT_READ_NO_WITNESS.has(circuit)) {
    throw new Error(
      `a device here raises, approves and withdraws proposals, seats signers, changes the company's or a vault's threshold, adopts a vault, seals and changes the pay-record key and sets a vault's spending policy and the approvals a policy change needs, and "${String(circuit)}" is none of those. Nothing was built.`
    );
  }
  if (input.order.circuit === 'setPolicy') {
    refuseAnAssetBlindingNotOfThePayKey(deps, input.order.payKey, input.order.assetBlinding);
  }
  const parts = argumentsBuilt(deps, input.order);
  if (raisesARun(input.order)) refuseARunWindowPastTheCap(deps, input.order.run.closesAt);
  /* What this device opened first, so a value the service handed over that is not in the company's records is named. */
  refuseWhatThisDeviceDidNotOpen(deps, input.order, input.opened);
  /* An approval of a run or a vault's first secret is proved only for what this device made again itself. */
  /* A run is raised only as this device built it again against the chain now; a vault's first secret run is checked
   * where its approval is built. */
  const raisingARun = circuit === 'propose' && raisesARun(input.order) && input.opened.made?.kind !== 'vault-secret';
  if ((circuit === 'approve' && input.opened.governance === undefined) || raisingARun) {
    const view =
      deps.accountLedger === undefined
        ? null
        : deps.accountLedger(deps.runtimeState.deserialize(input.chain.accountState).data);
    refuseWhatThisDeviceDidNotMake(
      {
        runPayload: deps.accountPure.runPayload,
        vaultDetails: deps.vaultDetails,
        payKeyCommitmentOf: deps.accountPure.payKeyCommitmentOf,
        ...(deps.accountPure.retrySaltOf === undefined ? {} : { retrySaltOf: deps.accountPure.retrySaltOf }),
        ...(deps.startPure === undefined ? {} : { secretRun: deps.startPure })
      },
      input.opened,
      view,
      raisingARun ? 'raise' : 'approve'
    );
  }
  refuseARaiseThatIsNotTheRecordedOne(deps, input.order);
  /* A raise's deadline is the one read from its record; past it by this device's clock, nothing is built. It passes
   * the record anchor's head it read the chain at. */
  const head = anchorHeadIn(deps, input.chain.accountState);
  const args = circuit === 'propose' ? [...parts, ...raiseTailOf(input.opened.raiseBy, bytesOf('head', head))] : parts;
  if (circuit === 'propose') refuseARaisePastItsTime(deps, input.opened.raiseBy!);
  /*
   * Frozen, so a circuit that tried to write into the record it was handed
   * fails there rather than changing what the next check compares.
   */
  const newest = circuit === 'rotateCompanyKeys' ? newestEpochIn(deps, input.chain) : undefined;
  const record = Object.freeze(recordForOneCall(input.order, input.material, input.opened, newest));
  try {
    return await accountCallProved(deps, { circuitId: circuit, account, args, record, chain: input.chain });
  } finally {
    wipe(record);
  }
}

/** What an invitee's wallet takes an invited seat with: its seat, the address's coin key and salt, and the proposal's salt. */
export interface InvitedSeatInput {
  readonly account: string;
  /** The invitation's proposal, by its identity on chain. */
  readonly proposal: string;
  readonly material: SignerMaterial & { readonly scope: Hex };
  /** The coin secret key of the address invited, and the salt its commitment was made under. Only a wallet holds these. */
  readonly invite: { readonly coinSecretKey: Hex; readonly addressSalt: Hex };
  readonly proposalSalt: Hex;
  /** Whether the seat goes into a slot a removal left vacant. */
  readonly intoVacatedSlot: boolean;
  /** The threshold the invitation sets once the seat is taken, as digits; "0" keeps the one in force. */
  readonly newThreshold: string;
  /** The new seat's sealing key, as hex: published by the call that seats it. */
  readonly sealingKey: string;
  readonly chain: AccountCallChain;
}

type AccountArgumentsOf<K extends CompiledCircuits.ProvableCircuitId<AccountContract>> =
  CompiledCircuits.CircuitParameters<AccountContract, K>;

/** A seat's own call with the arguments the compiled account types for it, or a governed call with its order's. */
type ArgumentsHanded =
  | { readonly circuitId: 'seatInvited'; readonly args: AccountArgumentsOf<'seatInvited'> }
  | { readonly circuitId: 'sealToSeat'; readonly args: AccountArgumentsOf<'sealToSeat'> }
  | { readonly circuitId: GovernedCallOrder['circuit']; readonly args: readonly unknown[] };

/** Builds and proves one call on the account with `record` as its private state, refused when the call changed it. */
async function accountCallProved(
  deps: GovernedCallDeps,
  call: ArgumentsHanded & { readonly account: string; readonly record: object; readonly chain: AccountCallChain }
): Promise<{ proven: Uint8Array }> {
  const { circuitId, chain, record } = call;
  /* The throwaway keys are cleared as they are made, and hold nothing of the wallet's. */
  const keys = throwawayKeys(deps);
  const built = await deps.contracts
    .buildCall(
      deps.accountZkConfig,
      {
        compiledContract: deps.accountCompiled,
        circuitId,
        contractAddress: call.account,
        coinPublicKey: keys.coinPublicKey,
        /* These calls move no coin, so the builder is given no commitment tree to read. */
        network: deps.network,
        read: { contract: chain.accountState, zswap: SPENDS_NO_COIN, parameters: chain.parameters },
        initialPrivateState: record,
        args: call.args
      },
      keys.encryptionPublicKey
    )
    .catch((e: unknown) => {
      throw theWitnessSaid(circuitId, e);
    });
  if (built.private.nextPrivateState !== record) throw new RecordChangedByTheCall(circuitId);
  const proven = await deps.prove(built.private.unprovenTx, circuitId);
  return { proven: proven.serialize() };
}

/**
 * The invitee's own call taking the seat an invitation by address offered, built only in the invitee's wallet: the coin
 * secret key it proves the address with is a witness, in nothing returned.
 */
export async function buildSeatInvitedCall(
  deps: GovernedCallDeps,
  input: InvitedSeatInput
): Promise<{ proven: Uint8Array }> {
  const account = canonicalContractAddress(input.account);
  const args: AccountArgumentsOf<'seatInvited'> = [
    bytesOf('proposal', String(input.proposal).toLowerCase()),
    input.intoVacatedSlot,
    invitationThresholdOf(input.newThreshold),
    cellsOf(sealingKeyFrom(input.sealingKey), SEALING_KEY_BYTES)
  ];
  const record = signersRecord(
    signerHalfOf(input.material),
    { proposalSalt: bytesOf("proposal's salt", input.proposalSalt) },
    (field) =>
      new Error(
        `taking a seat read "${field}" from this wallet, and taking a seat has never needed it. Nothing was built or sent.`
      )
  );
  const invite = {
    coinSecretKey: bytesOf("address's coin key", input.invite.coinSecretKey),
    addressSalt: bytesOf("address's salt", input.invite.addressSalt)
  };
  record.invite = invite;
  try {
    return await accountCallProved(deps, { circuitId: 'seatInvited', account, args, record, chain: input.chain });
  } finally {
    wipe(record);
    invite.coinSecretKey.fill(0);
  }
}

/** What `sealToSeat` publishes or seals: the seat's own sealing key, a pay key sealed to a seat, or both. */
export interface SealToSeatInput {
  readonly account: string;
  readonly material: SignerMaterial;
  /** The calling seat's own sealing key, as hex, published once. */
  readonly sealingKey?: string;
  /** The account's newest pay key sealed to `recipient`, with that key, which the caller proves it holds. */
  readonly wrap?: {
    readonly recipient: string;
    readonly sealed: string;
    readonly payKey: string;
  };
  readonly chain: AccountCallChain;
}

/** The newest pay-key epoch of the account state handed in, the one `sealToSeat` seals. @throws when it holds none */
function newestEpochIn(deps: GovernedCallDeps, chain: AccountCallChain): bigint {
  if (deps.accountLedger === undefined)
    throw new Error("this device was not given the account's reader, so no pay key was sealed. Nothing was built.");
  const epoch = newestPayKeyEpochIn(deps.accountLedger(deps.runtimeState.deserialize(chain.accountState).data));
  if (epoch === null) throw new Error('the account holds no pay key yet, so there is none to seal. Nothing was built.');
  return epoch;
}

/** Builds and proves one `sealToSeat` call; the seat's secrets stay in the record it is built with, wiped after. */
export async function buildSealToSeatCall(
  deps: GovernedCallDeps,
  input: SealToSeatInput
): Promise<{ proven: Uint8Array }> {
  const { sealingKey, wrap } = input;
  if (sealingKey === undefined && wrap === undefined)
    throw new Error(
      'a seal to a seat publishes a sealing key or seals a pay key, and this does neither. Nothing was built.'
    );
  const account = canonicalContractAddress(input.account);
  const args: AccountArgumentsOf<'sealToSeat'> = [
    maybeCellsOf(sealingKey === undefined ? null : sealingKeyFrom(sealingKey), SEALING_KEY_BYTES),
    wrap === undefined ? ZERO_32 : bytesOf('seat', wrap.recipient),
    maybeCellsOf(wrap === undefined ? null : sealedPayKeyFrom(wrap.sealed), SEALED_KEY_BYTES)
  ];
  const payKeys =
    wrap === undefined
      ? {}
      : { payKeys: { [String(newestEpochIn(deps, input.chain))]: bytesOf('pay key', wrap.payKey) } };
  const record = withNoInvitation(
    recordAnswering(
      { ...signerHalfOf(input.material), pinnedPath: null, ...payKeys },
      (field) =>
        new Error(`sealing to a seat read "${field}" from this wallet, and it never needs it. Nothing was built.`),
      ABSENT_FROM_A_SIGNERS_CALL
    )
  );
  try {
    return await accountCallProved(deps, { circuitId: 'sealToSeat', account, args, record, chain: input.chain });
  } finally {
    wipe(record);
  }
}

/** What each seat's opening opens, and the tag it anchors under in `account`, by the account's own functions; with
 * `own`, this device's own opening too. Reads no chain. */
export function seatOpeningsIn(
  deps: Pick<GovernedCallDeps, 'accountPure'>,
  input: {
    readonly account: string;
    readonly openings: readonly { readonly publicKey: string; readonly scope: string; readonly blinding: string }[];
    readonly own?: Pick<SignerMaterial, 'signingSecret' | 'blinding' | 'scope'>;
  }
): { openings: { leaf: string | null; tag: string | null }[]; own?: { publicKey: string; leaf: string; tag: string } } {
  const P = anchorPure(deps);
  if (typeof deps.accountPure.signerLeaf !== 'function') {
    throw new AnchorNotBuilt(
      "this device was not given the account's functions for its seats. Reload the page to use the current build"
    );
  }
  const leafOf = deps.accountPure.signerLeaf.bind(deps.accountPure);
  const a = encodeContractAddress(canonicalContractAddress(input.account));
  const openings = input.openings.map((o) => {
    try {
      const pk = bytesOf('public key', String(o.publicKey).toLowerCase());
      const blinding = bytesOf('blinding', String(o.blinding).toLowerCase());
      return {
        leaf: hexOf(leafOf(pk, blinding, bytesOf('scope', String(o.scope).toLowerCase()))),
        tag: hexOf(P.anchorTagOf(a, pk, blinding))
      };
    } catch {
      return { leaf: null, tag: null };
    }
  });
  if (input.own === undefined) return { openings };
  if (input.own.scope === undefined)
    throw new AnchorNotBuilt("this seat's material names no scope, so its leaf cannot be opened");
  const pk = P.signerPublicKey(bytesOf('signing secret', String(input.own.signingSecret).toLowerCase()));
  const blinding = bytesOf('blinding', String(input.own.blinding).toLowerCase());
  return {
    openings,
    own: {
      publicKey: hexOf(pk),
      leaf: hexOf(leafOf(pk, blinding, bytesOf('scope', String(input.own.scope).toLowerCase()))),
      tag: hexOf(P.anchorTagOf(a, pk, blinding))
    }
  };
}

/** The tag this device's seat anchors under in `account`, made with the account's own `anchorTagOf`. */
export function anchorTagIn(
  deps: Pick<GovernedCallDeps, 'accountPure'>,
  account: string,
  material: Pick<SignerMaterial, 'signingSecret' | 'blinding'>
): string {
  const P = anchorPure(deps);
  return hexOf(
    P.anchorTagOf(
      encodeContractAddress(canonicalContractAddress(account)),
      P.signerPublicKey(bytesOf('signing secret', String(material.signingSecret).toLowerCase())),
      bytesOf('blinding', String(material.blinding).toLowerCase())
    )
  );
}
