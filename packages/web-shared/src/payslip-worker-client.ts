/** The page's side of the payslip reader: it asks its worker which of the payments opened on this device the company's
 * account records as made, at the indexer the payee's wallet named, and asks our service nothing. */
import type { WalletIndexer } from 'midnight-identity/profile/unlock';
import type { Hex } from 'vaults-core/core/crypto.js';

import { saysKind, startedWorker } from './started-worker.js';

/** One payment as the payee's device knows it: the address its wallet confirmed, the slip's token and amount as decimal
 * text, and the payee's own nonce and blinding. */
export interface PayslipPayment {
  paidTo: string;
  token: Hex;
  amount: string;
  nonce: Hex;
  blinding: Hex;
}

export interface PayslipAsk {
  id: number;
  indexer: WalletIndexer;
  company: string;
  payments: PayslipPayment[];
}

/** `recorded` lines up with the payments asked about; `null` when any could not be worked out or read. */
export interface PayslipAnswer {
  id: number;
  recorded: boolean[] | null;
}

/** What the page asks the device's own reader. */
export interface ChainReader {
  recorded(indexer: WalletIndexer, company: string, payments: PayslipPayment[]): Promise<boolean[] | null>;
}

interface WorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

const isAnAnswer = (data: unknown): data is { readonly id: number; readonly recorded?: unknown } =>
  typeof data === 'object' && data !== null && 'id' in data && typeof data.id === 'number';

const isYesOrNoEach = (recorded: unknown): recorded is boolean[] =>
  Array.isArray(recorded) && recorded.every((r) => typeof r === 'boolean');

/** A reader over a started worker. Every answer that is not a well-formed list reads as `null`. */
export function readerOver(worker: WorkerLike): ChainReader {
  let next = 1;
  const waiting = new Map<number, (recorded: boolean[] | null) => void>();
  worker.addEventListener('message', ({ data }) => {
    if (!isAnAnswer(data)) return;
    const answered = waiting.get(data.id);
    waiting.delete(data.id);
    answered?.(isYesOrNoEach(data.recorded) ? data.recorded : null);
  });
  return {
    recorded: (indexer, company, payments) => {
      const id = next;
      next += 1;
      const answered = new Promise<boolean[] | null>((resolve) => waiting.set(id, resolve));
      worker.postMessage({ id, indexer, company, payments } satisfies PayslipAsk);
      return answered.then((r) => (r !== null && r.length === payments.length ? r : null));
    }
  };
}

/** How long a read may take before the page says it cannot tell. */
const READ_WAIT_MS = 60_000;

let started: Promise<ChainReader> | null = null;

/** The reader this page uses, started at the first ask and kept; one that does not start, stops or is late answers `null`. */
export function payslipReader(): ChainReader {
  return {
    recorded: async (indexer, company, payments) => {
      try {
        started ??= startPayslipReader();
        const reader = await started;
        return await Promise.race([
          reader.recorded(indexer, company, payments),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), READ_WAIT_MS))
        ]);
      } catch {
        started = null;
        return null;
      }
    }
  };
}

async function startPayslipReader(): Promise<ChainReader> {
  const worker = new Worker(new URL('./payslip-worker-entry.js', import.meta.url), {
    type: 'module',
    name: 'payslip-reader'
  });
  const reader = readerOver(worker);
  await startedWorker(worker, {
    isReady: saysKind('payslip-reader-ready'),
    startsWithinMs: 30_000,
    heard: () => {
      /* The reader hears each answer itself. */
    },
    failed: () => {
      /* The next read starts another. */
      started = null;
      return new Error('the payslip reader stopped or did not start.');
    }
  }).ready;
  return reader;
}
