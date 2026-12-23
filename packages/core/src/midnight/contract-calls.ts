/** What a device asks Midnight.js to build a contract call or deploy from, and what it hands back. */
import type { ContractState } from '@midnight-ntwrk/compact-runtime';
import type { SigningKey, UnprovenTransaction } from '@midnightntwrk/ledger-v9';
import type { UnprovenTx, ZKConfigProvider } from '@midnightntwrk/midnight-js-types';

/**
 * Said of a call that spends no coin of the chain's, in place of the chain's commitment tree. Every call names one or
 * the other, so a call that spends a coin can never be built on an empty tree because its tree was left out.
 */
export const SPENDS_NO_COIN = 'spends no coin of the chain' as const;

/** One block's states a call is built on, each the bytes the page read. */
interface CallRead {
  readonly contract: Uint8Array;
  readonly zswap: Uint8Array | typeof SPENDS_NO_COIN;
  readonly parameters: Uint8Array;
}

/** The company account a vault circuit asks, with its state at the block the vault's states were read at. */
export interface AccountAtTheBlock {
  readonly address: string;
  readonly state: Uint8Array;
  readonly blockHash: string;
}

/** One call, as a builder asks for it. */
interface CallAsked {
  readonly compiledContract: unknown;
  readonly circuitId: string;
  readonly contractAddress: string;
  readonly coinPublicKey: string;
  readonly args?: readonly unknown[];
  /** The record a call to the company account reads, handed in as a value for this one call. */
  readonly initialPrivateState?: unknown;
  /** Each payee's encryption key beside the coin key a payment pays, so their wallet can read the payment. */
  readonly additionalCoinEncPublicKeyMappings?: ReadonlyMap<string, string>;
  /** The network the ask names; never a default. */
  readonly network: string;
  readonly read: CallRead;
  readonly account?: AccountAtTheBlock;
}

/** A call as Midnight.js built it: its sealed handle, which is proved, and the ledger's reading of it, which is only read. */
interface CallBuilt {
  readonly private: {
    readonly unprovenTx: UnprovenTx;
    readonly transaction: unknown;
    readonly nextZswapLocalState: unknown;
    readonly nextPrivateState?: unknown;
  };
}

/** What a deploy is built with: the contract, its constructor's arguments and, where it has one, its maintenance key. */
interface DeployAsked {
  readonly compiledContract: unknown;
  readonly args: readonly unknown[];
  readonly signingKey?: SigningKey;
}

/**
 * A deploy as Midnight.js built it: its sealed handle, which is proved, and the ledger's and the runtime's readings of
 * the transaction and of the contract's starting state, which are only read.
 */
interface DeployBuilt {
  readonly public: { readonly contractAddress: string; readonly initialContractState: ContractState };
  readonly private: {
    readonly unprovenTx: UnprovenTx;
    readonly transaction: Pick<UnprovenTransaction, 'guaranteedOffer' | 'fallibleOffer'>;
    readonly newCoins: readonly unknown[];
  };
}

/** The calls and deploys a device builds. */
export interface ContractCalls {
  buildCall(zkConfig: ZKConfigProvider<string>, asked: CallAsked, encryptionPublicKey: string): Promise<CallBuilt>;
  buildDeploy(
    zkConfig: ZKConfigProvider<string>,
    coinPublicKey: string,
    asked: DeployAsked,
    encryptionPublicKey: string,
    network: string
  ): Promise<DeployBuilt>;
}
