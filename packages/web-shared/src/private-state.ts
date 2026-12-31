/** One signer's half of the private state a governed call runs against, read from their saved keys into the circuit's own shape. */
import type { AccountPrivateState, SignerRights } from 'vaults-contracts/witnesses';
import { fromHex, type Hex } from 'vaults-core/core/crypto.js';
import { type RightsRecord, rightsScopeOf } from 'vaults-core/core/seat-rights.js';
import type { SignerOnlyField } from 'vaults-core/midnight/what-a-device-may-persist.js';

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
