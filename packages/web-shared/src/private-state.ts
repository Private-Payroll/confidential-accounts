/**
 * The private state a governed call runs against, composed on the device from the signer's keyring material and the
 * account's stored half, never writing the signer's material anywhere.
 */
import type { canonicalContractAddress } from '@midnight-ntwrk/compact-runtime';
import type { ContractPrivateStates, PrivateStateProvider } from '@midnightntwrk/midnight-js-types';
import type { AccountPrivateState, SignerRights } from 'vaults-contracts/witnesses';
import { fromHex, type Hex, toHex } from 'vaults-core/core/crypto.js';
import { RefusedBecause } from 'vaults-core/core/refused-because.js';
import { type RightsRecord, rightsScopeOf } from 'vaults-core/core/seat-rights.js';
import {
  type NeverPersistedField,
  persistableAccountHalf,
  refuseToPersistWhatMustNotBeStored,
  type SignerOnlyField
} from 'vaults-core/midnight/what-a-device-may-persist.js';

import { ABSENT_FROM_A_SIGNERS_CALL, recordAnswering } from './account-record.js';

/** The signer's own material as the keyring holds it; structural, so a thread with no wallet loaded can compose a record. */
export interface SignerMaterial {
  signingSecret: Hex;
  blinding: Hex;
  /** Which vaults this signer may act on; absent for material sealed before scopes were recorded, and then refused. */
  scope?: Hex;
  /** The rights record `scope` hashes, for a seat seated with its role's rights; absent for a seat on every vault. */
  rights?: RightsRecord;
}

/**
 * The material a saved seat proves with: its signing secret, blinding, scope and, where it was seated with its role's
 * rights, the record of them. The one place a wallet act takes a seat's material from its saved keys.
 */
export const signerMaterialOf = (seat: {
  readonly signingSecret: string;
  readonly blinding: string;
  readonly scope: string;
  readonly rights?: RightsRecord;
}): SignerMaterial & { readonly scope: Hex } => ({
  signingSecret: seat.signingSecret as Hex,
  blinding: seat.blinding as Hex,
  scope: seat.scope as Hex,
  ...(seat.rights === undefined ? {} : { rights: seat.rights })
});

/** The account's half of a record, every field that must not be written taken out; optional, as a device stages only what its call needs. */
export type StorableHalf = Omit<Partial<AccountPrivateState>, NeverPersistedField>;

/** A field of the account's record a call read that this device has not staged for the company. */
export class NotStagedOnThisDevice extends RefusedBecause {
  constructor(readonly field: string) {
    super(
      `this call reads the company's "${field}", and this device has not staged it for the call.`,
      'Nothing was proved or sent.'
    );
    this.name = 'NotStagedOnThisDevice';
  }
}

/** Where the account's half is kept between staging a call and proving it; every method names its contract address. */
export interface AccountHalfStore {
  /** Whatever is filed, unexamined. Treated as untrusted bytes on the way in. */
  get(contractAddress: string, privateStateId: string): Promise<unknown>;
  set(contractAddress: string, privateStateId: string, half: StorableHalf): Promise<void>;
  remove(contractAddress: string, privateStateId: string): Promise<void>;
  /** Everything this device holds for one contract, and nothing beyond it. */
  clear(contractAddress: string): Promise<void>;
}

/**
 * The seat's rights record as the circuit reads it, or null for a seat that holds none.
 * @throws Error when the record is not the one its scope is the hash of.
 */
const rightsAsTheCircuitReadsThem = (material: SignerMaterial): SignerRights | null => {
  const r = material.rights;
  if (r === undefined) return null;
  if (material.scope === undefined || rightsScopeOf(r) !== material.scope.toLowerCase()) {
    throw new Error(
      "the rights saved for this company on this device are not the ones this seat's leaf commits to, so it cannot " +
        'raise, approve or hold a run. Take the seat on this device again from your backup, or use the device you were seated from.'
    );
  }
  return {
    mayRaise: r.mayRaise,
    mayApprove: r.mayApprove,
    mayHold: r.mayHold,
    everyVault: r.everyVault,
    vaults: r.vaults.map((v) => fromHex(v))
  };
};

