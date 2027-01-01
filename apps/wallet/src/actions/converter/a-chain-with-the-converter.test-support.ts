/** A chain that holds the converter, for tests with no node: its transactions are the ledger's own, their proofs left empty,
 * so nothing here shows what a node accepts. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { versionString } from '@midnight-ntwrk/compact-runtime';
import {
  type ContractState,
  LedgerParameters,
  Transaction,
  ZswapChainState,
  type ZswapSecretKeys
} from '@midnightntwrk/ledger-v9';
import {
  createLedger9MidnightProvider,
  createLedger9ProofProvider,
  createLedger9WalletProvider,
  createProverKey,
  createVerifierKey,
  createZKIR,
  type FinalizedTxRead,
  type LedgerTransaction,
  type PublicDataProvider,
  SerializedContractState,
  SerializedLedgerParameters,
  SerializedZswapChainState,
  SucceedEntirely,
  type TxStatus,
  WatchTimeoutError,
  ZKConfigProvider
} from '@midnightntwrk/midnight-js-types';
import {
  MidnightBech32m,
  ShieldedAddress,
  ShieldedCoinPublicKey,
  ShieldedEncryptionPublicKey,
  UnshieldedAddress
} from '@midnightntwrk/wallet-sdk-address-format';
import {
  converterDeploy,
  converterOn,
  type ConverterProviders,
  type ConverterRequest,
  send
} from 'native-token-converter';

import { facadeWith } from '../../chain/a-facade-for-balancing.test-support.js';
import { NETWORK } from '../../config.js';

const config = { networkId: NETWORK, ttlSeconds: 1800 };
/** The protocol version of a ledger 9 network. */
const PROTOCOL = 2_001_300;
/** Answers enough about either circuit for the ledger to go on to the proof. */
const CHECKED = 67;
const NO_PROOF = new TextEncoder().encode('midnight:proof-versioned:\u0001\u0000');

/** The converter as its own deploy makes it. */
const released = ((): ContractState => {
  const file = createRequire(import.meta.url).resolve(
    `native-token-converter/converter/${converterOn(NETWORK).address}/deploy`
  );
  const deploy = converterDeploy(readFileSync(file), config).deserialize({ v9: Transaction });
  for (const { actions } of deploy.intents?.values() ?? [])
    for (const action of actions) if ('initialState' in action) return action.initialState;
  throw new Error('the package carries no deploy of the converter');
})();

const verifierKeyOf = (circuit: string): Uint8Array => {
  const key = released.operation(circuit)?.verifierKey;
  if (key === undefined) throw new Error(`the converter has no circuit ${circuit}`);
  return key;
};

class Keys extends ZKConfigProvider<'wrap' | 'redeem'> {
  override getZKIR = async () => createZKIR(new Uint8Array());
  override getProverKey = async () => createProverKey(new Uint8Array());
  override getVerifierKey = async (circuit: string) => createVerifierKey(verifierKeyOf(circuit));
  override getArtifactRuntimeVersion = async () => versionString;
}

type Finalized = LedgerTransaction<'Finalized', 'v9'>;
type Unbound = LedgerTransaction<'Unbound', 'v9'>;

const isRecord = (record: object): record is FinalizedTxRead => 'status' in record && 'tx' in record;

/** A chain with the converter on it, and what the library reads it by. */
export class ChainWithTheConverter {
  /** How many proofs were asked for. */
  proofs = 0;
  /** How long a transaction that is not there is waited for, in milliseconds. */
  patienceMs = 60;
  /** How many waits ended with nothing to show. */
  waitedOut = 0;
  readonly #records = new Map<string, FinalizedTxRead>();

  /** Puts `tx` on the chain, by each of its identifiers unless others are named. */
  land(tx: Finalized, status: TxStatus = SucceedEntirely, under?: readonly string[]): void {
    const read = tx.deserialize({ v9: Transaction });
    for (const txId of under ?? read.identifiers()) {
      const record = { era: 'v9', status, tx, txId, txHash: read.transactionHash(), identifiers: read.identifiers() };
      if (isRecord(record)) this.#records.set(txId, record);
    }
  }

