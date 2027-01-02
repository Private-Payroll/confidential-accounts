/** Lace, through its connector: this page builds a conversion with the converter's library, and Lace proves, pays and sends it. */
import { type ConnectedAPI, ErrorCodes, type InitialAPI } from '@midnightntwrk/dapp-connector-api';
import {
  dappConnectorNetwork,
  dappConnectorProofProvider,
  dappConnectorWalletProviders
} from '@midnightntwrk/midnight-js-dapp-connector-proof-provider';
import { FetchZkConfigProvider } from '@midnightntwrk/midnight-js-fetch-zk-config-provider';
import { indexerPublicDataProvider } from '@midnightntwrk/midnight-js-indexer-public-data-provider';
import { CostModel } from '@midnightntwrk/midnight-js-protocol/v9';
import type { PublicDataProvider, ZKConfigProvider } from '@midnightntwrk/midnight-js-types';
import { ZkArtifactIntegrityError } from '@midnightntwrk/midnight-js-utils';
import { ensureBuffer } from 'midnight-identity/browser';
import { NETWORK } from 'midnight-identity/network';
import {
  ConverterError,
  converterOn,
  type ConverterProviders,
  type ConverterRequest,
  landed,
  OpenRequests,
  redeemRequest,
  send,
  wrapRequest
} from 'native-token-converter';
import { NIGHT } from 'vaults-core/core/assets.js';
import { newestBlockNamed } from 'vaults-core/midnight/account-presence.js';
import { canNoLongerLand, INTENT_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';

import { tokenIn } from '../address.js';
import { askToBeKept, KIND, lastTried, type Place, requestsAt } from '../kept.js';
import { endOf, notBegun } from './end-of.js';
import { laceIn } from './lace-here.js';
import type {
  Asked,
  Connected,
  ConnectStop,
  Conversion,
  ConversionEnd,
  Holdings,
  Next,
  PageStop,
  PageWallet,
  Running,
  SideHeld,
  Wanted
} from './wallet.js';

type Circuit = 'wrap' | 'redeem';
type Keys = ZKConfigProvider<Circuit>;
type Indexer = PublicDataProvider;

/** What this page reads besides the wallet. A test replaces these. */
export interface LaceDoors {
  readonly connector: () => InitialAPI | null;
  readonly indexer: (at: { readonly queryURL: string; readonly subscriptionURL: string }) => Indexer;
  /** The newest block that the indexer at `queryURL` shows, its time in epoch ms, or null where it names none. */
  readonly newestBlock: (queryURL: string) => Promise<{ readonly time: number } | null>;
  readonly keys: () => Keys;
  readonly now: () => number;
}

/** The converter's keys as this page serves them at `origin`, each checked against the manifest that the library pins. */
export const converterKeysAt = (origin: string, fetchFunc: typeof fetch = (...given) => fetch(...given)): Keys =>
  new FetchZkConfigProvider<Circuit>(new URL('/keys/converter/', origin).href, {
    expectedManifestHash: converterOn(NETWORK).manifestHash,
    fetchFunc
  });

const LIVE: LaceDoors = {
  connector: () => laceIn().lace,
  indexer: ({ queryURL, subscriptionURL }) => indexerPublicDataProvider({ queryURL, subscriptionURL }),
  newestBlock: (queryURL) => newestBlockNamed(queryURL),
  keys: () => converterKeysAt(window.location.origin),
  now: () => Date.now()
};

/** How this page's payments are built. Each transaction expires after the one lifetime that `#mayGiveUp` counts on. */
const CONFIG = { networkId: NETWORK, ttlSeconds: INTENT_LIFETIME_MS / 1000 } as const;

/**
 * The connector's error code in what Lace threw. That may not be an `Error`, or may come from another JavaScript realm.
 */
const codeOf = (thrown: unknown): unknown =>
  typeof thrown === 'object' && thrown !== null ? Reflect.get(thrown, 'code') : undefined;
const isRefusal = (thrown: unknown): boolean => {
  const code = codeOf(thrown);
  return code === ErrorCodes.Rejected || code === ErrorCodes.PermissionRejected;
};

/** A check this page makes before Lace is asked to pay has failed. */
class NotReady extends Error {
  override readonly name = 'NotReady';
  readonly why: PageStop | 'declined';

  constructor(why: PageStop | 'declined', options?: ErrorOptions) {
    super(`this conversion cannot be asked for: ${why}`, options);
    this.why = why;
  }
}

/**
 * Why Lace would not connect. Lace answers a wrong network with "invalid request", and nothing else this page asks gets
 * that answer.
 */
function whyNotConnected(thrown: unknown): ConnectStop {
  if (isRefusal(thrown)) return 'declined';
  const code = codeOf(thrown);
  if (code === ErrorCodes.InvalidRequest) return 'other-network';
  return code === ErrorCodes.Disconnected ? 'no-answer' : 'failed';
}

/** Whether the network can be read through this indexer, and has the converter on it. */
async function whyNotThere(indexer: Indexer): Promise<ConnectStop | null> {
  try {
    await indexer.queryLatestProtocolVersion();
    return (await indexer.queryContractState(converterOn(NETWORK).address)) === null ? 'no-converter-there' : null;
  } catch {
    /* Whatever stopped it, the person is told that the network could not be read. */
    return 'network-not-reached';
  }
}

/**
 * One side of the balances, as Lace gives it. If the call fails, or an amount in it cannot be read, the whole side
 * counts as not read.
 */
async function sideFrom(balances: Promise<Readonly<Record<string, bigint>>>): Promise<SideHeld> {
  try {
    const tokens = Object.entries(await balances).map(([key, amount]) => {
      const id = tokenIn(key);
      if (id === null || typeof amount !== 'bigint' || amount < 0n) throw new Error('not a balance');
      return { id, amount };
    });
    return { of: 'read', tokens };
  } catch {
    return { of: 'not-read' };
  }
}

async function holdingsOf(api: ConnectedAPI): Promise<Holdings> {
  const dustOf = async (): Promise<Holdings['dust']> => {
    const { balance } = await api.getDustBalance();
    return balance > 0n ? 'some' : 'none';
  };
  const [open, hidden, dust] = await Promise.all([
    sideFrom(api.getUnshieldedBalances()),
    sideFrom(api.getShieldedBalances()),
    dustOf().catch(() => {
      /* Only a hint on the form: Lace says itself where there is too little. */
      return 'not-told' as const;
    })
  ]);
  return { public: open, private: hidden, dust };
}

/**
 * Reads every key file of one circuit first, so that a missing or changed file is reported here. Once Lace proves, it
 * would not say which file was wrong.
 */
async function checkKeys(keys: Keys, circuit: Circuit): Promise<void> {
  try {
    await keys.get(circuit);
  } catch (cause) {
    throw new NotReady(cause instanceof ZkArtifactIntegrityError ? 'keys-changed' : 'keys-missing', { cause });
  }
}

/** Lace's own address on the side the tokens go to, as it gives it now. */
const ownAddress = async (api: ConnectedAPI, way: Conversion['way']): Promise<string> =>
  way === 'in'
    ? (await api.getShieldedAddresses()).shieldedAddress
    : (await api.getUnshieldedAddress()).unshieldedAddress;

/**
 * Refuses unless Lace is still on the account the request pays. Any other account would be paying for somebody else.
 * @throws NotReady
 */
async function checkAccount(api: ConnectedAPI, { kind, to }: ConverterRequest): Promise<void> {
  const own = await ownAddress(api, kind === 'wrap' ? 'in' : 'back').catch((cause: unknown) => {
    throw new NotReady('account-not-read', { cause });
  });
  if (own !== to) throw new NotReady('other-account');
}

/**
 * What the library needs to send one request through Lace. `stopped` gives the reason if this page itself stopped the
 * run.
 */
interface Ready {
  readonly providers: ConverterProviders;
  readonly stopped: () => NotReady | null;
}

/** Builds those providers. Each one tells the page how far the run has got. @throws NotReady */
async function providersOver(
  api: ConnectedAPI,
  { indexer, keys }: { readonly indexer: Indexer; readonly keys: Keys },
  request: ConverterRequest,
  { step }: Pick<Running, 'step'>
): Promise<Ready> {
  let stopped: NotReady | null = null;
  const [proof, { walletProvider, midnightProvider }] = await Promise.all([
    dappConnectorProofProvider(api, keys, CostModel.initialCostModel()),
    dappConnectorWalletProviders(api)
  ]).catch((cause: unknown) => {
    throw new NotReady(isRefusal(cause) ? 'declined' : 'not-connected', { cause });
  });
  const providers: ConverterProviders = {
    config: CONFIG,
    publicDataProvider: indexer,
    zkConfigProvider: keys,
    proofProvider: {
      supportedEras: proof.supportedEras,
      proveTx: async (tx, given) => {
        step('proving');
        const proven = await proof.proveTx(tx, given);
        /* A proof takes a minute, in which the person may have given this page another account. */
        await checkAccount(api, request).catch((e: unknown) => {
          stopped = e instanceof NotReady ? e : new NotReady('account-not-read', { cause: e });
          throw stopped;
        });
        return proven;
      }
    },
    walletProvider: {
      ...walletProvider,
      balanceTx: (tx, ttl) => {
        step('paying');
        return walletProvider.balanceTx(tx, ttl);
      }
    },
    midnightProvider: {
      ...midnightProvider,
      submitTx: async (tx) => {
        const id = await midnightProvider.submitTx(tx);
        step('waiting');
        return id;
      }
    }
  };
  return { providers, stopped: () => stopped };
}

const placeOf = ({ way, token }: Pick<Conversion, 'way' | 'token'>): Place => ({ wallet: 'lace', way, token });

/**
 * How a try that did not land is described. Apart from fixed codes, the only words shown are the library's own
 * sentence.
 */
async function endOfTry(e: ConverterError, store: OpenRequests, stopped: NotReady | null): Promise<ConversionEnd> {
  const itsWhy =
    e.walletCode === ErrorCodes.Rejected
      ? 'declined'
      : e.walletCode === ErrorCodes.InsufficientFunds
        ? 'not-enough'
        : null;
  const why = stopped?.why ?? itsWhy;
  const isOver = await store.closeIfUnpaid(e).catch(() => {
    /* What this browser could not write stays open, as a payment that may still arrive. */
    return false;
  });
  /* The request closes only when none of its tries can have been paid. Once closed, it can never be sent. */
  if (isOver) return endOf('not-sent', why ?? 'not-made', ['new']);
  const mayLand = e.sentBefore || e.stage === 'finished';
  const state = mayLand ? 'may-still-land' : 'not-known';
  /* The library would offer to send the same payment again. Lace is on another account now, so that is not offered. */
  if (stopped !== null) return endOf(state, why, ['look']);
  const isStillOpen = await store.stillOpen().then(
    (open) => open.some(({ nonce }) => nonce === e.request.nonce),
    () => {
      /* With no record to go by, only a look is offered. */
      return false;
    }
  );
  const next: readonly Next[] = e.again === 'same' && isStillOpen ? ['same', 'look'] : ['look'];
  return endOf(state, why, next, { says: e.message });
}

/** The kept request of a conversion, one that is closed among them. @throws where it cannot be read, or is not there */
async function requestOf(conversion: Conversion): Promise<ConverterRequest> {
  const kept = await requestsAt(placeOf(conversion)).get(conversion.id);
  if (kept === undefined) throw new Error('nothing is kept of this payment');
  return kept.request;
}

class Lace {
  readonly #doors: LaceDoors;
  #api: ConnectedAPI | null = null;

  constructor(doors: LaceDoors) {
    this.#doors = doors;
  }

  /** Lace's own indexer, read anew each time: the person may have changed the network since. @throws NotReady */
  async #network(): Promise<{ readonly api: ConnectedAPI; readonly indexer: Indexer; readonly queryURL: string }> {
    const api = this.#api;
    if (api === null) throw new NotReady('not-connected');
    const network = await dappConnectorNetwork(api).catch((cause: unknown) => {
      throw new NotReady('not-connected', { cause });
    });
    if (network.networkId !== NETWORK) throw new NotReady('other-network');
    return { api, indexer: this.#doors.indexer(network.indexer), queryURL: network.indexer.queryURL };
  }

  readonly connect = async (): Promise<Connected> => {
    const connector = this.#doors.connector();
    if (connector === null) return { of: 'stopped', why: 'not-in-this-browser' };
    try {
      this.#api = await connector.connect(NETWORK);
    } catch (e) {
      return { of: 'stopped', why: whyNotConnected(e) };
    }
    if (typeof this.#api.getProvingProvider !== 'function') return { of: 'stopped', why: 'cannot-convert' };
    return this.holdings();
  };

  readonly holdings = async (): Promise<Connected> => {
    if (this.#api === null) return this.connect();
    try {
      const { api, indexer } = await this.#network();
      const why = await whyNotThere(indexer);
      return why === null ? { of: 'connected', holdings: await holdingsOf(api) } : { of: 'stopped', why };
    } catch (e) {
      return { of: 'stopped', why: e instanceof NotReady && e.why === 'other-network' ? 'other-network' : 'no-answer' };
    }
  };

  /** Checks the network and the key files before Lace is asked for anything. @throws NotReady */
  async #checked(way: Conversion['way'], { step }: Pick<Running, 'step'>) {
    step('reading');
    const { api, indexer } = await this.#network();
    const keys = this.#doors.keys();
    await checkKeys(keys, KIND[way]);
    return { api, over: { indexer, keys } };
  }

  /**
   * Makes a new request that pays this wallet's own address, as Lace gives it now. @throws NotReady, or the library's
   * own refusal
   */
  async #requestFor(api: ConnectedAPI, { way, token, amount }: Wanted): Promise<ConverterRequest> {
    const to = await ownAddress(api, way).catch((cause: unknown) => {
      throw new NotReady(isRefusal(cause) ? 'declined' : 'not-connected', { cause });
    });
    const wanted = { networkId: NETWORK, token, amount, to };
    return way === 'in' ? wrapRequest(wanted) : redeemRequest(wanted);
  }

  /** Sends one kept request, which can be paid only once however often it is sent. */
  async #sent({ providers, stopped }: Ready, request: ConverterRequest, store: OpenRequests): Promise<ConversionEnd> {
    try {
      const { txHash } = await send(providers, request, store);
      await store.closePaid(request);
      return endOf('landed', null, ['new'], { landed: txHash });
    } catch (e) {
      /* The error is never logged: its request holds where the person is paid in private. */
      return e instanceof ConverterError ? endOfTry(e, store, stopped()) : endOf('not-known', null, ['same', 'look']);
    }
  }

  readonly convert = async (wanted: Wanted, running: Running): Promise<Asked> => {
    const place = placeOf(wanted);
    const stopped = (why: ConversionEnd['why']): Asked => ({ conversion: null, end: endOf('not-sent', why, ['new']) });
    /* Private NIGHT makes no DUST, so its holder could be left unable to pay to turn it back. */
    if (wanted.way === 'in' && wanted.token === NIGHT) return stopped('not-allowed');
    void askToBeKept();
    try {
      const { api, over } = await this.#checked(wanted.way, running);
      const request = await this.#requestFor(api, wanted);
      const ready = await providersOver(api, over, request, running);
      const startedAt = this.#doors.now();
      const conversion: Conversion = { ...wanted, id: request.nonce, wallet: 'lace', startedAt };
      const store = new OpenRequests(requestsAt(place, this.#doors.now));
      try {
        await store.open(request);
      } catch (e) {
        return await notBegun(place, e);
      }
      running.begun(conversion);
      return { conversion, end: await this.#sent(ready, request, store) };
    } catch (e) {
      /*
       * The library refuses a token or an amount it cannot use. Its message holds no address, but only a fixed code is
       * shown.
       */
      return stopped(e instanceof NotReady ? e.why : 'cannot-be-made');
    }
  };

  readonly again = async (conversion: Conversion, running: Running): Promise<ConversionEnd> => {
    try {
      const request = await requestOf(conversion);
      const { api, over } = await this.#checked(conversion.way, running);
      await checkAccount(api, request);
      const ready = await providersOver(api, over, request, running);
      return await this.#sent(ready, request, new OpenRequests(requestsAt(placeOf(conversion), this.#doors.now)));
    } catch (e) {
      /* This try asked nothing of Lace; an earlier one may still arrive. */
      if (!(e instanceof NotReady)) return endOf('not-known', 'record-not-read', ['look']);
      const isAnother = e.why === 'other-account' || e.why === 'account-not-read';
      return endOf('not-known', e.why, isAnother ? ['look'] : ['same', 'look']);
    }
  };

  /**
   * What the network shows of a payment. The saved tries and the newest block are read before the network is asked, so
   * that neither is later than the answer. @throws NotReady
   */
  async #found(conversion: Conversion, store: OpenRequests) {
    const request = await requestOf(conversion);
    const seen = await store.attempts(request);
    const { indexer, queryURL } = await this.#network();
    /* The library reads an indexer that is down as one that has not seen the payment, so it is asked for a block first. */
    const block = await this.#doors.newestBlock(queryURL).catch((cause: unknown) => {
      throw new NotReady('network-not-reached', { cause });
    });
    if (block === null) throw new NotReady('network-not-reached');
    const record = await landed({ publicDataProvider: indexer, config: CONFIG }, request, store);
    return { request, seen, blockTime: block.time, record };
  }

  readonly look = async (conversion: Conversion, { step }: Running): Promise<ConversionEnd> => {
    step('looking');
    const place = placeOf(conversion);
    const store = new OpenRequests(requestsAt(place, this.#doors.now));
    try {
      const { request, seen, blockTime, record } = await this.#found(conversion, store);
      if (record !== undefined) {
        await store.closePaid(request);
        return endOf('landed', null, ['new'], { landed: record.txHash });
      }
      /*
       * No try was saved, so Lace was never asked to pay. Closing the request now stops any other tab from sending it.
       */
      if (seen.length === 0) await store.close(request, []);
      const now = await requestsAt(place).get(request.nonce);
      if (now?.closed === true)
        return now.txIds.length === 0
          ? endOf('not-sent', 'not-made', ['new'])
          : endOf('may-still-land', null, ['look']);
      const mayGiveUp = await this.#mayGiveUp(conversion, blockTime);
      return endOf('may-still-land', null, mayGiveUp ? ['same', 'look', 'clear'] : ['same', 'look']);
    } catch (e) {
      return endOf('not-known', e instanceof NotReady ? e.why : 'record-not-read', ['look']);
    }
  };

  /**
   * Whether no try can land any more. Each transaction was built before its try was saved, so a lifetime counted from
   * the save ends no earlier than the transaction does.
   */
  async #mayGiveUp({ way, token, id }: Conversion, blockTime: number): Promise<boolean> {
    const tried = await lastTried(placeOf({ way, token }), id);
    return tried !== null && canNoLongerLand(tried + INTENT_LIFETIME_MS, blockTime);
  }

  readonly clear = async (conversion: Conversion): Promise<boolean> => {
    const store = new OpenRequests(requestsAt(placeOf(conversion), this.#doors.now));
    try {
      const { request, seen, blockTime, record } = await this.#found(conversion, store);
      return (
        record === undefined && (await this.#mayGiveUp(conversion, blockTime)) && (await store.close(request, seen))
      );
    } catch {
      /* If the payment cannot be looked for now, it stays kept. */
      return false;
    }
  };
}

/** Lace, as this page drives it. */
export function laceWallet(doors: LaceDoors = LIVE): PageWallet {
  ensureBuffer();
  const lace = new Lace(doors);
  const { connect, holdings, convert, again, look, clear } = lace;
  return { name: 'lace', connect, holdings, convert, again, look, clear };
}
