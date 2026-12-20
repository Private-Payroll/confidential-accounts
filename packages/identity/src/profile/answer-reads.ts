/** What a wallet's records-key and holders answers share: the refusal, the committee keys, who holds the account. */
import { readCommitteeKey } from './committee-key.js';

const HEX64 = /^[0-9a-f]{64}$/u;

/** Who holds a company's account as a wallet read it off the chain: its committee's keys, their threshold, its seats now. */
export interface AccountSeats {
  readonly committee: readonly { readonly tag: string; readonly value: string }[];
  readonly threshold: number;
  /** Every seat the account holds now, each 64 lower-case hex characters. */
  readonly seats: readonly string[];
}

/** Thrown before anything is signed. Nothing has been given. */
export class RecordsKeyRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordsKeyRefused';
  }
}

/** Committee keys frozen, each value in lower case. */
export const frozenKeys = (keys: readonly { readonly tag: string; readonly value: string }[]) =>
  Object.freeze(keys.map((k) => Object.freeze({ tag: k.tag, value: k.value.toLowerCase() })));

/** Whether a value read off a message is an object, so its fields can be read one by one. */
export const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === 'object' && v !== null;
/** Whether `value` is an object of named fields, not an array. */
export const isFields = (value: unknown): value is Readonly<Record<string, unknown>> =>
  isRecord(value) && !Array.isArray(value);

/** Whether a value read off a message is a whole number of at least `least`. */
export const wholeAtLeast = (v: unknown, least: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= least;

/** Whether a value read off a message is 64 lower-case hex characters. */
export const isHex64 = (v: unknown): v is string => typeof v === 'string' && HEX64.test(v);

/** Who holds the account, as an answer carries it, or null for a shape no wallet writes. */
export const readSeats = (value: unknown): AccountSeats | null => {
  const v = value;
  if (!isRecord(v) || !Array.isArray(v.committee) || !Array.isArray(v.seats) || !wholeAtLeast(v.threshold, 0))
    return null;
  const committee: { tag: string; value: string }[] = [];
  for (const k of v.committee) {
    const key = readCommitteeKey(k);
    if (key === null) return null;
    committee.push({ tag: key.tag, value: key.value });
  }
  const seats: unknown[] = v.seats;
  if (!seats.every(isHex64) || new Set(seats).size !== seats.length) return null;
  return Object.freeze({
    committee: Object.freeze(committee),
    threshold: v.threshold,
    seats: Object.freeze([...seats])
  });
};
