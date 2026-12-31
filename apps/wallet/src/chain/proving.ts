import type { ProvingProvider } from '@midnightntwrk/ledger-v9';
import { CostModel, Transaction } from '@midnightntwrk/ledger-v9';
import { createLedger9ProofProvider } from '@midnightntwrk/midnight-js-types';
import type {
  AnyVersionUnboundTransaction,
  AnyVersionUnprovenTransaction,
  VersionedProvingService
} from '@midnightntwrk/wallet-sdk/capabilities/proving';
import type { KeyMaterialProvider } from '@midnightntwrk/zkir-v2';
import { PROOF_CEILING_MS } from 'vaults-web-shared/proof-ceiling.js';
import { type Provable, provedTransaction } from 'vaults-web-shared/vault-proof-workers.js';

import { describeFailure } from '../lib/failure-text.js';
import { walletKeyMaterial } from './key-material.js';

/*
 * The wallet's prover: each proof in a web worker of its own (proving-worker.ts), with key files read by the thread that
 * owns the workers and moved, never copied, to the one that asked, so a key leaves memory with its proof.
 */

type FromWorker =
  | { readonly op: 'ready' }
  | { readonly op: 'lookupKey'; readonly askId: number; readonly keyLocation: string }
  | { readonly op: 'getParams'; readonly askId: number; readonly k: number }
  | { readonly op: 'result'; readonly value: unknown }
  | { readonly op: 'failure'; readonly error: string };

/** What a proving worker needs of a `Worker`, so the keeping can be driven in a test with none. */
export interface ProvingWorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: { data: FromWorker }) => void): void;
  addEventListener(type: 'error', listener: (event: { message?: string }) => void): void;
  terminate(): void;
}

/** A proof starting or ending, for a screen that says the wallet is at work. Reported as it happens and never from a clock. */
export interface ProofEvent {
  readonly op: 'prove' | 'check';
  readonly at: 'start' | 'end';
}

/** How long a worker with nothing to do is kept: it has read its circuit's key, which costs seconds, and holds memory while it lives. */
export const KEPT_IDLE_MS = 2 * 60_000;

/** The buffers a key-material answer is moved in rather than copied, once each; the provider keeps none of what it hands out. */
export const buffersOf = (value: unknown): ArrayBuffer[] => {
  const parts =
    value instanceof Uint8Array
      ? [value]
      : value !== null && typeof value === 'object'
        ? Object.values(value).filter((v): v is Uint8Array => v instanceof Uint8Array)
        : [];
  return [...new Set(parts.map((p) => p.buffer).filter((b): b is ArrayBuffer => b instanceof ArrayBuffer))];
};

interface Job {
  readonly op: 'prove' | 'check';
  readonly keyLocation: string;
  readonly preimage: Uint8Array;
  readonly overwriteBindingInput?: bigint;
  readonly km: KeyMaterialProvider;
  readonly resolve: (value: unknown) => void;
  readonly reject: (e: Error) => void;
}

/**
 * The workers proofs run in: one idle worker is kept per circuit, so its next proof does not read the key again, and proofs
 * asked together each get their own. A worker that failed, was lost or ran past the ceiling is never kept.
 */
export function keptProvers(
  spawn: () => ProvingWorkerLike,
  idleMs: number = KEPT_IDLE_MS
): {
  run(
    op: 'prove' | 'check',
    keyLocation: string,
    preimage: Uint8Array,
    km: KeyMaterialProvider,
    overwriteBindingInput?: bigint
  ): Promise<unknown>;
  /** Lets every idle worker go. A proof in flight finishes and is not kept. */
  stop(): void;
  readonly idle: number;
} {
  interface Kept {
    readonly worker: ProvingWorkerLike;
    ready: boolean;
    job: Job | null;
    letGo: ReturnType<typeof setTimeout> | null;
    /* A worker that reported an error is never handed another proof. */
    dead: boolean;
  }
  const idle = new Map<string, Kept>();
  let stopped = false;

  const post = (kept: Kept): void => {
    const job = kept.job;
    if (job === null || !kept.ready) return;
    kept.worker.postMessage({
      op: job.op,
      keyLocation: job.keyLocation,
      preimage: job.preimage,
      overwriteBindingInput: job.overwriteBindingInput
    });
  };

  const make = (): Kept => {
    const kept: Kept = { worker: spawn(), ready: false, job: null, letGo: null, dead: false };
    kept.worker.addEventListener('error', (event) => {
      const job = kept.job;
      kept.job = null;
      kept.dead = true;
      kept.worker.terminate();
      job?.reject(new Error(event.message || 'the proving worker failed to load: a bundling fault, not a proving one'));
    });
    kept.worker.addEventListener('message', ({ data }) => {
      const job = kept.job;
      switch (data.op) {
        case 'ready':
          /* The handshake: only now is the work order posted, and only once per worker. */
          kept.ready = true;
          post(kept);
          return;
        case 'lookupKey':
          if (job === null) return;
          job.km
            .lookupKey(data.keyLocation)
            .then((value) =>
              kept.worker.postMessage({ op: 'answer', askId: data.askId, ok: true, value }, buffersOf(value))
            )
            .catch((e: unknown) =>
              kept.worker.postMessage({ op: 'answer', askId: data.askId, ok: false, error: describeFailure(e) })
            );
          return;
        case 'getParams':
          if (job === null) return;
          job.km
            .getParams(data.k)
            .then((value) =>
              kept.worker.postMessage({ op: 'answer', askId: data.askId, ok: true, value }, buffersOf(value))
            )
            .catch((e: unknown) =>
              kept.worker.postMessage({ op: 'answer', askId: data.askId, ok: false, error: describeFailure(e) })
            );
          return;
        case 'result':
          kept.job = null;
          job?.resolve(data.value);
          return;
        case 'failure':
          /* Not kept: a worker whose proof failed may not be fit for the next one. */
          kept.job = null;
          kept.dead = true;
          kept.worker.terminate();
          job?.reject(new Error(data.error));
      }
    });
    return kept;
  };

  const keep = (keyLocation: string, kept: Kept): void => {
    if (stopped || kept.dead || idle.has(keyLocation)) {
      kept.worker.terminate();
      return;
    }
    kept.letGo = setTimeout(() => {
      if (idle.get(keyLocation) !== kept) return;
      idle.delete(keyLocation);
      kept.worker.terminate();
    }, idleMs);
    idle.set(keyLocation, kept);
  };

  return {
    run: (op, keyLocation, preimage, km, overwriteBindingInput) =>
      new Promise<unknown>((resolve, reject) => {
        const waiting = idle.get(keyLocation);
        if (waiting !== undefined) {
          idle.delete(keyLocation);
          if (waiting.letGo !== null) clearTimeout(waiting.letGo);
          waiting.letGo = null;
        }
        const kept = waiting !== undefined && !waiting.dead ? waiting : make();
        let settled = false;
        const ceiling = setTimeout(() => {
          if (settled) return;
          settled = true;
          kept.job = null;
          kept.dead = true;
          kept.worker.terminate();
          reject(
            new Error(
              `the ${op} did not finish within ${PROOF_CEILING_MS / 60_000} minutes, the SDK's own ceiling for a single proof`
            )
          );
        }, PROOF_CEILING_MS);
        kept.job = {
          op,
          keyLocation,
          preimage,
          overwriteBindingInput,
          km,
          resolve: (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(ceiling);
            keep(keyLocation, kept);
            resolve(value);
          },
          reject: (e) => {
            if (settled) return;
            settled = true;
            clearTimeout(ceiling);
            reject(e);
          }
        };
        post(kept);
      }),
    stop: () => {
      stopped = true;
      for (const kept of idle.values()) {
        if (kept.letGo !== null) clearTimeout(kept.letGo);
        kept.worker.terminate();
      }
      idle.clear();
    },
    get idle() {
      return idle.size;
    }
  };
}