  readonly publicDataProvider = facadeWith<PublicDataProvider>(['queryBlock', 'watchForTxData'])({
    queryLatestProtocolVersion: async () => PROTOCOL,
    queryBlock: async () => ({ hash: 'cc'.repeat(32), height: 1 }),
    queryZSwapAndContractState: async () => ({
      protocolVersion: PROTOCOL,
      contractState: SerializedContractState.fromBytes('v9', released.serialize()),
      ledgerParameters: SerializedLedgerParameters.fromBytes('v9', LedgerParameters.initialParameters().serialize()),
      zswapChainState: SerializedZswapChainState.fromBytes('v9', new ZswapChainState().serialize())
    }),
    watchForTxData: async (txId: string) => {
      const until = Date.now() + this.patienceMs;
      for (let isLast = false; !isLast;) {
        isLast = Date.now() >= until;
        const record = this.#records.get(txId);
        if (record !== undefined) return record;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      this.waitedOut += 1;
      throw new WatchTimeoutError('watchForTxData', txId, this.patienceMs);
    }
  });

  /** What the library asks for beside a wallet. */
  readonly doors = {
    config,
    publicDataProvider: this.publicDataProvider,
    zkConfigProvider: new Keys(),
    proofProvider: createLedger9ProofProvider({
      check: async () => Array<undefined>(CHECKED).fill(undefined),
      prove: async () => {
        this.proofs += 1;
        return NO_PROOF;
      },
      lookupKey: async (location) =>
        location.startsWith('contract:')
          ? {
              proverKey: new Uint8Array(),
              verifierKey: verifierKeyOf(location.includes('/wrap?') ? 'wrap' : 'redeem'),
              ir: new Uint8Array()
            }
          : undefined
    })
  } satisfies Omit<ConverterProviders, 'walletProvider' | 'midnightProvider'>;
}

/** The private address of these keys, as a person gives it. */
export const privateAddressOf = ({
  coinPublicKey,
  encryptionPublicKey
}: Pick<ZswapSecretKeys, 'coinPublicKey' | 'encryptionPublicKey'>): string =>
  MidnightBech32m.encode(
    NETWORK,
    new ShieldedAddress(
      ShieldedCoinPublicKey.fromHexString(coinPublicKey),
      ShieldedEncryptionPublicKey.fromHexString(encryptionPublicKey)
    )
  ).asString();

/** The public address of 32 bytes in hex. */
export const publicAddressOf = (hex: string): string =>
  MidnightBech32m.encode(NETWORK, new UnshieldedAddress(Buffer.from(hex, 'hex'))).asString();

/** The call the library makes of a request and hands to a wallet with these keys, as bytes. */
export async function handedOverFor(
  request: ConverterRequest,
  keys: Pick<ZswapSecretKeys, 'coinPublicKey' | 'encryptionPublicKey'>
): Promise<Uint8Array> {
  let handed: Unbound | undefined;
  const ids: string[] = [];
  const store = {
    attempts: async () => ids,
    save: async (_request: ConverterRequest, id: string) => void ids.push(id)
  };
  const providers: ConverterProviders = {
    ...new ChainWithTheConverter().doors,
    walletProvider: createLedger9WalletProvider({
      getCoinPublicKey: () => keys.coinPublicKey,
      getEncryptionPublicKey: () => keys.encryptionPublicKey,
      balanceTx: (tx) => {
        handed = tx;
        return Promise.reject(new Error('handed over'));
      }
    }),
    midnightProvider: createLedger9MidnightProvider(() => Promise.reject(new Error('nothing is sent here')))
  };
  const failure = await send(providers, request, store).then(
    () => undefined,
    (cause: unknown) => cause
  );
  if (handed === undefined) throw new Error('the library built no call', { cause: failure });
  return handed.deserialize({ v9: Transaction }).serialize();
}
