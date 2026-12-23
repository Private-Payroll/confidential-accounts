/** The witnesses: what each signer's device hands its own proofs from its own private state, never reaching the chain. */
import { encodeContractAddress, type MerkleTreePath, type WitnessContext } from '@midnight-ntwrk/compact-runtime';

import { type Ledger, pureCircuits } from '../managed/contract/index.js';

/** What an invitee's device proves it holds when it takes its seat. */
export interface InvitedAddress {
  /** The 32-byte coin secret key of the address the signer was invited at. */
  coinSecretKey: Uint8Array;
  /** The salt the seating proposal's commitment to that address was made with. */
  addressSalt: Uint8Array;
}

/** A path to a leaf in the signer tree, as the generated contract reads it. */
export type SignerPath = MerkleTreePath<Uint8Array>;

export interface AccountPrivateState {
  secretKey: Uint8Array;
  /** Hides this signer's identity in the tree; made on the device and sent to nobody, and without it the signer cannot act. */
  blinding: Uint8Array;
  /**
   * What this signer may do, as their leaf commits to it: `ALL_VAULTS`, or the hash of `rights`. Part of the leaf, so
   * changing it is a re-seat, which the chain counts as a removal.
   */
  scope: Uint8Array;
  /** The rights record `scope` is the hash of; absent or null for a seat with `ALL_VAULTS`. Held on this device only. */
  rights?: SignerRights | null;
  /** The wallet address this device was invited at, read only when the invitee takes their seat; absent on every other call. */
  invite?: InvitedAddress | null;
  /** What the runs this device acts on open to, keyed by run id in hex; a seat with rights proves its run's vault with it. */
  runOpenings?: Record<string, RunOpening>;
  /**
   * Hides which assets this account holds. Shared by every signer, unlike `blinding`: two signers must derive one asset
   * key for one asset, or their change commitments differ. Carried through a rotation unchanged.
   */
  assetBlinding: Uint8Array;
  /** Which asset this call concerns: its code padded to 32 bytes, as `packages/core/src/core/assets.ts` encodes it. */
  assetId: Uint8Array;
  proposalSalt: Uint8Array;
  /**
   * The change a proposal makes: how much of `assetId` leaves, as an integer in the asset's smallest unit, and a
   * digest of the entries it appends. Read by `propose` only.
   */
  changeAmount: bigint;
  changeBatchDigest: Uint8Array;
  /** A membership path captured earlier, answered for the leaf it holds; normally null, and the path is read from the tree. */
  pinnedPath: SignerPath | null;
  /** Answer `pinnedPath` for any leaf asked about; the only way a test can make the contract's path-binding checks fire. */
  pinAnyLeaf?: boolean;
  /** The opening of the spending policy being set or charged against; only a device that sets a policy or clears a run needs it. */
  policy?: PolicyOpening | null;
  /** What the vault has already been charged in the run's period; zero when nothing has been. */
  periodSpent?: bigint;
  /** What earlier retries of a leg have taken without a charge; zero before the leg's first retry. */
  legTaken?: bigint;
  /** The company's pay key of each epoch this device holds, keyed by the epoch in decimal. */
  payKeys?: Record<string, Uint8Array>;
  /** The blinding the stored total being charged was written under; the contract reads it only when a total is stored. */
  totalBlinding?: Uint8Array;
}

/** What a signer seated with rights may do: raise, approve and hold runs, on every vault or on up to four named ones. */
export interface SignerRights {
  mayRaise: boolean;
  mayApprove: boolean;
  mayHold: boolean;
  everyVault: boolean;
  /** Up to four vault addresses. Fewer are padded with 32 zero bytes, which name no vault. */
  vaults: Uint8Array[];
}

/** What a run's id opens to: the payload its signers approved, the vault it names and its salt. */
export interface RunOpening {
  payload: Uint8Array;
  vault: Uint8Array;
  salt: Uint8Array;
}

/** How many vaults a rights record can name. */
export const RIGHTS_VAULT_PLACES = 4;

/** What a company-wide run names in place of a vault. */
const COMPANY_WIDE: Uint8Array = pureCircuits.companyWide();

/**
 * Refuses a rights record the contract could not hold, or one naming company-wide runs as a
 * vault; returns it with its vaults padded to four.
 */
