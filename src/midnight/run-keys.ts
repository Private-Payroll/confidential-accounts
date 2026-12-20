/* Derives a payroll run's payee secrets and a one-off payment's from keys the signers hold; the reasoning is in docs/design/run-keys.md. */
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { payoutSeedOfPayKey } from '../core/company-key.js';
import { fromHex, type Hex, HEX64, toHex, utf8 } from '../core/crypto.js';
import { blindingWithPayslip } from '../core/payslip-open.js';
import { NO_LEG } from './spending-policy-record.js';

/** Everything needed to rebuild a run's secrets, and small enough to write down. */
export interface RunIdentity {
  accountId: string;
  /** What distinguishes this run from every other on the account: not secret, but it must be unique, and a month label alone is not. */
  runId: string;
  /** The chain epoch of the pay key the run was raised under, which its seed and nonces come from. */
  payKeyEpoch: number;
}

/** The key one run's payments hang off: the account id is the salt and the run id the info. */
export const runKeyOf = (seed: Hex, id: RunIdentity): Hex =>
  toHex(hkdf(sha256, fromHex(seed), utf8(id.accountId), utf8(`payout-run:${id.runId}`), 32));

/** One payee's two secrets. Both derived, neither stored, neither guessable. */
export interface PayeeSecrets {
  /** Blinds the payment's details — who, what token, how much. */
  blinding: Hex;
  /** The per-payee secret a claim must know, and what the account's record of the person and month is made from. */
  nonce: Hex;
}

/** The blinding for the payee at `index` of a run: the index is the salt, so no payee's blinding says anything about another's. */
export const payeeBlindingOf = (runKey: Hex, index: number): Hex => {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`a payee index is a non-negative integer; got ${index}`);
  }
  return toHex(hkdf(sha256, fromHex(runKey), utf8(String(index)), utf8('payee-blinding'), 32));
};

/** What one payment is for: the person, the month, the kind of pay, and which payment of that kind it is. */
export interface PayRecord {
  /** The person, by their entry on the company's roster. */
  person: string;
  /** The month, written `YYYY-MM`. Any other spelling is refused, never read. */
  month: string;
  /** What the pay is. */
  kind: string;
  /** 0 for the first payment; a numbered extra is 1, 2 and so on. */
  occurrence: number;
  /** The digest of the payee's payslip, folded into the payment's blinding; absent when they get no payslip. */
  payslipDigest?: Hex;
}

/** The account's pay-record key and what each payee of one run is paid for, in tree order. */
export interface PayRecords {
  key: Hex;
  records: PayRecord[];
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The nonce for one payment: the same person, month, kind and occurrence give the same nonce on any device; a month not written `YYYY-MM` is refused. */
export const payRecordNonceOf = (key: Hex, record: PayRecord): Hex => {
  if (!record.person.trim()) throw new Error('a payment names the person it pays');
  if (!MONTH.test(record.month)) {
    throw new Error(`"${record.month}" is not a month written YYYY-MM, so the payment cannot be recorded against it`);
  }
  if (!record.kind.trim()) throw new Error('a payment names the kind of pay it is');
  if (!Number.isInteger(record.occurrence) || record.occurrence < 0) {
    throw new Error(`a payment's occurrence is 0 or a later whole number; got ${record.occurrence}`);
  }
  if (fromHex(key).length !== 32) throw new Error('the pay-record key is 32 bytes');
  const info = JSON.stringify([record.person, record.month, record.kind, record.occurrence]);
  return toHex(hkdf(sha256, fromHex(key), utf8('pay-record'), utf8(info), 32));
};

/** A one-off payment's secrets: its payee's, and the fresh half of its run's salt. */
export interface OneOffSecrets extends PayeeSecrets {
  /** The fresh half of the run's salt: the account takes `retrySaltOf(no leg, fresh)` as a first payment's salt. */
  fresh: Hex;
}

const ONE_OFF = utf8('one-off');

/** A one-off payment's secrets, derived from the one seed its record seals so that any signer's device rebuilds them and a raiser cannot choose a nonce. */
export const oneOffSecretsOf = (seed: Hex): OneOffSecrets => {
  if (typeof seed !== 'string' || !HEX64.test(seed)) {
    throw new Error("a one-off payment's seed is 32 bytes written as 64 lower-case hex characters");
  }
  const of = (name: string): Hex => toHex(hkdf(sha256, fromHex(seed), ONE_OFF, utf8(name), 32));
  return { nonce: of('nonce'), blinding: of('payee-blinding'), fresh: of('fresh') };
};

/** A one-off payment's salt, the account's own `retrySaltOf` over no leg, so the chain charges it as a run of its own and never as a retry. */
export const oneOffSaltOf = (
  secrets: Pick<OneOffSecrets, 'fresh'>,
  retrySaltOf: (legRoot: Uint8Array, fresh: Uint8Array) => Uint8Array
): Hex => toHex(retrySaltOf(NO_LEG(), fromHex(secrets.fresh)));

/** The entry the account records once a one-off is paid: its `paidOnceOf` over the one-off's nonce, in lower-case hex. */
export const oneOffEntryOf = (
  secrets: Pick<OneOffSecrets, 'nonce'>,
  paidOnceOf: (nonce: Uint8Array) => Uint8Array
): string => toHex(paidOnceOf(fromHex(secrets.nonce))).toLowerCase();

const secretsAt = (id: RunIdentity, pay: PayRecords, positions: readonly number[], folded: boolean): PayeeSecrets[] => {
  const key = runKeyOf(payoutSeedOfPayKey(pay.key), id);
  return positions.map((i) => {
    const record = pay.records[i];
    if (record === undefined) throw new Error(`payee ${i} is not on this run`);
    const digest = record.payslipDigest;
    if (digest !== undefined && !HEX64.test(digest)) {
      throw new Error(`payee ${i}'s payslip digest is not 32 bytes written as 64 lower-case hex characters`);
    }
    const base = payeeBlindingOf(key, i);
    const blinding = folded && digest !== undefined ? blindingWithPayslip(base, digest) : base;
    return { blinding, nonce: payRecordNonceOf(pay.key, record) };
  });
};

/**
 * The secrets of the payees at `positions` of a run, all from the one pay key `pay.key` (the run's epoch's).
 * Under one pay key a position keeps its blinding whichever attempt pays it: only the position and payslip vary it.
 */
export const payeeSecretsAt = (id: RunIdentity, pay: PayRecords, positions: readonly number[]): PayeeSecrets[] =>
  secretsAt(id, pay, positions, true);

/** What a payee's receipt carries: the blinding before the payslip's digest, which only their own payslip folds in. */
export const receiptSecretsAt = (id: RunIdentity, pay: PayRecords, positions: readonly number[]): PayeeSecrets[] =>
  secretsAt(id, pay, positions, false);

/** Every payee's secrets for a run, in tree order, rebuilt from the pay key the run was raised under on any signer's device. */
export const runSecrets = (id: RunIdentity, pay: PayRecords): PayeeSecrets[] => {
  if (pay.records.length < 1) {
    throw new Error('a run has at least one payee; got 0');
  }
  return payeeSecretsAt(
    id,
    pay,
    pay.records.map((_, i) => i)
  );
};
