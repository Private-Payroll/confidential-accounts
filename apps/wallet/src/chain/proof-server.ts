/** A payment proved by a proof server at an address, over Midnight.js's own client for one. */
import { parseContractKeyLocation } from '@midnightntwrk/compact-js/effect/ContractKeyLocation';
import type { ProvingProvider } from '@midnightntwrk/ledger-v9';
import { httpClientProvingProvider } from '@midnightntwrk/midnight-js-http-client-proof-provider';
import {
  createLedger9ProofProvider,
  type ProofProvider,
  type ZKConfig,
  ZKConfigRegistry,
  zkConfigToProvingKeyMaterial
} from '@midnightntwrk/midnight-js-types';
import { ProofServerError } from '@midnightntwrk/midnight-js-types/errors';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';
import { PAYMENTS } from 'vaults-core/midnight/remote-prover.js';
import { ProofServerFailed, ServerNotAsked } from 'vaults-web-shared/proof-server-failed.js';

import { describeFailure } from '../lib/failure-text.js';

/** The longest a server may take over one payment, every request of it together: under a worker's own ten minutes. */
export const SERVER_PROVES_WITHIN_MS = 8 * 60_000;
/** How long a server may take to say which version it is. */
const VERSION_WITHIN_MS = 10_000;

/** The network's own two proofs a private payment carries; a server holds their keys itself. */
const A_COINS_PROOFS: readonly string[] = ['midnight/zswap/spend', 'midnight/zswap/output'];

const CIRCUITS_OF_A_PAYMENT: ReadonlySet<string> = new Set([...PAYMENTS].flatMap(([pays, calls]) => [pays, ...calls]));

/** A proof asked for that is no part of a payment, refused before anything is sent. */
class NotAPaymentsProof extends Error {
  constructor(keyLocation: string) {
    super(`"${keyLocation}" is no part of a payment out of a vault, so nothing of it was sent to be proved.`);
    this.name = 'NotAPaymentsProof';
  }
}

/** The registry Midnight.js reads keys from, answering out of the wallet's own checked files and for a payment alone. */
class KeysOfPayments extends ZKConfigRegistry {
  constructor(private readonly own: ZKConfigRegistry) {
    super([]);
  }
  override async resolveKeyLocation(keyLocation: string): Promise<ZKConfig<string> | undefined> {
    if (A_COINS_PROOFS.includes(keyLocation)) return undefined;
    const circuitId = parseContractKeyLocation(keyLocation)?.circuitId;
    if (circuitId === undefined || !CIRCUITS_OF_A_PAYMENT.has(circuitId)) throw new NotAPaymentsProof(keyLocation);
    const files = await this.own.resolveKeyLocation(keyLocation);
    if (files === undefined) throw new NotAPaymentsProof(keyLocation);
    return files;
  }
}

/** Where a proof server's requests take their keys: the wallet's own files, for the circuits that pay and nothing else. */
export const keysOfPayments = (own: ZKConfigRegistry): ZKConfigRegistry => new KeysOfPayments(own);

/**
 * What this device keeps doing when a server proves the payment: it supplies the keys, and it runs each circuit's
 * check, whose result goes into the transaction.
 */
interface FromThisDevice {
  readonly keys: ZKConfigRegistry;
  readonly check: ProvingProvider['check'];
}

/** Keys already fetched, for one request, so that the request's time limit does not include fetching them. */
class KeysInHand extends ZKConfigRegistry {
  constructor(private readonly inHand: ZKConfig<string> | undefined) {
    super([]);
  }
  override async resolveKeyLocation(): Promise<ZKConfig<string> | undefined> {
    return this.inHand;
  }
}

/** The ledgers this wallet proves for, as Midnight.js names them. */
const { supportedEras: ERAS } = createLedger9ProofProvider({
  check: async () => [],
  prove: async () => new Uint8Array(0),
  lookupKey: async () => undefined
});

/**
 * What happened to one transaction at a server. The first failure is kept as it was thrown, because the ledger passes
 * errors on only as text.
 */
interface AtTheServer {
  failed?: { readonly error: unknown };
  asked: number;
  answered: number;
}

