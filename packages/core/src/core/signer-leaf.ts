/**
 * The stored signer leaf checked against the device that must reproduce it: the roster's copy and the device's derivation
 * have to be equal, or the seat counts towards the threshold and can never approve.
 */
import type { Hex } from './crypto.js';
import type { CommitmentScheme } from './ledger.js';

/** The three methods this file needs from the wired scheme, named so a caller cannot hand it a scheme assembled from others. */
export type LeafScheme = Pick<CommitmentScheme, 'signerLeaf' | 'signerPublicKey' | 'allVaults'>;

/**
 * What a device holds for one seat. `scope` is absent for seats written before it existed, meaning `allVaults()`; it lives
 * here, not on the roster, because the circuit reads it as a witness and the server must not learn it.
 */
export interface DeviceLeafMaterial {
  signingSecret: Hex;
  blinding: Hex;
  scope?: Hex;
}

/**
 * Six verdicts with six remedies: agrees, disagrees, no-seat, no-stored-leaf, no-device-key, device-key-unusable.
 * `no-seat` and `no-stored-leaf` are refused by the chain's signer check, which answers 'not a signer on this account', when they try to act.
 */
export type OwnLeafVerdict =
  'agrees' | 'disagrees' | 'no-seat' | 'no-stored-leaf' | 'no-device-key' | 'device-key-unusable';

export interface OwnLeafReading {
  signerId: string;
  verdict: OwnLeafVerdict;
  /** What the roster records. Null when there is no seat or no leaf on it. */
  stored: Hex | null;
  /** What this device computes. Null when there is no usable key material. */
  derived: Hex | null;
}

const HEX64 = /^[0-9a-f]{64}$/i;
const half = (k: Hex): string => `${k.slice(0, 16)}…`;

/**
 * The leaf this product writes: every writer and `ownLeafReading` call this one definition.
 * The public half is the scheme's (`pureCircuits.signerPublicKey` under the Midnight wiring) and the secret never leaves.
 */
export function storedSignerLeaf(
  material: { signingSecret: Hex; blinding: Hex; scope?: Hex },
  commitments: LeafScheme
): Hex {
  return commitments.signerLeaf(
    commitments.signerPublicKey(material.signingSecret),
    material.blinding,
    material.scope ?? commitments.allVaults()
  );
}

/**
 * The reading as a value, pure and exported so a test can reach it.
 * The scope comes from the device's own key material, as the writers take it; `undefined` means the scheme's `allVaults()`.
 */
export function ownLeafReading(
  seat: { id: string; leafCommitment: Hex | null } | null | undefined,
  device: DeviceLeafMaterial | null | undefined,
  commitments: LeafScheme
): OwnLeafReading {
  const signerId = seat?.id ?? '(no seat)';
  const stored = seat?.leafCommitment ?? null;

  if (!device) return { signerId, verdict: 'no-device-key', stored, derived: null };

  if (!HEX64.test(device.signingSecret ?? '') || !HEX64.test(device.blinding ?? '')) {
    return { signerId, verdict: 'device-key-unusable', stored, derived: null };
  }

  /* The writers' own function, not a reproduction of it. */
  const derived = storedSignerLeaf(device, commitments);

  if (!seat) return { signerId, verdict: 'no-seat', stored: null, derived };
  if (!stored) return { signerId, verdict: 'no-stored-leaf', stored: null, derived };

  return {
    signerId,
    verdict: stored.toLowerCase() === derived.toLowerCase() ? 'agrees' : 'disagrees',
    stored,
    derived
  };
}

/**
 * Refuses `disagrees` and `device-key-unusable`, the two cases where this machine holds a seat it cannot prove.
 * The other four may still read their company; the chain's signer check refuses them when they try to act.
 */