/**
 * The signer's material as the circuit reads it, each value refused by name rather than failing as a non-signer inside the proof.
 * @throws Error when a value is absent, unreadable or not 32 bytes.
 */
export const signerHalfOf = (material: SignerMaterial): Pick<AccountPrivateState, SignerOnlyField> => {
  const width = (name: string, value: Hex | undefined, missing: string): Uint8Array => {
    if (value === undefined || value === '') throw new Error(missing);
    let bytes: Uint8Array;
    try {
      bytes = fromHex(value);
    } catch {
      throw new Error(
        `the ${name} saved for this company on this device is not readable as key material. ` +
          'Take the seat on this device again to replace it.'
      );
    }
    if (bytes.length !== 32) {
      throw new Error(
        `the ${name} saved for this company on this device is ${bytes.length} bytes and a ` +
          "signer's is thirty-two. Take the seat on this device again to replace it."
      );
    }
    return bytes;
  };

  return {
    secretKey: width(
      'signing key',
      material.signingSecret,
      'this device holds no signing key for that company, so it cannot act as a signer on it. ' +
        'Take the seat on this device to put one here.'
    ),
    blinding: width(
      'blinding factor',
      material.blinding,
      'this device holds no blinding factor for that company. The factor is half of what ' +
        'proves this signer is on the account, and it cannot be recovered from anywhere else. ' +
        'Take the seat on this device again to replace it.'
    ),
    /* Absent is refused, never read as every vault: that value is a contract constant, not zero bytes. */
    scope: width(
      'vault scope',
      material.scope,
      'the key material saved for this company on this device was written before vault ' +
        'scopes were recorded, so it cannot say which vaults this signer may act on, and ' +
        'nothing converts it. A seat taken under a new invitation by another sign-in can act.'
    ),
    rights: rightsAsTheCircuitReadsThem(material)
  };
};

/** The signer's material, held in memory while the person stays signed in, keyed by private state id; it writes nowhere. */
export class SignerMaterialHeldInMemory {
  private readonly held = new Map<string, SignerMaterial>();

  /** Puts one account's material within reach of the calls made while the person is signed in. */
  hold(privateStateId: string, material: SignerMaterial): void {
    this.held.set(privateStateId, material);
  }

  /** Takes it back out. The company is locked; nothing on it can be signed. */
  release(privateStateId: string): void {
    this.held.delete(privateStateId);
  }

  /** Signing out. */
  releaseAll(): void {
    this.held.clear();
  }

  for(privateStateId: string): SignerMaterial | null {
    return this.held.get(privateStateId) ?? null;
  }
}

/** Where the signer's material is looked up, so a caller can supply any holder. */
export type SignerMaterialSource = (privateStateId: string) => SignerMaterial | null;

/**
 * Refuses a write carrying the signer's own material under any field name, which a list of forbidden names cannot catch.
 * @throws Error naming the field that carries it.
 */
export const refuseToWriteTheSignersOwnMaterial = (half: object, material: SignerMaterial | null): void => {
  if (material === null) return;
  const mine = new Set(
    [material.signingSecret, material.blinding, material.scope]
      .filter((hex): hex is Hex => hex !== undefined && hex !== '')
      .map((hex) => hex.toLowerCase())
  );
  for (const [name, value] of Object.entries(half)) {
    if (!(value instanceof Uint8Array)) continue;
    if (!mine.has(toHex(value).toLowerCase())) continue;
    throw new Error(
      `saving what this company's last call staged, on this device, was about to write this ` +
        `signer's own key material to storage under the name "${name}". It lives once, in this ` +
        "device's keyring, and a second copy of it is a second person who can sign. Nothing " +
        'has been written.'
    );
  }
};

export interface DerivedPrivateStateOptions {
  /** Where the signed-in person's signer material is held. Memory, and nothing else. */
  signerMaterial: SignerMaterialSource;
  /** Where the account's half is kept. The caller's decision, not this file's. */
  accountHalf: AccountHalfStore;
  /** The runtime's `canonicalContractAddress`, handed in so this module loads no WebAssembly. */
  canonicalAddress: typeof canonicalContractAddress;
}

