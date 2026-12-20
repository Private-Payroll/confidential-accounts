/**
 * **A CALL TO THE COMPANY ACCOUNT AS IT CROSSES FROM THE PAGE**: a raise's two halves, a run, a change to the
 * company, and the order a governed call is built from, each in the plain values a message carries.
 */
import type { RetirementTerms } from '../../../src/core/proposal-filing.js';
import type { PolicyOpeningOnTheWire } from '../../../src/midnight/spending-policy-record.js';
import type { MadeHere, VouchedHere } from './what-this-device-made.js';

/** The account's half of a raise, as the company's service hands it over: each value hexadecimal, the amount digits. */
export interface RaiseHalfOnTheWire {
  readonly assetId: string;
  readonly assetBlinding: string;
  readonly proposalSalt: string;
  readonly changeAmount: string;
  readonly changeBatchDigest: string;
}

/** The run a raise opens, as the chain is asked to open it. */
export interface RunOnTheWire {
  readonly root: string;
  readonly payees: string;
  readonly opensAt: string;
  readonly closesAt: string;
  readonly vault: string;
  /** The approvals the run's total needs, bound into its identity. Absent is zero. */
  readonly required?: string;
}

/**
 * A governance round as the device is asked to raise it, naming only the change: the device makes the payload with the
 * contract's own function, so the payload proved is the one for the change this person was shown.
 */
export type GovernanceOnTheWire =
  /**
   * An invitation to seat whoever holds an address: the address's hiding commitment, the seat's rights, and the
   * threshold once it is taken, as digits, none or 0 keeping the one in force.
   */
  | { readonly kind: 'add-signer'; readonly address: string; readonly scope: string; readonly threshold?: string }
  /**
   * A seated signer's leaf, taken off the account, the threshold the account needs once they are gone (digits, none or
   * 0 keeping the one in force), and the digest of the leaving seat's retirement the chain records.
   */
  | { readonly kind: 'remove-signer'; readonly leaf: string; readonly threshold?: string; readonly retirement: string }
  | { readonly kind: 'threshold'; readonly threshold: string }
  /** One vault's own approvals needed: the vault's address, and the number. */
  | { readonly kind: 'vault-threshold'; readonly vault: string; readonly threshold: string }
  /** One vault's spending policy for one currency, named by its commitment; the policy itself is sealed to the signers. */
  | { readonly kind: 'spending-policy'; readonly vault: string; readonly assetKey: string; readonly commitment: string }
  /** The approvals any change to a spending policy needs. */
  | { readonly kind: 'policy-bar'; readonly bar: string }
  /**
   * The record anchor moved past a batch nobody can check to the raiser's `batch`, resuming from `resumesFrom` before
   * chain time `latest`, only while `lastRecovery` is still the account's latest recovery.
   */
  | {
      readonly kind: 'recover-anchor';
      readonly resumesFrom: string;
      readonly latest: string;
      readonly lastRecovery: string;
      readonly batch: string;
    }
  /** A vault taken out of the company's account; the vault itself carries it out, whatever it holds. */
  | { readonly kind: 'retire-vault'; readonly vault: string };

/** The company's account taking a new vault as its own, raised by the device that made the vault. */
interface AdoptionOnTheWire {
  readonly kind: 'adopt-vault';
  readonly vault: string;
}

/** A round over a pay-record key's commitment: the payload the account's key rotation is carried out under. */
export interface PayKeyOnTheWire {
  readonly kind: 'pay-key';
  readonly commitment: string;
}

/** Any change a governance round on the account makes: a seat, a threshold, a vault adopted, or a pay-record key. */
export type RoundChangeOnTheWire = GovernanceOnTheWire | AdoptionOnTheWire | PayKeyOnTheWire;

/** Raising a payroll run. */
export interface RaiseRunOrder {
  readonly circuit: 'propose';
  readonly run: RunOnTheWire;
  readonly half: RaiseHalfOnTheWire;
  /** The identity the service wrote the proposal down under; the device recomputes it and refuses a mismatch. */
  readonly proposal: string;
}

/** Raising a round that seats a signer or changes the account's threshold. */
export interface RaiseGovernanceOrder {
  readonly circuit: 'propose';
  readonly governance: GovernanceOnTheWire;
  readonly half: RaiseHalfOnTheWire;
  /** The identity the service wrote the proposal down under; the device recomputes it and refuses a mismatch. */
  readonly proposal: string;
}