export const rightsRecordOf = (rights: SignerRights): SignerRights => {
  if (rights.vaults.length > RIGHTS_VAULT_PLACES) {
    throw new Error(
      `a signer's rights can name at most ${RIGHTS_VAULT_PLACES} vaults; give this signer every vault, ` +
        'or name fewer'
    );
  }
  for (const v of rights.vaults) {
    if (v.length !== 32) throw new Error("a vault in a signer's rights must be a 32-byte address");
    // A company-wide run may be paid by nearly every vault, so naming it would read as one place
    // and act as almost all of them; the contract treats such a place as naming nothing.
    if (v.every((byte, i) => byte === COMPANY_WIDE[i])) {
      throw new Error(
        "a signer's rights cannot name company-wide runs as if they were one vault, because nearly " +
          'every vault may pay them; give this signer every vault, or name the vaults themselves'
      );
    }
  }
  const vaults = [...rights.vaults];
  while (vaults.length < RIGHTS_VAULT_PLACES) vaults.push(new Uint8Array(32));
  return { ...rights, vaults };
};

/** The scope a leaf commits to for this rights record, from the contract's own definition. */
export const scopeOfRights = (rights: SignerRights): Uint8Array => pureCircuits.rightsScopeOf(rightsRecordOf(rights));

/** What a seat with `ALL_VAULTS` answers when the contract asks for a rights record: nothing granted. */
const NO_RIGHTS: SignerRights = rightsRecordOf({
  mayRaise: false,
  mayApprove: false,
  mayHold: false,
  everyVault: false,
  vaults: []
});

const NO_OPENING: RunOpening = {
  payload: new Uint8Array(32),
  vault: new Uint8Array(32),
  salt: new Uint8Array(32)
};

const hexOf = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** One band of a spending policy: a run whose total is at most `ceiling` needs `approvals`. */
export interface PolicyBand {
  ceiling: bigint;
  approvals: bigint;
}

/** A vault's spending policy for one token as the contract opens it: four bands, a limit per period, and the periods. */
export interface PolicyOpening {
  terms: {
    bands: PolicyBand[];
    periodLimit: bigint;
    periodStart: bigint;
    periodLength: bigint;
  };
  blinding: Uint8Array;
}

/** What a vacated slot holds, from the contract's own definition, so a removal writes exactly what an addition looks for. */
export const VACANT_SLOT: Uint8Array = pureCircuits.vacantSlot();

/** The scope of a seat on every vault, from the contract's own definition, so both sides spell it the same way. */
export const ALL_VAULTS: Uint8Array = pureCircuits.allVaults();

/** What a governance proposal names in place of a vault. */
export const NO_VAULT: Uint8Array = pureCircuits.noVault();

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

const same = <PS>(ps: PS) => ps;

/** A signer's withdraw secret for one proposal on this account, from the contract's own definition. */
const withdrawSecretFor = (
  { privateState, contractAddress }: WitnessContext<Ledger, AccountPrivateState>,
  proposal: Uint8Array
): Uint8Array =>
  pureCircuits.withdrawSecretOf(privateState.secretKey, encodeContractAddress(contractAddress), proposal);

const invitedAddressOf = (state: AccountPrivateState): InvitedAddress => {
  if (!state.invite) {
    throw new Error(
      'this device holds no invitation to take a seat, so it cannot be seated. Open the invitation on the ' +
        'wallet it was sent to.'
    );
  }
  return state.invite;
};

