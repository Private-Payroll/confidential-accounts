/** What the service keeps of a committee's signatures and of a change of the super admins. */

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