/** Raising the proposal that adopts a new vault, with the identity this device made for it. */
export interface RaiseAdoptionOrder {
  readonly circuit: 'propose';
  readonly adoption: AdoptionOnTheWire;
  readonly half: RaiseHalfOnTheWire;
  readonly proposal: string;
}

/** Raising a round over a pay-record key's commitment, with the identity this device made for it. */
export interface RaisePayKeyOrder {
  readonly circuit: 'propose';
  readonly payKey: PayKeyOnTheWire;
  readonly half: RaiseHalfOnTheWire;
  readonly proposal: string;
}

/**
 * One shape per call a device makes here: `proposal` is the proposal's identity on the chain, `proposalSalt` the salt
 * it was made with, from which the seating and threshold circuits recompute it.
 */
export type GovernedCallOrder =
  | RaiseRunOrder
  | RaiseGovernanceOrder
  | RaiseAdoptionOrder
  | RaisePayKeyOrder
  | {
      readonly circuit: 'approve';
      readonly proposal: string;
      /** For a governance change: the change and salt the person approved, from which the identity is remade. */
      readonly of?: { readonly governance: RoundChangeOnTheWire; readonly proposalSalt: string };
    }
  /**
   * Taking a seated signer's leaf off the account, on an approved removal, and setting the threshold to `threshold`, or
   * keeping the one in force when it is "0". A seat is never carried out here: the invitee takes it.
   */
  | {
      readonly circuit: 'removeSignerAndSetThreshold';
      readonly leaf: string;
      readonly threshold: string;
      readonly retirement: string;
      readonly proposal: string;
      readonly proposalSalt: string;
      readonly removing: true;
    }
  | {
      readonly circuit: 'setThreshold';
      readonly threshold: string;
      readonly proposal: string;
      readonly proposalSalt: string;
    }
  /** Carrying out an approved change of one vault's own approvals needed. */
  | {
      readonly circuit: 'setVaultThreshold';
      readonly vault: string;
      readonly threshold: string;
      readonly proposal: string;
      readonly proposalSalt: string;
    }
  /**
   * Carrying out an approved spending policy, with the currency, the account's blinding, the company's epoch-0 pay key it
   * is derived from and the policy's opening this device holds, which must make the commitment the proposal names.
   */
  | {
      readonly circuit: 'setPolicy';
      readonly vault: string;
      readonly commitment: string;
      readonly proposal: string;
      readonly proposalSalt: string;
      readonly asset: string;
      readonly assetBlinding: string;
      readonly payKey: string;
      readonly policy: PolicyOpeningOnTheWire;
    }
  /** Carrying out an approved change to the approvals any change to a spending policy needs. */
  | { readonly circuit: 'setPolicyBar'; readonly bar: string; readonly proposal: string; readonly proposalSalt: string }
  /**
   * Withdrawing an open proposal: a run before its window opens, by any signer;
   * any other proposal only by the signer who raised it, as the chain checks.
   */
  | { readonly circuit: 'cancel'; readonly proposal: string }
  /** Carrying out an approved adoption: the vault joins the account's vaults. */
  | { readonly circuit: 'adopt'; readonly vault: string; readonly proposal: string; readonly proposalSalt: string }
  /**
   * Carrying out an approved change of the pay key: `payKey` is the new key the proposal's commitment names, and
   * `previousPayKey` the chain's newest, which the account keeps masked under the new one.
   */
  | {
      readonly circuit: 'rotateCompanyKeys';
      readonly commitment: string;
      readonly proposal: string;
      readonly proposalSalt: string;
      readonly previousPayKey: string;
      readonly payKey: string;
    };

/**
 * What this device opened itself from the company's records with the viewing key it holds; the service's order is
 * checked against it and the call is proved with it.
 */