/** The scheme's private-state provider over the signer's material and the account's half store. */
export const derivedPrivateState = (
  options: DerivedPrivateStateOptions
): PrivateStateProvider<string, AccountPrivateState> => {
  /* The signer's fields are spread last, so nothing a store returns can be the value a circuit reads. */
  const compose = (stored: unknown, material: SignerMaterial): AccountPrivateState =>
    recordAnswering(
      {
        /* What a store returns is untrusted bytes, named as a record's shape only to be stripped at once. */
        ...persistableAccountHalf((stored ?? {}) as Partial<AccountPrivateState>),
        pinnedPath: null,
        ...signerHalfOf(material)
      },
      (field) => new NotStagedOnThisDevice(field),
      ABSENT_FROM_A_SIGNERS_CALL
    );

  const refuse = (what: string, instead: string) => async (): Promise<never> => {
    throw new Error(`${what} is not something this device can do with a company's call material. ` + `${instead}`);
  };

  /* An export of a composed record would export a signing key, and an import could carry a forged path: both refuse. */
  const exportPrivateStates = refuse(
    "copying a company's call material off this device",
    "It contains this signer's own key, which exists in one place on purpose and is " +
      'not copied out. Nothing has been written or sent.'
  );
  const importPrivateStates = refuse(
    "loading a company's call material from somewhere else",
    "The signer's own key is read from this device's keyring at the moment it is " +
      'needed, and the rest is staged by the call that needs it. Nothing has been saved.'
  );

  /** One company's call material, reached under the address the scheme named, in lower case. */
  const forContract = (contractAddress: string): ContractPrivateStates<string, AccountPrivateState> => {
    const address = options.canonicalAddress(contractAddress);
    return {
      contractAddress: address,

      /** The record for one call, composed when asked; null where this device holds no seat on the account. */
      async get(privateStateId) {
        const material = options.signerMaterial(privateStateId);
        if (material === null) return null;
        return compose(await options.accountHalf.get(address, privateStateId), material);
      },

      /** Keeps the account's half only; the refusal fires only if `persistableAccountHalf` stops stripping what must not be kept. */
      async set(privateStateId, state) {
        const half = persistableAccountHalf(state);
        refuseToPersistWhatMustNotBeStored(half, "saving what this company's last call staged, on this device");
        refuseToWriteTheSignersOwnMaterial(half, options.signerMaterial(privateStateId));
        await options.accountHalf.set(address, privateStateId, half);
      },

      async remove(privateStateId) {
        await options.accountHalf.remove(address, privateStateId);
      },

      /** This company's half, and no other company's. */
      async clear() {
        await options.accountHalf.clear(address);
      },

      exportPrivateStates,
      importPrivateStates
    };
  };

  return {
    forContract,

    /*
     * What a device keeps here is per company and is reached per company, so a
     * call that names no company does not reach across all of them.
     */
    clearAll: refuse(
      "clearing every company's call material at once",
      'What this device keeps is cleared one company at a time, by naming it. Nothing has been removed.'
    ),

    /* The signing key these six mean is a contract's maintenance key, which a browser here never holds, so each refuses. */
    setSigningKey: refuse(
      "giving this device authority to maintain a company's contract",
      'Maintenance is not done from a browser here, so nothing has been saved.'
    ),
    getSigningKey: refuse(
      'reading a contract maintenance authority from this device',
      'This device never holds one, so there is nothing to read.'
    ),
    removeSigningKey: refuse(
      'removing a contract maintenance authority from this device',
      'This device never holds one, so there is nothing to remove.'
    ),
    clearSigningKeys: refuse(
      'clearing contract maintenance authorities from this device',
      'This device never holds any, so there is nothing to clear.'
    ),
    exportSigningKeys: refuse(
      'copying contract maintenance authorities off this device',
      'This device never holds any, so there is nothing to copy.'
    ),
    importSigningKeys: refuse(
      'loading contract maintenance authorities onto this device',
      'Maintenance is not done from a browser here, so nothing has been saved.'
    )
  };
};
