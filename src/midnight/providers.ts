/**
 * The providers Midnight.js builds, proves, balances and submits an account's transactions through, on the service's side.
 * The company's wallet balances its own legs and signs; the fee payer adds the DUST, pays the fee and submits.
 */ import type { ContractModuleProvider } from '@midnight-ntwrk/compact-runtime';
import type { ProvableCircuitId } from '@midnightntwrk/compact-js/effect/Contract';
import type { Ledger9ContractProviders } from '@midnightntwrk/midnight-js-contracts';
import {
  createLedger9MidnightProvider,
  createLedger9WalletProvider,
  type LedgerTransaction,
  type MidnightConfig as TransactionSettings,
  type MidnightProvider,
  type MidnightProviders,
  type WalletProvider
} from '@midnightntwrk/midnight-js-types';
import { bytesToHex } from '@noble/hashes/utils.js';

import type { AccountPrivateState } from '../../contracts/src/witnesses.js';
import { networkRecord } from '../core/networks.js';
import type { AccountContract } from './compiled-account.js';
import { INTENT_LIFETIME_MS } from './intent-lifetime.js';
import type { FeeSponsor, MidnightConfig } from './ledger.js';
import { entryPointsAtFrom, remoteProverOfNoSecret } from './remote-prover.js';

/**
 * What midnight-js stamps on every transaction it builds: the network, named by its record's key, and the intent
 * lifetime this application builds every transaction with. Refuses a network with no record.
 */
export const transactionSettingsFor = (network: string): TransactionSettings => ({
  networkId: networkRecord(network).id,
  ttlSeconds: INTENT_LIFETIME_MS / 1000
});

/**
 * The network id the providers were built for, from their transaction settings. Refuses providers that carry
 * none, because a transaction built without the right id is refused by the chain after its proof is paid for.
 */
export const networkIdOf = (providers: { config?: { networkId?: string } }): string => {
  const id = providers.config?.networkId;
  if (typeof id !== 'string' || id === '') {
    throw new Error(
      'these providers name no network, so no transaction can be built with them. ' +
        'Build them with midnightProviders, which takes the network from its record.'
    );
  }
  return id;
};

/** Anything that writes itself out as a transaction's bytes: a ledger transaction or a sealed handle. */
export interface Serializable {
  serialize(): Uint8Array;
}

/**
 * The company's wallet, as the service's providers reach it.
 *
 * An interface rather than a concrete wallet: a browser wallet the company controls, or a test wallet.
 */
export interface CustomerWallet {
  coinPublicKey(): string;
  encryptionPublicKey(): string;
  /**
   * Balances and signs the shielded and unshielded legs of the proven ledger 9 `Transaction`, never DUST:
   * the fee payer balances that, and a kind balanced twice is spent twice and refused by the node.
   */
  balanceOwnLegs(tx: Serializable, ttl: Date): Promise<Serializable>;
  /** Gives back what `balanceOwnLegs` booked when no submission took it, or the company's coins stay in flight. */
  release(booking: unknown): Promise<void>;
}

/**
 * A balance and a submission sharing one record of what each wallet booked, so the operation's owner can release it.
 * One operation at a time per set: the callbacks cannot tell two operations apart. See docs for the booking model.
 */ export interface SponsoredProviders {
  walletProvider: WalletProvider;
  midnightProvider: MidnightProvider;
  /**
   * Releases what EITHER party booked that no submission took, and answers how many bookings were released (not how
   * many were tried). An abandoned operation answers two: one booking in each wallet.
   */
  releaseUnspent(): Promise<number>;
}

const ledger9 = () => import('@midnightntwrk/ledger-v9');

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** The bytes of a transaction a wallet answered with, refused by name when the answer is not a transaction. */
const bytesOf = (answer: unknown, who: string): Uint8Array => {
  const serialize: unknown = isRecord(answer) ? answer.serialize : undefined;
  if (typeof serialize !== 'function') {
    throw new Error(`${who} answered with something that is not a transaction, so nothing was submitted.`);
  }
  const bytes: unknown = serialize.call(answer);
  if (!(bytes instanceof Uint8Array)) {
    throw new Error(`${who} answered with a transaction that would not serialize, so nothing was submitted.`);
  }
  return bytes;
};