export interface OpenedRound {
  /** The identity the proposal's record carries, and the payload and vault it is made from with the salt. */
  readonly chainId: string;
  readonly digest: string;
  readonly vault: string;
  /** The salt sealed inside the proposal. */
  readonly salt: string;
  /** For a payroll run: what its salt was made from, and whether this device checked that head itself. */
  readonly vouched?: VouchedHere;
  /** What the person is shown for this proposal. */
  readonly summary: string;
  /** For a governance change: the change the proposal names, read from the company's own record of it. */
  readonly governance?: RoundChangeOnTheWire;
  /** For a raise: the change sealed inside the proposal. */
  readonly half?: Omit<RaiseHalfOnTheWire, 'proposalSalt' | 'assetBlinding'>;
  /** For a signer's removal: the retirement of its seat the proposal carries, which each approving device signs. */
  readonly retirement?: RetirementTerms;
  /**
   * The filing key of the seat whose signed filing of this proposal this device believed when it opened it, as the
   * company's records anchor it; absent for one that carries no signed filing.
   */
  readonly filedBy?: string;
  /**
   * For an approval that changes no seat or setting: what the proposal pays, as
   * this device made it again from the company's records (`refuseWhatThisDeviceDidNotMake`).
   */
  readonly made?: MadeHere;
  /**
   * Opened to be withdrawn: the kind the proposal's sealed record names, so the person's own wallet can refuse a
   * withdrawal of a kind other than the one shown, or of a kind it never withdraws.
   */
  readonly kind?: string;
  /** Opened to be withdrawn, a signer's removal: the leaf it would take off, as its sealed record names it. */
  readonly removes?: string;
  /**
   * For a raise, and a withdrawal of a recorded proposal: the last chain time, in whole seconds, its raise may land,
   * from when its signed record was written, so every send of one record carries the one deadline.
   */
  readonly raiseBy?: string;
}

/** Each value, as the person reading a refusal would name it. */
const SAID: Readonly<Record<string, string>> = {
  'proposal identity': 'proposal',
  salt: 'proposal',
  change: 'proposal',
  vault: 'proposal',
  'run vault': 'account this run pays from',
  leaf: 'signer being removed',
  retirement: 'retirement of the signer being removed',
  invitation: 'person being invited',
  threshold: 'number of approvals required',
  'vault adopted': 'vault being adopted',
  'pay-record key': "company's pay-record key",
  run: 'payroll run',
  asset: 'token',
  amount: 'amount',
  'payments digest': 'list of payments',
  policy: 'spending policy',
  'policy bar': 'number of approvals a change to a spending policy needs',
  recovery: "recovery of the company's records"
};
/** What not to do if the refusal comes back, for each call a device makes. */
const IF_AGAIN: Readonly<Record<string, string>> = {
  approve: 'do not approve it',
  propose: 'do not send it',
  removeSignerAndSetThreshold: 'do not remove this signer',
  setThreshold: 'do not make this change',
  adopt: 'do not adopt this vault',
  setVaultThreshold: 'do not make this change',
  cancel: 'do not withdraw it',
  setPolicy: 'do not set this policy',
  setPolicyBar: 'do not make this change'
};

/** A value the service sent that is not the one this device opened: `value` names it exactly, the sentence for the page. */
export class NotWhatThisDeviceOpened extends Error {
  constructor(
    readonly value: string,
    circuit: string
  ) {
    super(
      `the ${SAID[value] ?? 'proposal'} the service sent to this device does not match the company's own record of this ` +
        'proposal, which this device read itself. Nothing was built or sent. Reload the page and try again. If it ' +
        `happens again, ${IF_AGAIN[circuit] ?? 'do not act on it'}.`
    );
    this.name = 'NotWhatThisDeviceOpened';
  }
}

/** A record whose own contents do not make the identity it carries: nothing sent it here, it disagrees with itself. */
export class RecordDoesNotAddUp extends Error {
  readonly value = 'record';
  constructor(circuit: string) {
    super(
      "the company's record of this proposal does not add up, so this device will not act on it. Nothing was built or " +
        `sent. Reload the page and try again. If it happens again, ${IF_AGAIN[circuit] ?? 'do not act on it'}.`
    );
    this.name = 'RecordDoesNotAddUp';
  }
}

/** Whether a raise is for a run rather than for a governance round. */
export const raisesARun = (order: GovernedCallOrder): order is RaiseRunOrder =>
  order.circuit === 'propose' && 'run' in order;

/** The account as one block saw it. Both values are their bytes. */
export interface AccountCallChain {
  readonly accountState: Uint8Array;
  readonly parameters: Uint8Array;
}
