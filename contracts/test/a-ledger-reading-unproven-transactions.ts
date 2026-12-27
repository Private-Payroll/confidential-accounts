/** The installed ledger with its transactions read by a test's own reader, since a test's transactions carry no proof. */
import * as L from '@midnightntwrk/ledger-v9';
import type { ChainCall } from 'vaults-web-shared/hand-over.js';
import { transactionReadAndFinished } from 'vaults-web-shared/transaction-read-here.js';

/** The installed ledger whose `Transaction.deserialize` is `read`, handed the form the caller asked for. */
export const ledgerReading = (read: (form: string[], raw: Uint8Array) => unknown): typeof L => ({
  ...L,
  Transaction: new Proxy(L.Transaction, {
    get: (transactions, name) =>
      name === 'deserialize'
        ? (s: string, p: string, b: string, raw: Uint8Array) => read([s, p, b], raw)
        : Reflect.get(transactions, name)
  })
});

/** The ledger's markers, read from the words a reader passes; any other word is refused by name. */
const signatureMarker = (s: string): L.Signaturish['instance'] => {
  if (s === 'signature' || s === 'signature-erased') return s;
  throw new Error(`"${s}" is no signature marker`);
};
const proofMarker = (p: string): L.Proofish['instance'] => {
  if (p === 'proof' || p === 'pre-proof' || p === 'no-proof') return p;
  throw new Error(`"${p}" is no proof marker`);
};
const bindingMarker = (b: string): L.Bindingish['instance'] => {
  if (b === 'binding' || b === 'pre-binding' || b === 'no-binding') return b;
  throw new Error(`"${b}" is no binding marker`);
};

/** The ledger, but a finished transaction the device reads as proven is read as the unproven one: nothing here proves. */
export const unprovenWhereProven = ledgerReading(([s, p, b], raw) => {
  try {
    return L.Transaction.deserialize(signatureMarker(s ?? ''), proofMarker(p ?? ''), bindingMarker(b ?? ''), raw);
  } catch {
    const read = proofMarker(p ?? '');
    return L.Transaction.deserialize(
      signatureMarker(s ?? ''),
      read === 'proof' ? 'pre-proof' : read,
      bindingMarker(b ?? ''),
      raw
    );
  }
});

/** A test's transaction read in the `pre-proof` form, whatever form was asked for. */
export const readUnproven = (raw: Uint8Array) => L.Transaction.deserialize('signature', 'pre-proof', 'binding', raw);

/** The steps into and out of a vault, whose very bytes the device keeps, reach the send finished; any other only proven. */
const FINISHED: readonly ChainCall['kind'][] = ['payout', 'merge', 'deposit', 'public-deposit'];
export const arrivesFinished = (kind: ChainCall['kind']): boolean => FINISHED.includes(kind);

/** A device's reader of a transaction built here, which carries no proof: the product's own reader, reading it unproven. */
export const readsUnproven = {
  readTransaction: async (asked: { readonly transaction: string; readonly finish?: true }) =>
    transactionReadAndFinished({ ledger: unprovenWhereProven }, asked)
};