export const sponsoredProviders = (customer: CustomerWallet, sponsor: FeeSponsor): SponsoredProviders => {
  /** What the FEE PAYER has booked and not yet handed to a submission, by the bytes of the transaction it finalised. */
  const outstanding = new Map<string, unknown>();
  /** What the COMPANY has booked and not yet handed to a submission. */
  const ownBookings = new Set<unknown>();

  const walletProvider = createLedger9WalletProvider({
    getCoinPublicKey: () => customer.coinPublicKey(),
    getEncryptionPublicKey: () => customer.encryptionPublicKey(),

    async balanceTx(tx: LedgerTransaction<'Unbound', 'v9'>, ttl?: Date) {
      /* Both parties stamp one deadline, so the transaction cannot expire between the two halves of its balance. */
      const deadline = ttl ?? new Date(Date.now() + INTENT_LIFETIME_MS);
      const { Transaction } = await ledger9();
      const ownLegsBalanced = await customer.balanceOwnLegs(tx.deserialize({ v9: Transaction }), deadline);
      // Booked from here: a throw inside `balanceOwnLegs` is its own to release, a throw after it this record's.
      ownBookings.add(ownLegsBalanced);
      let finalised: unknown;
      try {
        finalised = await sponsor.addFeeAndFinalise(ownLegsBalanced, deadline);
      } catch (e) {
        // The fee payer released its own booking; this releases the company's, keeping the first failure as the one thrown.
        ownBookings.delete(ownLegsBalanced);
        try {
          await customer.release(ownLegsBalanced);
        } catch {
          /* the fee payer's failure is the one rethrown */
        }
        throw e;
      }
      /* Recorded after the call returns: a throw inside it is the fee payer's own to release. */
      let bytes: Uint8Array;
      try {
        bytes = bytesOf(finalised, 'the fee payer');
      } catch (e) {
        /* An answer that cannot be submitted still booked the fee; the company's booking stays in its record. */
        try {
          await sponsor.release(finalised);
        } catch {
          /* the refusal of the answer is the failure rethrown */
        }
        throw e;
      }
      outstanding.set(bytesToHex(bytes), finalised);
      return bytes;
    }
  });

  const midnightProvider = createLedger9MidnightProvider(async (tx) => {
    const key = bytesToHex(tx.serialize());
    const booked = outstanding.get(key);
    // Forgotten before the submission: from here the fee payer's `submit` owns the booking and its release.
    outstanding.delete(key);
    // Forgotten, never released, even when the submission throws: a throw is no proof it did not land, and a release
    // after a landing clears the pending entry the company's wallet repairs itself from.
    ownBookings.clear();
    const ref = await sponsor.submit(booked ?? tx);
    return ref.ref;
  });

  return {
    walletProvider,
    midnightProvider,

    async releaseUnspent() {
      // Only what was released is forgotten, so a refused release can be tried again; not rethrown, since this runs
      // on a path that already failed. The fee payer's booking goes first, being the outer one.
      let released = 0;
      for (const [key, booking] of [...outstanding]) {
        try {
          await sponsor.release(booking);
          outstanding.delete(key);
          released += 1;
        } catch {
          /* kept in the record for a later attempt, for the reason above */
        }
      }
      for (const booking of [...ownBookings]) {
        try {
          await customer.release(booking);
          ownBookings.delete(booking);
          released += 1;
        } catch {
          /* kept in the record for a later attempt; these are the company's coins */
        }
      }
      return released;
    }
  };
};

