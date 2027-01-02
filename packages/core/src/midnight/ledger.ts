/** The Midnight implementation of the ledger boundary for a company's account contract: its reads from the chain, and
 * the opening this service refuses, since a company is created only from its founding signer's browser. */
import type { Hex, Sealed } from '../core/crypto.js';
import { fromHex } from '../core/crypto.js';
import type {
  AccountOpening,
  Ledger,
  LedgerAddress,
  LedgerRecord,
  LedgerStatus,
  PaymentsAmong,
  TxRef
} from '../core/ledger.js';
import { viewDigestOf } from '../core/ledger.js';
import { shownAddress } from '../core/networks.js';
/* A contract's verifier keys, from the module the wallet, the page and this service share. */
export {
  compareVerifierKeys,
  type OnChainOperation,
  operationsFromContractState,
  type OperationsRead,
  type VerifierKeyComparison,
  verifierKeyRefusals,
  type VerifierKeyVerdict,
  type VerifierKeyWrite
} from 'midnight-identity/profile/contract-keys';
import { AccountReads } from './account-reads.js';
import { type AlreadyPaid, alreadyPaidOf, OCCURRENCES_ASKED, type PaidFor } from './already-paid.js';
import type { NetworkName } from './network.js';
export {
  type AlreadyPaid,
  alreadyPaidOf,
  alreadyPaidSentence,
  OCCURRENCES_ASKED,
  type PaidFor,
  seatBarParts
} from './already-paid.js';
export { authorityValueRefusals, type MaintenanceRefusal, requireBuildableAuthority } from './authority-replacement.js';
export {
  type AuthorityComparison,
  authorityFromContractState,
  type AuthorityRead,
  type AuthorityShape,
  authorityShapeOf,
  type AuthorityVerdict,
  compareAuthority,
  type ContractStateReader,
  intendedAuthorityValue,
  type OnChainAuthority,
  readContractAuthority
} from './contract-authority-read.js';
export {
  checkEndState,
  type EndStateCheck,
  type EndStateVerdict,
  type MaintenanceEndStateRecord,
  type MaintenancePlan,
  type MaintenanceSignature,
  planAuthorityReplacement
} from './maintenance-plan.js';

/** Where one account's private state is filed: `${contractAddress}:${key}`, shared with the scripts so the two never diverge. */
export const privateStateKey = (base: string, accountId: string): string => `${base}:${accountId}`;

/** Where a chain is read: its name and the indexer's two addresses. */
export interface MidnightConfig {
  indexerUrl: string;
  indexerWsUrl: string;
  /** Which network, as a lower-case name (see network.ts). */
  networkId: NetworkName;
}

/**
 * Who pays a transaction's DUST fee. One call is all a payer must have: the fee added to a transaction somebody
 * else finished, balanced and signed, handed back for its owner to send.
 */
export interface FeePayer {
  /** Adds only the fee. A refusal is thrown, `FeeNotPaid` when the payer cannot pay now. */
  addFeeToHandBack(customerFinalised: unknown, ttl: Date): Promise<{ finalised: unknown }>;

  /** How long an answer may take; past it the payer is busy and the transaction's owner pays another way. */
  readonly answersWithinMs?: number;

  /** Set by a payer that can add one fee at a time, whose fees then wait their turn. */
  readonly oneAtATime?: true;

  /** Which company the next transaction is for: a bound shielded transaction says nothing about whose it is. */
  payingFor?(accountId: string): void;

  /** Whether the chain shows a transaction this payer finalised: false only once it can no longer land, null when it
   * cannot tell. */
  landed?(finalisedTransaction: unknown, deadline: Date): Promise<boolean | null>;

  /** Gives back the DUST set aside for a transaction that can no longer land. */
  release?(finalisedTransaction: unknown): Promise<void>;
}

/**
 * Where the sealed state is stored, since the chain holds only a commitment to it. It is an interface because
 * withholding this data is the one way the operator could still hurt a customer.
 */
export interface SealedStateStore {
  /** Filed under the commitment and the key epoch together, because the commitment alone does not tell two entries apart. */
  put(accountId: string, commitment: Hex, keyEpoch: number, sealed: Sealed): Promise<void>;
  get(accountId: string, commitment: Hex, keyEpoch: number): Promise<Sealed | null>;
}

export class MidnightLedger extends AccountReads implements Ledger {
  /** Everything this class writes goes to a chain, or it does not get written. */
  readonly wiring = 'chain' as const;

  /** On a chain a company is made only in its founding signer's browser, so nothing here opens one. */
  async open(accountId: string, _opening: AccountOpening): Promise<TxRef> {
    throw new Error(
      `cannot open "${accountId}": on a chain, a company's account is created only from its founding signer's ` +
        'browser, held by their own committee key from its first transaction, and this service deploys none. ' +
        "Create the company from the product's own page, in the founding signer's browser. Nothing was deployed " +
        'and nothing was spent.'
    );
  }

