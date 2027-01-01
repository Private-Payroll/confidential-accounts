/** A stand-in for Lace's connector over a chain that holds the converter. Its proofs are empty and its coins the ledger's own,
 * so it shows what this page does with each answer, and nothing of what a node or Lace itself accepts. */
import { type ConnectedAPI, ErrorCodes, type InitialAPI } from '@midnightntwrk/dapp-connector-api';
import { LedgerTransaction } from '@midnightntwrk/midnight-js-types';
import { NETWORK } from 'midnight-identity/network';
import { converterOn } from 'native-token-converter';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import {
  ChainWithTheConverter,
  privateAddressOf,
  publicAddressOf
} from 'vaults-wallet/actions/converter/a-chain-with-the-converter.test-support';
import { FacadeThatPays } from 'vaults-wallet/actions/converter/a-wallet-that-converts.test-support';
import { standIn } from 'vaults-web-shared/testing/stand-in.js';

import { type LaceDoors, laceWallet } from '../wallets/lace.js';
import type { PageWallet } from '../wallets/wallet.js';

export const TOKEN = 'ab'.repeat(32);
/** Answers enough about either circuit for the ledger to go on to the proof. */
const CHECKED = 67;
const NO_PROOF = new TextEncoder().encode('midnight:proof-versioned:\u0001\u0000');

/** What Lace throws: an object with the connector's code, or with none where it gives none. */
export const laceError = (code: string | null, message = 'Lace would not'): object =>
  Object.assign(new Error(message), { type: 'DAppConnectorAPIError', reason: message }, code === null ? {} : { code });

export class LaceOnAChain {
  readonly chain = new ChainWithTheConverter();
  readonly facade = new FacadeThatPays(
    { night: new Uint8Array(32).fill(7), zswap: new Uint8Array(32).fill(9) },
    { token: TOKEN, converter: converterOn(NETWORK).address },
    this.chain
  );
  /** Every method of the connector that was called, in order. */
  readonly called: string[] = [];
  networkId: string = NETWORK;
  isIndexerUp = true;
  isConverterThere = true;
  /** What a method does first, which may throw. */
  first: Partial<Record<string, () => unknown>> = {};
  /** The page's own clock. */
  now = 1_800_000_000_000;
  /** The time of the newest block that the indexer shows, or null where it names none. */
  blockTime: number | null = this.now;
  /** Whose account Lace answers with, in the place of the one that is paid. */
  another: Pick<FacadeThatPays, 'zswap' | 'address'> | null = null;
  keys: LaceDoors['keys'] = () => this.chain.doors.zkConfigProvider;

  async #method<T>(name: string, answer: () => T | Promise<T>): Promise<T> {
    this.called.push(name);
    await this.first[name]?.();
    return answer();
  }

  /** Has the person give this page another account of Lace, or another wallet behind it. */
  switchAccount(): void {
    const seeds = { night: new Uint8Array(32).fill(3), zswap: new Uint8Array(32).fill(4) };
    this.another = new FacadeThatPays(seeds, { token: TOKEN, converter: converterOn(NETWORK).address }, this.chain);
  }

  /** How many payments of it are on the chain. */
  get landed(): number {
    return this.facade.finished.length;
  }

  readonly #api = standIn<ConnectedAPI>({
    getConfiguration: () =>
      this.#method('getConfiguration', () => ({
        networkId: this.networkId,
        indexerUri: 'https://indexer.example/api',
        indexerWsUri: 'wss://indexer.example/api',
        substrateNodeUri: 'https://node.example'
      })),
    getUnshieldedBalances: () => this.#method('getUnshieldedBalances', () => ({ [TOKEN]: 100n })),
    getShieldedBalances: () => this.#method('getShieldedBalances', () => ({})),
    getDustBalance: () => this.#method('getDustBalance', () => ({ balance: 5n, cap: 10n })),
    getShieldedAddresses: () =>
      this.#method('getShieldedAddresses', () => ({
        shieldedAddress: privateAddressOf((this.another ?? this.facade).zswap),
        shieldedCoinPublicKey: this.facade.zswap.coinPublicKey,
        shieldedEncryptionPublicKey: this.facade.zswap.encryptionPublicKey
      })),
    getUnshieldedAddress: () =>
      this.#method('getUnshieldedAddress', () => ({
        unshieldedAddress: publicAddressOf((this.another ?? this.facade).address)
      })),
    getProvingProvider: () =>
      this.#method('getProvingProvider', () => ({
        check: () => this.#method('check', () => Array<undefined>(CHECKED).fill(undefined)),
        prove: () => this.#method('prove', () => NO_PROOF)
      })),
    balanceUnsealedTransaction: (hex) =>
      this.#method('balance', async () => {
        const { facade } = this;
        const handle = facade.adoptTransaction(fromHex(hex));
        const isWrap = this.direction === 'in';
        const balanced = await facade.balanceUnboundTransaction(handle, {
          ttl: new Date(Date.now() + 60_000),
          tokenKindsToBalance: [isWrap ? 'unshielded' : 'shielded', 'dust']
        });
        const finished = await facade.finalizeRecipe(await facade.signRecipe(balanced));
        this.#finished.set(toHex(finished.serialize()), finished);
        return { tx: toHex(finished.serialize()) };
      }),
    submitTransaction: (hex) =>
      this.#method('submit', async () => {
        const finished = this.#finished.get(hex);
        if (finished === undefined) throw new Error('that is not what this wallet finished');
        await this.facade.submitTransaction(finished);
      })
  });
  readonly #finished = new Map<string, Awaited<ReturnType<FacadeThatPays['finalizeRecipe']>>>();
  /** Which way the next payment goes, which the stand-in is told and Lace reads from the transaction. */
  direction: 'in' | 'back' = 'in';

  readonly connector: InitialAPI = {
    rdns: 'io.lace.wallet',
    name: 'lace',
    icon: '',
    apiVersion: '4.1',
    connect: (networkId) =>
      this.#method('connect', () => {
        if (networkId !== this.networkId) throw laceError(ErrorCodes.InvalidRequest, 'Network ID mismatch');
        return this.#api;
      })
  };

  /** A tab of the page, over the same Lace and the same browser. */
  tab(): PageWallet {
    return laceWallet({
      connector: () => this.connector,
      indexer: () =>
        Object.assign(Object.create(this.chain.publicDataProvider), {
          queryLatestProtocolVersion: async () => {
            if (!this.isIndexerUp) throw new Error('the indexer is down');
            return this.chain.publicDataProvider.queryLatestProtocolVersion();
          },
          queryContractState: async (address: string) =>
            this.isConverterThere && address === converterOn(NETWORK).address ? {} : null
        }),
      newestBlock: async () => {
        if (!this.isIndexerUp) throw new Error('the indexer is down');
        return this.blockTime === null ? null : { time: this.blockTime };
      },
      keys: () => this.keys(),
      now: () => this.now
    });
  }

  /** What was finished and never sent on, put on the chain as if Lace had sent it. */
  landTheLast(): void {
    const [last] = [...this.#finished.values()].slice(-1);
    if (last === undefined) throw new Error('nothing was finished');
    this.chain.land(LedgerTransaction.fromBytes('v9', 'Finalized', last.serialize()));
  }
}