/** The workers this wallet's proofs run in, for as long as the page is open. */
let provers: ReturnType<typeof keptProvers> | null = null;
const theProvers = (): ReturnType<typeof keptProvers> => {
  provers ??= keptProvers(() => new Worker(new URL('./proving-worker.ts', import.meta.url), { type: 'module' }));
  return provers;
};

/** Where the proofs run and who hears of each one. */
export interface BrowserProvingOptions {
  /** Each proof starting and ending, as it happens. */
  readonly onProof?: (event: ProofEvent) => void;
  /** Where the proofs run. The wallet's own kept workers when absent. */
  readonly provers?: ReturnType<typeof keptProvers>;
}

/**
 * The provider the ledger calls back into, one proof at a time: each runs in a worker kept for its key's location, with keys
 * read from `keyMaterialProvider`, the wallet's own checked ones when none is named.
 */
export function browserProvingProvider(
  keyMaterialProvider?: KeyMaterialProvider,
  options: BrowserProvingOptions = {}
): ProvingProvider {
  const km = keyMaterialProvider ?? walletKeyMaterial();
  const workers = options.provers ?? theProvers();

  const callWorker = (
    op: 'prove' | 'check',
    keyLocation: string,
    preimage: Uint8Array,
    overwriteBindingInput?: bigint
  ): Promise<unknown> => {
    options.onProof?.({ op, at: 'start' });
    const said = (): void => options.onProof?.({ op, at: 'end' });
    return workers.run(op, keyLocation, preimage, km, overwriteBindingInput).then(
      (value) => {
        said();
        return value;
      },
      (e: unknown) => {
        said();
        throw e;
      }
    );
  };

  return {
    check: async (preimage, keyLocation) => {
      const checked = await callWorker('check', keyLocation, preimage);
      if (!Array.isArray(checked)) throw new Error('the proving worker answered a check with something else.');
      return checked;
    },
    prove: async (preimage, keyLocation, overwriteBindingInput) => {
      const proof = await callWorker('prove', keyLocation, preimage, overwriteBindingInput);
      if (!(proof instanceof Uint8Array)) throw new Error('the proving worker answered a proof with something else.');
      return proof;
    },
    /* Key material is read on this side, as the SDK's own provider reads it. */
    lookupKey: (keyLocation) => km.lookupKey(keyLocation)
  };
}

/** What the wallet's contract builders prove with: Midnight.js's own proof provider over `browserProvingProvider`. */
export function builderProving(
  keyMaterialProvider?: KeyMaterialProvider,
  options: BrowserProvingOptions = {}
): (unproven: Provable) => Promise<{ serialize(): Uint8Array }> {
  const prover = createLedger9ProofProvider(browserProvingProvider(keyMaterialProvider, options));
  return (unproven) => provedTransaction(prover, unproven);
}

/** The wallet SDK's proving service for this wallet: a ledger-v9 transaction is proved here, any other is refused before a proof. */
export function makeBrowserProvingService(
  keyMaterialProvider?: KeyMaterialProvider,
  options: BrowserProvingOptions = {}
): VersionedProvingService<AnyVersionUnboundTransaction, AnyVersionUnprovenTransaction> {
  const provider = browserProvingProvider(keyMaterialProvider, options);
  return {
    prove: async (transaction) => {
      if (!(transaction instanceof Transaction)) {
        throw new Error(
          'this transaction was built for an earlier ledger than the one this wallet proves for, ' +
            'so nothing was proved and nothing was sent.'
        );
      }
      return transaction.prove(provider, CostModel.initialCostModel());
    }
  };
}