  /** The address the chain assigned, read back from the deployment's own record; nothing here chooses it. */
  async address(accountId: string): Promise<LedgerAddress | null> {
    const address = await this.addressOf(accountId);
    /* `'chain'`: the address read back is the one the deploy's own transaction data gave. */
    return address ? { value: address, source: 'chain' } : null;
  }

  async status(accountId: string): Promise<LedgerStatus | null> {
    const address = await this.addressOf(accountId);
    if (!address) return null;
    const s = await this.readContractState(address);
    if (!s) return null;
    return {
      assets: s.assets,
      /* Every proposal open now. A closed proposal is removed from the map, so being in the map means it is open. */
      openProposals: s.openProposals,
      threshold: Number(s.threshold),
      /* Absence means inherit, so an account with no exceptions reports
       * an empty array and every vault is judged by `threshold` above. */
      vaultThresholds: s.vaultThresholds,
      signerCount: Number(s.signerCount), // a count derived from the set's size: see readContractState
      movementCount: Number(s.movementCount),
      retiredVaults: s.retiredVaults
    };
  }

  /** Which of these payees the account has recorded a completed payment for, read from its state. */
  /** Whether the account's signer set holds this leaf now; null when the account is not on the chain to ask. */
  async holdsSigner(accountId: string, leaf: Hex): Promise<boolean | null> {
    const address = await this.addressOf(accountId);
    if (!address) return null;
    const ledger = await this.ledgerAt(address);
    return ledger === null ? null : ledger.signerLeaves.member(fromHex(leaf));
  }

  /**
   * Which of these payees the account has recorded as paid. Each is one membership test; the whole set is never walked.
   */
  async paidAmong(accountId: string, leaves: Hex[]): Promise<PaymentsAmong | null> {
    const movements = await this.movementsOf(accountId);
    if (!movements) return null;
    const { pureCircuits } = await import('vaults-contracts/account');
    return { known: true, paid: leaves.filter((leaf) => movements.member(pureCircuits.paidMovementOf(fromHex(leaf)))) };
  }

  /** Which of these nonces the account has recorded a payment for, by the contract's own `paidOnceOf`. */
  async paidOnceAmong(accountId: string, nonces: Hex[]): Promise<PaymentsAmong | null> {
    const movements = await this.movementsOf(accountId);
    if (!movements) return null;
    const { pureCircuits } = await import('vaults-contracts/account');
    return {
      known: true,
      paid: nonces.filter((nonce) => movements.member(pureCircuits.paidOnceOf(fromHex(nonce))))
    };
  }

  /** Which occurrences of each person's pay for their month the chain has recorded as paid, from one read of the account
   * and the pay-record key. */
  async alreadyPaid(
    accountId: string,
    key: Hex,
    asked: readonly PaidFor[],
    upTo = OCCURRENCES_ASKED
  ): Promise<AlreadyPaid[] | null> {
    const movements = await this.movementsOf(accountId);
    if (!movements) return null;
    const { pureCircuits } = await import('vaults-contracts/account');
    return alreadyPaidOf(
      (nonce) => Boolean(movements.member(pureCircuits.paidOnceOf(fromHex(nonce)))),
      key,
      asked,
      upTo
    );
  }

  async fetch(accountId: string, keyEpoch: number): Promise<LedgerRecord | null> {
    const address = await this.addressOf(accountId);
    if (!address) return null;

    const state = await this.readContractState(address);
    if (!state) return null;

    const sealed = await this.blobs.get(accountId, viewDigestOf([]), keyEpoch);
    // A commitment whose sealed state cannot be found is an error, never null: null would read as an empty account.
    if (!sealed) {
      throw new Error(
        `committed state could not be retrieved for "${accountId}" at key epoch ${keyEpoch}. ` +
          'Either the blob is missing, or the account record names a key epoch the state ' +
          'store holds nothing under.'
      );
    }

    return { commitment: viewDigestOf([]), sealedState: sealed, updatedAt: state.updatedAt };
  }

  describe(): string {
    return `Midnight ${this.cfg.networkId} via ${shownAddress(this.cfg.indexerUrl)}`;
  }
}

/* The verifier keys are read back and compared by the module the wallet, the page and this service share
 * (`midnight-identity/profile/contract-keys`), re-exported at the top of this file. */

/** What the chain ledger reads and writes through on the ledger underneath it. */
export type LedgerUnderneath = Pick<
  MidnightLedger,
  'wiring' | 'address' | 'status' | 'holdsSigner' | 'paidAmong' | 'paidOnceAmong' | 'fetch' | 'open'
>;
