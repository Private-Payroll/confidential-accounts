/** What the service keeps of a committee's signatures and of a change of the super admins. */
import { bare as fold } from '../midnight/account-deploy.js';

/**
 * The signatures on one contract's committee updates at one counter, kept by each signer's place on the committee.
 * All of it is public once an update reaches the chain, and each signature binds the contract, committee and counter.
 */
export interface CollectedCommitteeSignatures {
  readonly accountId: string;
  readonly address: string;
  /** The counter every update here is signed against, in decimal. */
  readonly counter: string;
  /** Each committee proposed for the contract at this counter, with the signatures kept for it. */
  readonly proposed: readonly {
    readonly to: {
      readonly committee: readonly { readonly tag: string; readonly value: string }[];
      readonly threshold: number;
    };
    readonly signatures: readonly {
      readonly index: number;
      readonly signature: { readonly tag: string; readonly value: string };
    }[];
  }[];
  /** When an update at this counter was last sent from here, ISO; null when none was. */
  readonly sentAt: string | null;
}

/**
 * A change of the super admins, kept once a key on the account committee signed its bytes, so every super admin finds it.
 * No device believes it from here: each reads the chain and checks every signature itself.
 */
export interface KeptSuperAdminChange {
  readonly accountId: string;
  /** The sha256 of the change's bytes, in hex: the identity every device gives the change. */
  readonly chainId: string;
  /** The company's label, as the change's bytes name it. */
  readonly company: string;
  readonly salt: string;
  readonly change: {
    readonly kind: 'super-admins';
    readonly from: {
      readonly committee: readonly { readonly tag: string; readonly value: string }[];
      readonly threshold: number;
    };
    readonly committee: readonly { readonly tag: string; readonly value: string }[];
    readonly threshold: number;
    readonly contracts: readonly {
      readonly contract: 'account' | 'vault';
      readonly address: string;
      readonly counter: string;
    }[];
  };
  readonly raisedBy: { readonly key: { readonly tag: string; readonly value: string }; readonly signature: string };
  readonly joined: readonly {
    readonly key: { readonly tag: string; readonly value: string };
    readonly signature: string;
  }[];
}

/** The signatures kept for one contract, counted only when they were collected at the chain's counter now. */
export const signaturesAt = (
  kept: CollectedCommitteeSignatures | null,
  counter: bigint
): CollectedCommitteeSignatures | null =>
  kept !== null && kept.counter === counter.toString() && Array.isArray(kept.proposed) ? kept : null;

/**
 * The super admin changes kept for one contract at the chain's counter now.
 * @throws TypeError on a kept change that names no contract, which the caller answers as unreadable.
 */
export const changesAt = (
  changes: readonly KeptSuperAdminChange[],
  address: string,
  counter: bigint
): KeptSuperAdminChange[] =>
  changes.filter(
    (c) =>
      fold(c.change.contracts[0]!.address) === fold(address) && c.change.contracts[0]!.counter === counter.toString()
  );
