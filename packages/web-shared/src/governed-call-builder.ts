/** A proposal raised or approved, built and proved on the signer's own device in the proving worker: each call is
 * handed a record composed for it alone, checked unchanged after it, and wiped. */
import type {
  CompactTypeBytes,
  CompactTypeMerkleTreeDigest,
  ContractState,
  StateBoundedMerkleTree
} from '@midnight-ntwrk/compact-runtime';
import type * as Ledger from '@midnightntwrk/ledger-v9';

import type { ledger as accountLedgerOf } from '../../../contracts/managed/contract/index.js';
import type { AccountPrivateState, PolicyOpening } from '../../../contracts/src/witnesses.js';
import type { Hex } from '../../../src/core/crypto.js';
import { HEX64 } from '../../../src/midnight/directory-change-shape.js';
import { CIRCUITS_THAT_READ_NO_WITNESS } from '../../../src/midnight/governed-call.js';
import type { DetailsOfKind } from '../../../src/midnight/payout-tree.js';
import { policyOpeningFromWire } from '../../../src/midnight/spending-policy-record.js';
import { ACCOUNT_CIRCUITS_A_DEVICE_GOVERNS } from '../../../src/midnight/vault-contract.js';
import type { AccountStartPure, VaultStartPure } from '../../../src/midnight/vault-start.js';
import { SIGNER_ONLY_FIELDS } from '../../../src/midnight/what-a-device-may-persist.js';
import { AnchorNotBuilt, anchorPure } from './account-anchors-read.js';
import { type ContractCalls, SPENDS_NO_COIN } from './contract-call-built.js';
import { bytesOf, digitsOf, governancePayloadOf, hexOf, invitationThresholdOf } from './governance-payload.js';
import { argumentsBuilt, deadlineOf } from './governed-call-arguments.js';
import {
  type ACCOUNT_FIELDS,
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
  OPEN_PROPOSALS_FIELD,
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
    removeAndSetThresholdPayload?(leaf: Uint8Array, threshold: bigint): Uint8Array;
    setThresholdPayload(threshold: bigint): Uint8Array;
    /** Present where a vault's own approvals needed are changed; asked for only then. */
    setVaultThresholdPayload?(vault: Uint8Array, threshold: bigint): Uint8Array;
    /** Present where a vault's adoption is built; asked for only then. */
    adoptVaultPayload?(vault: Uint8Array): Uint8Array;
    /** Present where a vault's retire is built; asked for only then. */
    retireVaultPayload?(vault: Uint8Array): Uint8Array;
    /** Present where the pay-record key's round is built; asked for only then. */
    payKeyPayload?(commitment: Uint8Array): Uint8Array;
    /** The commitment to a pay-record key, and where the account keeps it; asked for only when a payroll run is approved. */
    payKeyCommitmentOf?(key: Uint8Array): Uint8Array;
    payKeyCommitmentKey?(): Uint8Array;
    /** Where the account marks a vault that pays only runs cleared against its spending policy. */
    policyOnKeyOf?(vault: Uint8Array): Uint8Array;
    /** Present where a spending policy or the approvals a policy change needs are set; asked for only then. */
    setPolicyPayload?(vault: Uint8Array, assetKey: Uint8Array, commitment: Uint8Array): Uint8Array;
    setPolicyBarPayload?(bar: bigint): Uint8Array;
    assetKeyOf?(asset: Uint8Array, blinding: Uint8Array): Uint8Array;
    policyCommitmentOf?(policy: PolicyOpening): Uint8Array;
    /** Where the chain keeps a vault's policy for one currency, and the approvals a policy change needs. */
    policyKeyOf?(vault: Uint8Array, assetKey: Uint8Array): Uint8Array;
    policyBarKey?(): Uint8Array;
    /** The approvals a run of a total needs under a policy's bands: the first band its total fits. */
    bandApprovals?(bands: PolicyOpening['terms']['bands'], total: bigint): bigint;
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
     * What a quorum approves to recover the record anchor from a head its devices checked, before a latest time,
     * while the head the latest recovery carried out wrote is `lastRecovery`.
     */
    recoverAnchorPayload?(resumesFrom: Uint8Array, latest: bigint, lastRecovery: Uint8Array): Uint8Array;
    /** Where the account keeps the head the latest recovery carried out wrote. */
    lastRecoveryKey?(): Uint8Array;
    /** A seat's public key on the account, from its secret, and the leaf its key, blinding and scope make. */
    signerPublicKey?(sk: Uint8Array): Uint8Array;
    signerLeaf?(pk: Uint8Array, blinding: Uint8Array, scope: Uint8Array): Uint8Array;
    /** The leaf a removed signer's slot holds, and the slot a signer's path leads to. */
    vacantSlot?(): Uint8Array;
    slotOf?(path: unknown): bigint;
    /** What a run's entry among the open proposals is overwritten with once it is charged to its period. */
    clearedMark?(): Uint8Array;
    /** The mark a run's hold carries once a payment or a change from it has landed (`markPaidFrom`). */
    paidFromMark?(): Uint8Array;
    /** The entry the account records among its `movements` once the payment of one leaf has landed. */
    paidMovementOf?(leaf: Uint8Array): Uint8Array;
    /** The key the account's count of signers removed is held under, among its proposals' holds. */
    removalCountKey?(): Uint8Array;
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

/** A field of the account's record that one call is either handed or refuses. */
type AccountField = (typeof ACCOUNT_FIELDS)[number];

/** Every field of the account's record, keyed by the type's own, so one the type gains and this lacks fails the typecheck. */
const EVERY_ACCOUNT_FIELD = {
  ...SIGNER_ONLY_FIELDS,
  invite: true,
  runOpenings: true,
  assetBlinding: true,
  assetId: true,
  proposalSalt: true,
  changeAmount: true,
  changeBatchDigest: true,
  pinnedPath: true,
  pinAnyLeaf: true,
  policy: true,
  periodSpent: true,
  legTaken: true
} as const satisfies { readonly [F in keyof AccountPrivateState]-?: true };

/** A field of the account's record that a record may leave absent. */
type OptionalAccountField = {
  [F in keyof AccountPrivateState]-?: undefined extends AccountPrivateState[F] ? F : never;
}[keyof AccountPrivateState];

/** The optional fields a signer's call reads as absent when it is not handed them. */
const ABSENT_FROM_A_SIGNERS_CALL = [
  'rights',
  'invite',
  'runOpenings',
  'pinAnyLeaf',
  'policy',
  'periodSpent',
  'legTaken'
] as const satisfies readonly OptionalAccountField[];

const isAccountField = (k: string): k is keyof AccountPrivateState => Object.hasOwn(EVERY_ACCOUNT_FIELD, k);

/** Makes each field of the account's record that `record` does not answer, but those in `absent`, throw what `refusal`
 * makes when read; such a field is left out of every copy. */
function refuseWhatIsNotAnswered(
  record: Partial<AccountPrivateState>,
  absent: readonly OptionalAccountField[],
  refusal: (field: keyof AccountPrivateState) => Error
): asserts record is AccountPrivateState {
  const answered = new Set(
    Object.entries(record)
      .filter(([, value]) => value !== undefined)
      .map(([field]) => field)
  );
  for (const field of Object.keys(EVERY_ACCOUNT_FIELD).filter(isAccountField)) {
    if (answered.has(field) || absent.some((f) => f === field)) continue;
    Object.defineProperty(record, field, {
      enumerable: false,
      get: () => {
        throw refusal(field);
      }
    });
  }
}

/**
 * A record of the account holding `answers`; every other field throws what `refusal` makes for it when read, and is left
 * out of every copy, but those in `absent`, which read as absent.
 */
export const recordAnswering = (
  answers: Partial<AccountPrivateState>,
  refusal: (field: keyof AccountPrivateState) => Error,
  absent: readonly OptionalAccountField[] = []
): AccountPrivateState => {
  const record = { ...answers };
  refuseWhatIsNotAnswered(record, absent, refusal);
  return record;
};

/**
 * The record one call is handed: the signer's three, no pinned path, and each field `answers` holds; reading any other
 * field of the account's own throws what `refusal` makes for it, and a copy never reads it.
 */
export const signersRecord = (
  signer: Pick<AccountPrivateState, 'secretKey' | 'blinding' | 'scope'>,
  answers: Partial<Pick<AccountPrivateState, AccountField>>,
  refusal: (field: keyof AccountPrivateState) => Error
): AccountPrivateState =>
  recordAnswering({ ...signer, pinnedPath: null, ...answers }, refusal, ABSENT_FROM_A_SIGNERS_CALL);

/**
 * The record for one call, used once: the signer's three, the account's half this device opened for a raise, the
 * salt a carried-out proposal names; every other account field refuses. No membership path is taken from anything handed in.
 */
export function recordForOneCall(
  order: GovernedCallOrder,
  material: SignerMaterial,
  opened?: OpenedRound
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
    order.circuit === 'sealPayKey' ||
    order.circuit === 'setVaultThreshold' ||
    order.circuit === 'setPolicy' ||
    order.circuit === 'setPolicyBar'
      ? bytesOf("proposal's salt", opened?.salt ?? order.proposalSalt)
      : null;
  /* Setting a policy reads the currency and the account's blinding its key is made with, and the policy's opening. */
  const policyFields: Partial<Pick<AccountPrivateState, 'assetId' | 'assetBlinding'>> =
    order.circuit === 'setPolicy'
      ? {
          assetId: bytesOf('currency', order.asset),
          assetBlinding: bytesOf("account's asset blinding", order.assetBlinding)
        }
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
  const account = String(input.account).toLowerCase();
  if (!HEX64.test(account)) {
    throw new Error('this call is not for a company account this device can name, so nothing was built.');
  }
  const circuit = input.order.circuit;
  if (!ACCOUNT_CIRCUITS_A_DEVICE_GOVERNS.includes(circuit) || CIRCUITS_THAT_READ_NO_WITNESS.has(circuit)) {
    throw new Error(
      `a device here raises, approves and withdraws proposals, seats signers, changes the company's or a vault's threshold, adopts a vault, seals the pay-record key and sets a vault's spending policy and the approvals a policy change needs, and "${String(circuit)}" is none of those. Nothing was built.`
    );
  }
  const parts = argumentsBuilt(deps, input.order);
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
  /* A raise's deadline is the one read from its record; past it by this device's clock, nothing is built. */
  const args = circuit === 'propose' ? [...parts, deadlineOf(input.opened.raiseBy)] : parts;
  if (circuit === 'propose') refuseARaisePastItsTime(deps, input.opened.raiseBy!);
  /*
   * Frozen, so a circuit that tried to write into the record it was handed
   * fails there rather than changing what the next check compares.
   */
  const record = Object.freeze(recordForOneCall(input.order, input.material, input.opened));
  try {
    const { coinPublicKey, encryptionPublicKey } = throwawayKeys(deps);
    const built = await deps.contracts
      .buildCall(
        deps.accountZkConfig,
        {
          compiledContract: deps.accountCompiled,
          circuitId: circuit,
          contractAddress: account,
          coinPublicKey,
          /* A raise and an approval move no coin, so the builder is given no commitment tree to read. */
          network: deps.network,
          read: { contract: input.chain.accountState, zswap: SPENDS_NO_COIN, parameters: input.chain.parameters },
          initialPrivateState: record,
          args
        },
        encryptionPublicKey
      )
      .catch((e: unknown) => {
        throw theWitnessSaid(circuit, e);
      });
    if (built.private.nextPrivateState !== record) throw new RecordChangedByTheCall(circuit);
    const proven = await deps.prove(built.private.unprovenTx, circuit);
    return { proven: proven.serialize() };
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
  readonly chain: AccountCallChain;
}

/**
 * The invitee's own call taking the seat an invitation by address offered, built only in the invitee's wallet: the coin
 * secret key it proves the address with is a witness, in nothing returned.
 */
export async function buildSeatInvitedCall(
  deps: GovernedCallDeps,
  input: InvitedSeatInput
): Promise<{ proven: Uint8Array }> {
  const account = String(input.account).toLowerCase();
  if (!HEX64.test(account))
    throw new Error('this seat is not taken on a company account this wallet can name, so nothing was built.');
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
    /* The throwaway keys are cleared as they are made, and hold nothing of the wallet's. */
    const keys = throwawayKeys(deps);
    const built = await deps.contracts
      .buildCall(
        deps.accountZkConfig,
        {
          compiledContract: deps.accountCompiled,
          circuitId: 'seatInvited',
          contractAddress: account,
          coinPublicKey: keys.coinPublicKey,
          network: deps.network,
          read: { contract: input.chain.accountState, zswap: SPENDS_NO_COIN, parameters: input.chain.parameters },
          initialPrivateState: record,
          args: [
            bytesOf('proposal', String(input.proposal).toLowerCase()),
            input.intoVacatedSlot,
            invitationThresholdOf(input.newThreshold)
          ]
        },
        keys.encryptionPublicKey
      )
      .catch((e: unknown) => {
        throw theWitnessSaid('seatInvited', e);
      });
    const proven = await deps.prove(built.private.unprovenTx, 'seatInvited');
    return { proven: proven.serialize() };
  } finally {
    wipe(record);
    invite.coinSecretKey.fill(0);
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
  const account = String(input.account).toLowerCase();
  if (!HEX64.test(account)) throw new AnchorNotBuilt('this call is not for a company account this device can name');
  const a = bytesOf('account', account);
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
  const a = String(account).toLowerCase();
  if (!HEX64.test(a)) throw new AnchorNotBuilt('this call is not for a company account this device can name');
  return hexOf(
    P.anchorTagOf(
      bytesOf('account', a),
      P.signerPublicKey(bytesOf('signing secret', String(material.signingSecret).toLowerCase())),
      bytesOf('blinding', String(material.blinding).toLowerCase())
    )
  );
}