export const witnesses = {
  localSecretKey: ({
    privateState
  }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, Uint8Array] => [
    same(privateState),
    privateState.secretKey
  ],

  signerBlinding: ({
    privateState
  }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, Uint8Array] => [
    same(privateState),
    privateState.blinding
  ],

  signerScope: ({ privateState }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, Uint8Array] => [
    same(privateState),
    privateState.scope
  ],

  /** Refused on a device that was not invited, before anything is proved. */
  inviteeCoinSecretKey: ({
    privateState
  }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, Uint8Array] => [
    same(privateState),
    invitedAddressOf(privateState).coinSecretKey
  ],

  inviteAddressSalt: ({
    privateState
  }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, Uint8Array] => [
    same(privateState),
    invitedAddressOf(privateState).addressSalt
  ],

  /**
   * This signer's rights record; a seat with `ALL_VAULTS` answers with nothing granted, which the contract never reads.
   * @throws Error when the seat was given rights and this device holds no record of them.
   */
  signerRights: ({
    privateState
  }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, SignerRights] => {
    if (privateState.rights) return [same(privateState), rightsRecordOf(privateState.rights)];
    if (!sameBytes(privateState.scope, ALL_VAULTS)) {
      throw new Error(
        'this device does not hold the rights your seat was given, so it cannot raise, approve or hold a run. ' +
          'Restore your seat on this device from your backup, or use the device you were seated from.'
      );
    }
    return [same(privateState), NO_RIGHTS];
  },

  /** What one run's id opens to; a seat with no opening for the run answers one the contract refuses. */
  runOpening: (
    { privateState }: WitnessContext<Ledger, AccountPrivateState>,
    proposal: Uint8Array
  ): [AccountPrivateState, RunOpening] => [
    same(privateState),
    privateState.runOpenings?.[hexOf(proposal)] ?? NO_OPENING
  ],

  /**
   * A path to `leaf` in the signer tree: the caller's own, a departing signer's, or a vacated slot's marker.
   * @throws Error when the tree holds no such leaf, so a non-member fails here rather than inside the proof.
   */
  signerPath: (
    { ledger, privateState }: WitnessContext<Ledger, AccountPrivateState>,
    leaf: Uint8Array
  ): [AccountPrivateState, SignerPath] => {
    const pinned = privateState.pinnedPath;
    if (pinned && (privateState.pinAnyLeaf || sameBytes(pinned.leaf, leaf))) {
      return [same(privateState), pinned];
    }

    const found = ledger.signers.findPathForLeaf(leaf);
    if (found) return [same(privateState), found];

    if (!sameBytes(leaf, VACANT_SLOT)) {
      throw new Error('you are not a signer on this account');
    }
    throw new Error(
      'no slot on this account has been vacated, so there is none to reuse. Add the signer ' +
        'into a fresh slot instead — the tree only has a path to a slot something has been ' +
        'written to.'
    );
  },

  /* ---------------- which asset ---------------- */

  assetId: ({ privateState }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, Uint8Array] => [
    same(privateState),
    privateState.assetId
  ],

  assetBlinding: ({ privateState }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, Uint8Array] => [
    same(privateState),
    privateState.assetBlinding
  ],

  /* ---------------- a proposal ---------------- */

  proposalSalt: ({ privateState }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, Uint8Array] => [
    same(privateState),
    privateState.proposalSalt
  ],

  changeAmount: ({ privateState }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, bigint] => [
    same(privateState),
    privateState.changeAmount
  ],
  changeBatchDigest: ({
    privateState
  }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, Uint8Array] => [
    same(privateState),
    privateState.changeBatchDigest
  ],

  /* ---------------- withdrawing a proposal ---------------- */

  /** The key a new proposal is held with: the hash of this signer's withdraw secret for it, so only its raiser can withdraw it. */
  withdrawKey: (
    context: WitnessContext<Ledger, AccountPrivateState>,
    proposal: Uint8Array
  ): [AccountPrivateState, Uint8Array] => [
    same(context.privateState),
    pureCircuits.withdrawKeyOf(withdrawSecretFor(context, proposal))
  ],

  /** This signer's withdraw secret for one proposal. Never leaves the proof. */
  withdrawSecret: (
    context: WitnessContext<Ledger, AccountPrivateState>,
    proposal: Uint8Array
  ): [AccountPrivateState, Uint8Array] => [same(context.privateState), withdrawSecretFor(context, proposal)],

  /* ---------------- charging a run to its period ---------------- */

  /** The opening of the policy being set, or the one a run is charged against. Refuses a device that holds none. */
  policyOpening: ({
    privateState
  }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, PolicyOpening] => {
    if (!privateState.policy) {
      throw new Error(
        "this device holds no opening of the vault's spending policy, so it can neither set that policy " +
          'nor charge a run to its period. Open the policy on this device, or ask a signer who holds it.'
      );
    }
    return [same(privateState), privateState.policy];
  },

  /** What the vault has already been charged in the run's period. */
  periodSpent: ({ privateState }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, bigint] => [
    same(privateState),
    privateState.periodSpent ?? 0n
  ],

  /** What a retry's leg's earlier retries have taken without a charge. */
  legTaken: ({ privateState }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, bigint] => [
    same(privateState),
    privateState.legTaken ?? 0n
  ],

  /** The company's pay key of `epoch`. Refuses a device that does not hold it. */
  payKeyAt: (
    { privateState }: WitnessContext<Ledger, AccountPrivateState>,
    epoch: bigint
  ): [AccountPrivateState, Uint8Array] => {
    const key = privateState.payKeys?.[epoch.toString()];
    if (!key) {
      throw new Error(
        `this device does not hold the company's pay key of epoch ${epoch.toString()}, so it cannot set a spending ` +
          "policy, charge a run, or seal or change the pay key. Open the company's keys on this device first."
      );
    }
    return [same(privateState), key];
  },

  /** The blinding the period's stored total is written under. Refuses a device that does not hold it. */
  totalBlinding: ({ privateState }: WitnessContext<Ledger, AccountPrivateState>): [AccountPrivateState, Uint8Array] => {
    const blinding = privateState.totalBlinding;
    if (!blinding) {
      throw new Error(
        "this device does not hold the blinding the period's total is kept under, so it cannot charge a run. " +
          "Open the company's keys on this device first."
      );
    }
    return [same(privateState), blinding];
  }
};
