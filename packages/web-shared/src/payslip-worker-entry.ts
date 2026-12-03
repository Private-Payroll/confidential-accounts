/**
 * The thread a payee's device reads its company's contract on, where the WebAssembly reader and decoder may load. It
 * reads only from the indexer the payee's wallet named, and only the contract's address goes to it.
 */
import { asContractAddress } from '@midnight-ntwrk/midnight-js-types';
import { ensureBuffer } from 'midnight-identity/browser';
import { z } from 'zod';

import type { Hex } from '../../../src/core/crypto.js';
import { decodedState } from '../../../src/midnight/decoded-state.js';
import type { PayslipAnswer, PayslipAsk, PayslipPayment } from './payslip-worker-client.js';
import { type IndexerEndpoints, publicDataProviderFor } from './public-data.js';
import { type ContractStateSource, type ReadLedger, recordedAt } from './recorded-payments.js';

/** What the answer is read with. Injectable so it can be driven without a Worker or a network. */
export interface PayslipReaderDeps {
  sourceFor(indexer: IndexerEndpoints): Promise<ContractStateSource>;
  readLedger(): Promise<ReadLedger>;
  /** The value the account records when this payment is made. */
  movementOf(payment: PayslipPayment): Promise<Hex>;
}

/* One reader per indexer for the life of the thread, rather than one per question. */
const readers = new Map<string, Promise<ContractStateSource>>();
/** What the worker reads with on a device: the indexer the wallet named, the contract's decoder, the contracts' circuits. */
const realDeps: PayslipReaderDeps = {
  sourceFor: (indexer) => {
    const which = `${indexer.indexerUri} ${indexer.indexerWsUri}`;
    let reader = readers.get(which);
    if (reader === undefined) {
      /* The provider answers a state as bytes with the era that wrote them; the contract's decoder reads it decoded. */
      reader = publicDataProviderFor(indexer).then((p): ContractStateSource => ({
        queryContractState: async (address) => {
          const read = await p.queryContractState(asContractAddress(address));
          if (read === null) return null;
          const { ContractState } = await import('@midnight-ntwrk/compact-runtime');
          return decodedState(read.contractState, ContractState);
        }
      }));
      reader.catch(() => readers.delete(which));
      readers.set(which, reader);
    }
    return reader;
  },
  readLedger: async () => (await import('../../../contracts/managed/contract/index.js')).ledger,
  movementOf: async (payment) => {
    const { contractCircuits, movementOfPayslip } = await import('./payslip-movement.js');
    return movementOfPayslip(await contractCircuits(), payment);
  }
};

/**
 * One answer for one ask; a failure of any kind answers `null`, never "not recorded". Puts a `Buffer` where the contract
 * runtime looks for one first, since a browser's worker has none.
 */
export const answerPayslipAsk = async (deps: PayslipReaderDeps, ask: PayslipAsk): Promise<PayslipAnswer> => {
  ensureBuffer();
  try {
    const movements: Hex[] = [];
    for (const payment of ask.payments) movements.push(await deps.movementOf(payment));
    const source = await deps.sourceFor(ask.indexer);
    const recorded = await recordedAt(source, await deps.readLedger(), ask.company, movements);
    return { id: ask.id, recorded };
  } catch {
    return { id: ask.id, recorded: null };
  }
};

/** A schema of exactly `T`: what it reads is a `T`, and every `T` reads, so neither has a field the other lacks. */
const exactly =
  <T>() =>
  <S extends z.ZodType<T>>(schema: S & (T extends z.output<S> ? unknown : never)): S =>
    schema;

/** An ask as the page posts it, read as `PayslipAsk` declares it. */
const PAYSLIP_ASK = exactly<PayslipAsk>()(
  z.object({
    id: z.number(),
    indexer: z.object({ indexerUri: z.string(), indexerWsUri: z.string() }),
    company: z.string(),
    payments: z.array(
      z.object({ paidTo: z.string(), token: z.string(), amount: z.string(), nonce: z.string(), blinding: z.string() })
    )
  })
);

/** The thread a payslip reader answers on: it hears each message and posts each answer. */
export interface PayslipScope {
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  postMessage(m: unknown): void;
}

/** Starts answering every message `scope` hears that carries an ask's id; one that is not a whole ask answers `null`. */
export const startPayslipWorker = (scope: PayslipScope, deps: PayslipReaderDeps = realDeps): void => {
  scope.addEventListener('message', (event) => {
    const { data } = event;
    if (typeof data !== 'object' || data === null || !('id' in data) || typeof data.id !== 'number') return;
    const ask = PAYSLIP_ASK.safeParse(data);
    const id = data.id;
    void (ask.success ? answerPayslipAsk(deps, ask.data) : Promise.resolve({ id, recorded: null })).then((answer) =>
      scope.postMessage(answer)
    );
  });
  scope.postMessage({ kind: 'payslip-reader-ready' });
};

if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof self.window === 'undefined') {
  startPayslipWorker(self);
}
