/** Where this browser keeps what this signer sent and has not seen land: sealed records in its own IndexedDB, which the
 * store cannot read. Each change reads and writes in one transaction, so two tabs never keep two records in one place. */
import {
  type InFlightOpener,
  type InFlightRecords,
  type SealedInFlight,
  sealedOnThisDevice
} from './in-flight-on-this-device.js';
import type { OneOffRaisedHere, OneOffsRaised } from './one-off-under-way.js';
import type { DepositInFlight, DepositsInFlight } from './private-deposit-in-flight.js';
import type { PublicDepositsInFlight, PublicDepositsKept } from './public-deposits-in-flight.js';
import type { ChargeInFlight, ChargesInFlight } from './run-charged-here.js';
import type { VaultMadeHere, VaultsMadeHere } from './vault-made-here.js';
import type { PaymentInFlight, PaymentsInFlight } from './vault-payment-in-flight.js';

/** The sealed records in IndexedDB, each change one transaction. */
export function browserInFlightRecords(factory: IDBFactory = indexedDB): InFlightRecords {
  const STORE = 'sealed';
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open('vault-operations-in-flight', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () =>
        reject(
          new Error(
            'this browser would not open its record of deposits, payments, charges and vaults on their way, ' +
              'so nothing was sent and no money moved. Check that this browser lets this site store data (a private window ' +
              'may not), then try again.',
            { cause: req.error }
          )
        );
    });
  /** One read, then at most one write, inside one transaction. */
  const step = async <T>(
    slot: string,
    decide: (there: SealedInFlight | null) => { write?: SealedInFlight | 'delete'; answer: T }
  ): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        let answer: T;
        const read: IDBRequest<SealedInFlight | undefined> = store.get(slot);
        read.onsuccess = () => {
          const decided = decide(read.result ?? null);
          answer = decided.answer;
          if (decided.write === 'delete') store.delete(slot);
          else if (decided.write !== undefined) store.put({ ...decided.write }, slot);
        };
        tx.oncomplete = () => resolve(answer);
        const failed = () =>
          reject(
            new Error(
              'this browser could not read or keep its record of a deposit, a payment, a charge or a vault on ' +
                'its way, so nothing was sent and no money moved. Check that this browser lets this site store data (a ' +
                'private window may not), then try again.',
              { cause: tx.error }
            )
          );
        tx.onerror = failed;
        tx.onabort = failed;
      });
    } finally {
      db.close();
    }
  };
  return {
    get: (slot) => step(slot, (there) => ({ answer: there })),
    add: (slot, record) =>
      step(slot, (there) => (there === null ? { write: record, answer: true } : { answer: false })),
    replace: (slot, claim, record) =>
      step(slot, (there) => (there?.claim === claim ? { write: record, answer: true } : { answer: false })),
    remove: async (slot, claim) => {
      await step(slot, (there) =>
        there?.claim === claim ? { write: 'delete' as const, answer: undefined } : { answer: undefined }
      );
    }
  };
}

/** A deposit this signer sent from this browser and has not yet seen land, sealed under their own key. */
export const browserDepositsInFlight = (me: InFlightOpener, factory: IDBFactory = indexedDB): DepositsInFlight =>
  sealedOnThisDevice<DepositInFlight>(browserInFlightRecords(factory), me, 'deposit');

/** Every public deposit this signer may have sent from this browser and has not yet seen end, sealed under their own key. */
export const browserPublicDepositsInFlight = (
  me: InFlightOpener,
  factory: IDBFactory = indexedDB
): PublicDepositsInFlight =>
  sealedOnThisDevice<PublicDepositsKept>(browserInFlightRecords(factory), me, 'public-deposit');

/** A payment this signer sent from this browser and has not yet seen land, sealed under their own key. */
export const browserPaymentsInFlight = (me: InFlightOpener, factory: IDBFactory = indexedDB): PaymentsInFlight =>
  sealedOnThisDevice<PaymentInFlight>(browserInFlightRecords(factory), me, 'payment');

/** A charge of a run to its vault's period this signer sent from this browser and has not yet seen land, sealed under their own key. */
export const browserChargesInFlight = (me: InFlightOpener, factory: IDBFactory = indexedDB): ChargesInFlight =>
  sealedOnThisDevice<ChargeInFlight>(browserInFlightRecords(factory), me, 'charge');

/** Which proposal this signer raised each one-off payment as from this browser, sealed under their own key. */
export const browserOneOffsRaised = (me: InFlightOpener, factory: IDBFactory = indexedDB): OneOffsRaised =>
  sealedOnThisDevice<OneOffRaisedHere>(browserInFlightRecords(factory), me, 'one-off');

/** The vault this signer last made from this browser for each company, until the chain shows the company adopting it. */
export const browserVaultsMade = (me: InFlightOpener, factory: IDBFactory = indexedDB): VaultsMadeHere =>
  sealedOnThisDevice<VaultMadeHere>(browserInFlightRecords(factory), me, 'vault-made');