/** What every provider set is built from, whoever pays for its transactions. */
export interface ContractProviderBundle {
  /** The network the transactions are built for, the proof server and the indexer. */
  config: Pick<MidnightConfig, 'networkId' | 'proverUrl' | 'indexerUrl' | 'indexerWsUrl'>;
  /** Where the compiled contract's circuits and keys live. */
  artifactsPath: string;
  /** The SHA-256 of the release's manifest for those artefacts; when set, artefacts certified by any other manifest are refused. */
  expectedManifestHash?: string;
  /** Names the store the private state of this account is kept in. */
  privateStateId: string;
  /** Encrypts the private state store at rest. */
  storagePassword: () => Promise<string>;
  /**
   * Which compiled contract a cross-contract call reaches: a vault's provider set carries the one for its company
   * account (`accountModuleFor`), and an account's carries none, because no account circuit calls another contract.
   */
  contractModules?: ContractModuleProvider;

  /** Declares the prover at `config.proverUrl` this machine's own, so it may prove a call carrying its secrets. */
  proverIsThisMachine?: true;
}

export interface ProviderBundle extends ContractProviderBundle {
  config: MidnightConfig;
  customer: CustomerWallet;
  sponsor: FeeSponsor;
}

/** The account contract's provider set, as Midnight.js types it for the account's circuits and private state. */
export type AccountProviders = Ledger9ContractProviders<AccountContract>;

/** A provider set without the two members that balance and submit, which depend on who pays. */
export type ContractProviders = Omit<AccountProviders, 'walletProvider' | 'midnightProvider'>;

/** The provider set, with the release of whatever an abandoned operation left booked. */
export type ServiceProviders = AccountProviders & Pick<SponsoredProviders, 'releaseUnspent'>;

/** The indexer's public data provider at `indexer`, through its options object; every provider set reads the chain here. */
export async function publicDataProviderAt(
  indexer: Pick<MidnightConfig, 'indexerUrl' | 'indexerWsUrl'>
): Promise<MidnightProviders['publicDataProvider']> {
  const { indexerPublicDataProvider } = await import('@midnightntwrk/midnight-js-indexer-public-data-provider');
  return indexerPublicDataProvider({ queryURL: indexer.indexerUrl, subscriptionURL: indexer.indexerWsUrl });
}

/**
 * Builds the members of a provider set that do not depend on who pays.
 * Imported when called, so loading this module needs no node, indexer or proof server.
 */
export async function contractProviders(b: ContractProviderBundle): Promise<ContractProviders> {
  const [{ NodeZkConfigProvider }, { httpClientProofProvider }, { levelPrivateStateProvider }, publicDataProvider] =
    await Promise.all([
      import('@midnightntwrk/midnight-js-node-zk-config-provider'),
      import('@midnightntwrk/midnight-js-http-client-proof-provider'),
      import('@midnightntwrk/midnight-js-level-private-state-provider'),
      publicDataProviderAt(b.config)
    ]);

  const zkConfigProvider = new NodeZkConfigProvider<ProvableCircuitId<AccountContract>>(b.artifactsPath, {
    expectedManifestHash: b.expectedManifestHash
  });

  const prover = httpClientProofProvider({ url: b.config.proverUrl, zkConfigProvider });
  return {
    config: transactionSettingsFor(b.config.networkId),
    zkConfigProvider,
    proofProvider:
      b.proverIsThisMachine === true ? prover : remoteProverOfNoSecret(prover, entryPointsAtFrom(publicDataProvider)),
    /* The signer's own private state stays on this machine; nothing in it is sent. */
    privateStateProvider: levelPrivateStateProvider<string, AccountPrivateState>({
      accountId: b.privateStateId,
      privateStateStoreName: b.privateStateId,
      privateStoragePasswordProvider: b.storagePassword
    }),
    publicDataProvider,
    ...(b.contractModules === undefined ? {} : { contractModuleProvider: b.contractModules })
  };
}

/** Builds the service's provider set: the company's wallet balances its own legs, the fee payer adds the fee and submits. */
export async function midnightProviders(b: ProviderBundle): Promise<ServiceProviders> {
  const pair = sponsoredProviders(b.customer, b.sponsor);
  return {
    ...(await contractProviders(b)),
    walletProvider: pair.walletProvider,
    midnightProvider: pair.midnightProvider,
    releaseUnspent: pair.releaseUnspent
  };
}