/**
 * The proof server at `at`, asked for every proof of one transaction within one time limit. No request starts once that
 * time is up or anything failed, none is given more than what is left, and the wait ends whether or not Midnight.js does.
 * @throws ProofServerFailed from `proveTx` when the server gave no proof, its own error the cause.
 */
export const proofServerAt = (
  at: string,
  { keys, check }: FromThisDevice,
  { withinMs = SERVER_PROVES_WITHIN_MS }: { withinMs?: number } = {}
): ProofProvider => {
  const askedFor = (its: AtTheServer, left: () => number): ProvingProvider => {
    const refuseOnceOver = (): void => {
      if (left() <= 0 || its.failed !== undefined) throw new Error('nothing more is asked of this server');
    };
    const kept =
      <A extends readonly unknown[], T>(ask: (...a: A) => Promise<T>) =>
      async (...a: A): Promise<T> => {
        refuseOnceOver();
        try {
          return await ask(...a);
        } catch (error) {
          its.failed ??= { error };
          throw error;
        }
      };
    return {
      check: kept(check),
      prove: kept(async (preimage: Uint8Array, keyLocation: string, binding?: bigint) => {
        const inHand = new KeysInHand(await keys.resolveKeyLocation(keyLocation));
        refuseOnceOver();
        its.asked += 1;
        const proof = await httpClientProvingProvider(at, inHand).prove(preimage, keyLocation, binding, left());
        its.answered += 1;
        return proof;
      }),
      lookupKey: kept(async (keyLocation: string) => {
        const found = await keys.resolveKeyLocation(keyLocation);
        return found === undefined ? undefined : zkConfigToProvingKeyMaterial(found);
      })
    };
  };
  return {
    supportedEras: ERAS,
    async proveTx(unprovenTx) {
      const ends = Date.now() + withinMs;
      const its: AtTheServer = { asked: 0, answered: 0 };
      const late = () => new ProofServerFailed(its.asked === 0 ? 'not-sent' : 'no-proof');
      const proving = createLedger9ProofProvider(askedFor(its, () => ends - Date.now())).proveTx(unprovenTx);
      try {
        return await withinItsTime(proving, withinMs, () => {
          throw late();
        });
      } catch (e) {
        if (e instanceof ProofServerFailed) throw e;
        if (Date.now() >= ends) throw late();
        const error = its.failed === undefined ? e : its.failed.error;
        if (error instanceof ProofServerError)
          throw new ProofServerFailed(error.status === undefined ? 'no-proof' : 'answered-otherwise', { cause: error });
        /* The ledger could not read what the server answered; anything else is this device's own. */
        if (its.failed === undefined && its.answered > 0)
          throw new ProofServerFailed('answered-otherwise', { cause: error });
        /* This device's own. Before the first request, the server holds nothing, and is asked nothing from here on. */
        its.failed ??= { error };
        if (its.asked === 0) throw new ServerNotAsked(describeFailure(error));
        throw error;
      }
    }
  };
};

const VERSION = /^(\d+)\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u;

/** Where `at` says its version: under the address's own path, as Midnight.js asks it for a proof. */
const versionAt = (at: string): URL => {
  const url = new URL(at);
  url.pathname = `${url.pathname.replace(/\/$/u, '')}/version`;
  return url;
};

/**
 * Why nothing at `at` answers as a proof server of the ledger this wallet proves for, or null when it does. It says no more:
 * not whose server it is, nor that its proofs are good.
 */
export async function proofServerAnswers(at: string, signal: AbortSignal): Promise<string | null> {
  try {
    const answer = await fetch(versionAt(at), {
      signal: AbortSignal.any([signal, AbortSignal.timeout(VERSION_WITHIN_MS)]),
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer'
    });
    if (!answer.ok) return `it answered ${answer.status}`;
    const major = VERSION.exec((await answer.text()).trim())?.[1];
    if (major === undefined) return 'what answers there is not a proof server';
    return ERAS.some((era) => era === `v${major}`) ? null : `it proves for ledger ${major}`;
  } catch (e) {
    signal.throwIfAborted();
    return messageOf(e);
  }
}