export function requireOwnLeaf(reading: OwnLeafReading): void {
  if (reading.verdict === 'device-key-unusable') {
    throw new Error(
      'THE KEY MATERIAL THIS DEVICE HOLDS FOR THIS SEAT IS NOT A SIGNING SECRET AND A ' +
        'BLINDING.\n' +
        'This is NOT the case of no keys being saved for this company — there is an ' +
        'entry here for this seat — and it is not a mismatch either, because nothing can be ' +
        'derived from what is here to mismatch with.\n' +
        `  ${reading.signerId}\n` +
        'WHAT IT MEANS. A leaf is computed from the signing secret and the blinding, and the ' +
        'blinding is as precious as the key: without it this device cannot reproduce its own ' +
        'leaf and cannot prove membership on the contract, holding a valid signing key ' +
        '(decision 0003). Carrying on would show an active seat whose every approval fails ' +
        'inside a proof.\n' +
        'WHAT RESOLVES IT. Enrolling this device again from a machine that has the whole ' +
        'entry, or restoring it from a backup of the key bundle. If no machine has it, the ' +
        'seat has to be replaced by an approved round from another signer\x27s device.\n' +
        'NOTHING WAS PROVED, NOTHING WAS SUBMITTED AND NOTHING WAS WRITTEN.'
    );
  }

  if (reading.verdict !== 'disagrees') return;

  throw new Error(
    'THIS DEVICE COMPUTES A DIFFERENT LEAF THAN THE ONE RECORDED FOR THIS SEAT.\n' +
      'This is NOT the case of no keys being saved for this company and it is NOT ' +
      '\x27this seat has no leaf\x27. There is key material here, there is a leaf on the ' +
      'record, and they are two different values. The three have different remedies, which is ' +
      'why they are three sentences.\n' +
      `  ${reading.signerId}\n` +
      `    the account\x27s roster records   ${half(reading.stored!)}\n` +
      `    this device computes             ${half(reading.derived!)}\n` +
      'WHAT IT MEANS. Seating publishes the RECORDED value into the on-chain signer tree, and ' +
      'the circuits that gate acting recompute the leaf from this device\x27s own witnesses. ' +
      'Those two are the values above. A proof built here would look for a path to the second ' +
      'while the tree holds the first, so every approval from this device would be refused ' +
      'inside the proof — and the seat would still count towards the threshold. On an M of N ' +
      'account, enough seats like this one and nobody can move the money.\n' +
      'WHAT RESOLVES IT, AND THERE IS NO DOOR THAT REPAIRS A RECORDED LEAF IN PLACE. If this ' +
      'device\x27s original blinding still exists somewhere, restoring the key bundle from a ' +
      'machine or a backup that has it resolves it and nothing else needs to happen. ' +
      'Otherwise the seat is replaced: another signer, on a device this is not happening on, ' +
      'proposes and the account approves a new leaf computed here. IF EVERY DEVICE ON THIS ' +
      'ACCOUNT REPORTS THIS, neither remedy applies — the derivation itself has moved, which ' +
      'is a defect in the software and not something any door on this account can undo.\n' +
      'NOTHING WAS PROVED, NOTHING WAS SUBMITTED AND NOTHING WAS WRITTEN.'
  );
}

const seatedHere: unique symbol = Symbol('seated on this device');

/**
 * Proof, in the type, that the leaf check ran on this device for this seat: the brand is not exported, so this is the only
 * way to build the value `Session` requires. It is not a claim the seat can act, only that the two copies did not disagree.
 */
export interface SeatOnThisDevice {
  readonly [seatedHere]: true;
  readonly signerId: string;
  readonly verdict: OwnLeafVerdict;
}

/** Reads the two copies, refuses if they disagree, and hands back the token `Session` cannot be built without. */
export function seatOnThisDevice(
  seat: { id: string; leafCommitment: Hex | null } | null | undefined,
  device: DeviceLeafMaterial | null | undefined,
  commitments: LeafScheme
): SeatOnThisDevice {
  const reading = ownLeafReading(seat, device, commitments);
  requireOwnLeaf(reading);
  return { [seatedHere]: true, signerId: reading.signerId, verdict: reading.verdict };
}
