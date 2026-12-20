/** The installed ledger with its transactions read by a test's own reader, since a test's transactions carry no proof. */
import * as L from '@midnightntwrk/ledger-v9';
import { readTransaction } from 'vaults-web-shared/vault-builder.js';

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

/** A test's transaction read in the `pre-proof` form, whatever form was asked for. */
export const readUnproven = (raw: Uint8Array) => L.Transaction.deserialize('signature', 'pre-proof', 'binding', raw);

/** A device's reader of a transaction built here, which carries no proof: the product's own reader, reading it unproven. */
export const readsUnproven = {
  readTransaction: async ({ transaction }: { transaction: string }) =>
    readTransaction(
      {
        ledger: {
          Transaction: {
            deserialize: (s: L.Signaturish['instance'], _p: string, b: L.Bindingish['instance'], raw: Uint8Array) =>
              L.Transaction.deserialize(s, 'pre-proof', b, raw)
          },
          entryPointHash: L.entryPointHash
        }
      },
      Buffer.from(transaction, 'base64')
    )
};
