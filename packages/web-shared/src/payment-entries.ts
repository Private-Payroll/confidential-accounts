/** The entries of the account's record of payments that a payroll run is checked against. */
import type { Hex } from '../../../src/core/crypto.js';
import { type PayRecord, payRecordNonceOf } from '../../../src/midnight/run-keys.js';
import { payKeyMadeWith } from './pay-key-made-with.js';
import type { RaisingHere, RunMadeHere } from './what-this-device-made.js';

const bytesOfHex = (h: string): Uint8Array => Uint8Array.from(h.match(/../gu) ?? [], (x) => Number.parseInt(x, 16));

/**
 * For each person a run pays, under every epoch's pay key, the entry the account records once they are paid, and for an
 * extra payment the entry of the payment before it, made with the account's own circuit (`paidOnceOf`).
 * @throws NotMadeOnThisDevice when this device holds no pay key of some epoch.
 */
export const paymentEntriesOf = (
  made: Pick<RunMadeHere, 'payKeys' | 'records' | 'facts' | 'retry'>,
  paidOnceOf: (nonce: Uint8Array) => Uint8Array
): string[] => {
  const keys = made.payKeys.map((_, e) => payKeyMadeWith(made, e));
  const entry = (key: Hex, record: PayRecord): string =>
    Array.from(paidOnceOf(bytesOfHex(payRecordNonceOf(key, record))), (b) => b.toString(16).padStart(2, '0')).join('');
  const positions = made.retry ?? made.facts.map((_, i) => i);
  const out = new Set<string>();
  for (const i of positions) {
    const record = made.records[i];
    if (record === undefined) continue;
    for (const key of keys) {
      out.add(entry(key, record));
      if (record.occurrence > 0) out.add(entry(key, { ...record, occurrence: record.occurrence - 1 }));
    }
  }
  return [...out];
};

/**
 * The entries the account records for every leaf and payment nonce the company's records hold, one-off payments
 * included, each once in the order the records hold them; the circuits are handed in, so this loads no contract.
 */
export const knownEntriesOf = (
  raising: Pick<RaisingHere, 'knownLeaves' | 'knownNonces' | 'oneOffs'>,
  circuits: {
    readonly paidMovementOf: (leaf: Uint8Array) => Uint8Array;
    readonly paidOnceOf: (nonce: Uint8Array) => Uint8Array;
  }
): string[] => {
  const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return [
    ...new Set([
      ...raising.knownLeaves.map((l) => hex(circuits.paidMovementOf(bytesOfHex(l.toLowerCase())))),
      ...raising.knownNonces.map((n) => hex(circuits.paidOnceOf(bytesOfHex(n.toLowerCase())))),
      ...(raising.oneOffs?.leaves ?? []).map((l) => hex(circuits.paidMovementOf(bytesOfHex(l.toLowerCase())))),
      ...(raising.oneOffs?.nonces ?? []).map((n) => hex(circuits.paidOnceOf(bytesOfHex(n.toLowerCase()))))
    ])
  ];
};
