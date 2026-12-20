/* A seat's keys and a company's first pay key, expanded from the person's words, so nothing of them has to be kept to
 * be had again. Never from the committee key: the page holds a seat's secrets, and must hold nothing of the committee. */
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import type { Identity } from '../keys/derivation.js';
import { Purposes } from '../keys/derivation.js';
import type { CompanyLabel } from './company-label.js';
import { readCompanyLabel } from './company-label.js';
import { fieldShaped } from './field-key.js';

const SEAT_SALT = new TextEncoder().encode('midnight-identity/seat/v1');

/* Every seat expands from one parent; the company and the seat number are in each expansion's input. */
const SEAT_PARENT_INDEX = 0;

const KEY_BYTES = 32;

const MAX_SEAT = 2 ** 31;

export interface SeatKeys {
  /** The seat's signing secret: its ed25519 key and the secret its leaf is proved with. */
  readonly signingSecret: Uint8Array;
  /** The seat's x25519 secret, which opens what is wrapped to the seat. */
  readonly wrappingSecret: Uint8Array;
  /** The salt the seat's blinding is made with: the blinding is the hash of the person's wallet key under it. */
  readonly salt: Uint8Array;
  /** The seed of the seat's hybrid sealing key, whose public half the seat publishes on the account. */
  readonly sealingSeed: Uint8Array;
}

export class SeatKeysError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SeatKeysError';
  }
}

function labelOf(company: CompanyLabel): string {
  const label = readCompanyLabel(company);
  if (label === null) {
    throw new SeatKeysError(
      "a seat's keys belong to one company, named by its label, and what was given is not one. " +
        "An account's address is not a label. No keys were made."
    );
  }
  return label;
}

const expanded = (parent: Uint8Array, info: string): Uint8Array =>
  hkdf(sha256, parent, SEAT_SALT, new TextEncoder().encode(info), KEY_BYTES);

/**
 * The keys of seat `n` in the company named by `company`; the founding seat is number 0.
 * @throws SeatKeysError for anything that is not a company's label, or a seat number outside 0 to 2^31 - 1.
 */
export function seatKeysFor(identity: Identity, company: CompanyLabel, n: number): SeatKeys {
  const label = labelOf(company);
  if (!Number.isSafeInteger(n) || n < 0 || n >= MAX_SEAT) {
    throw new SeatKeysError(
      `a seat's number is a whole number from 0 to ${MAX_SEAT - 1}; got ${n}. No keys were made.`
    );
  }
  const parent = identity.authority(Purposes.Seat, SEAT_PARENT_INDEX);
  const part = (name: string): Uint8Array => expanded(parent, `${label}/${n}/${name}`);
  return Object.freeze({
    signingSecret: part('signing'),
    wrappingSecret: part('wrapping'),
    salt: part('salt'),
    sealingSeed: part('sealing')
  });
}

/**
 * The first pay key of the company its founder named `company`: one field element, as a key the account links to the
 * next one must be.
 * @throws SeatKeysError for anything that is not a company's label.
 */
export function firstPayKeyFor(identity: Identity, company: CompanyLabel): Uint8Array {
  const label = labelOf(company);
  return fieldShaped(expanded(identity.authority(Purposes.Seat, SEAT_PARENT_INDEX), `${label}/first-pay-key`));
}
