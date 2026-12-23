/** The Midnight implementation of the ledger boundary for a company's account contract: its reads from the chain, and
 * the opening this service refuses, since a company is created only from its founding signer's browser. */
import { readCompanyLabel } from 'midnight-identity/profile/company-label';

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
import { paysNoFees } from './fee-seat.js';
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
export { MidnightProofSystem } from './proof-system.js';

/** Where one account's private state is filed: `${contractAddress}:${key}`, shared with the scripts so the two never diverge. */
export const privateStateKey = (base: string, accountId: string): string => `${base}:${accountId}`;

export interface MidnightConfig {
  /** Where the indexer serves public contract state. */
  indexerUrl: string;
  indexerWsUrl: string;
  /** The proof server. Local in development, ours in production. */
  proverUrl: string;
  /** A Midnight node RPC endpoint. */
  nodeUrl: string;
  /** Compiled artefacts from contracts/build. */
  zkConfigPath: string;
  /** Which network, as a lower-case name (see network.ts). */
  networkId: NetworkName;
  /** Where the calling device's private state lives, keyed per network: what a circuit is not handed as an argument it
   * reads from here as a witness. */
  privateStateId: string;
}

/** The fee payer: the one component that touches a funded wallet, kept narrow so its spend authority is all that
 * needs auditing. */
export interface FeeSponsor {
  /* Two-phase balancing: the customer balances shielded and unshielded, the sponsor only dust; balancing a kind the
     other already balanced is a double spend the node refuses. */

  /** Balances the dust leg only and finalises; the customer has already balanced and signed their own legs. */
  addFeeAndFinalise(customerFinalised: unknown, ttl: Date): Promise<unknown>;

  /** Phase 3: submits. Whoever pays the fee submits. */
  submit(finalisedTransaction: unknown): Promise<TxRef>;

  /** Releases coins a balance booked and no submission took, since the SDK's two phases are separate calls and nothing
   * between them could otherwise let go. */
  release(booking: unknown): Promise<void>;

  /** Whether the chain shows a transaction this sponsor finalised: false only once it can no longer land, null when it
   * cannot tell. */
  landed?(finalisedTransaction: unknown, deadline: Date): Promise<boolean | null>;

  /** Adds the fee to a transaction handed back for someone else to submit, under the shorter rules such a booking is
   * held to; absent, `addFeeAndFinalise` serves. */
  addFeeToHandBack?(customerFinalised: unknown, ttl: Date): Promise<{ finalised: unknown; booking: string | null }>;

  /** Tells the fee payer the holder of a handed-back booking is done with it; nothing is released. */
  done?(booking: string): Promise<void>;

  /** Which company the next transaction handed over belongs to, told rather than derived, since a bound shielded
   * transaction says nothing about whose it is. */
  payingFor(accountId: string): void;

  /** Remaining DUST capacity, so we can alarm before customers start failing. */
  capacity(): Promise<{ dust: bigint; night: bigint }>;

  /** Set only by the stand-in that fills this seat when nobody pays, whose every member refuses. */
  readonly paysNothing?: true;
}

/** Where the sealed state blob lives, since the chain holds only its commitment; behind an interface because
 * withholding it is the one way the operator can still hurt a customer. */
export interface SealedStateStore {
  /** Filed under the commitment and the key epoch, since the commitment alone separates nothing. */
  put(accountId: string, commitment: Hex, keyEpoch: number, sealed: Sealed): Promise<void>;
  get(accountId: string, commitment: Hex, keyEpoch: number): Promise<Sealed | null>;
}

export class MidnightLedger extends AccountReads implements Ledger {
  /** Everything this class writes goes to a chain, or it does not get written. */
  readonly wiring = 'chain' as const;

  /** On a chain a company is made in its founding signer's browser, so this refuses every opening once it has checked it. */
  async open(accountId: string, opening: AccountOpening): Promise<TxRef> {
    if (!this.deployment) {
      throw new Error(
        `cannot open "${accountId}": this MidnightLedger was built without deployment ` +
          'credentials. Deploying needs a maintenance authority and somewhere to record ' +
          'the address the chain assigns, and a client that only calls an existing account ' +
          'has no business holding either.'
      );
    }
    /* The opening is checked before any module loads or provider is built. */
    /* The founding signer's leaf is the first of the founding leaves, and an opening without one is refused. */
    const foundingLeaf = opening.signerLeaves[0];
    if (!foundingLeaf) {
      throw new Error(
        `cannot open "${accountId}": the opening names no founding signer. The account's ` +
          'first seat is the leaf handed to the constructor, and an account deployed ' +
          'without one can never have a signer added — every later seat is taken on an invitation ' +
          'an existing signer raised, so there would be nobody able to invite the first.'
      );
    }
    /* This path seats one signer, so an opening naming more than one is refused rather than seating the first and
       dropping the rest. */
    /* The company's label, which every signer's wallet derives the company's keys from; an opening without one is
       refused. */
    const label =
      opening.companyLabel === undefined || opening.companyLabel === null
        ? null
        : readCompanyLabel(opening.companyLabel);
    if (label === null) {
      throw new Error(
        `cannot open "${accountId}": no company label was given, or what was given is not one. A company's ` +
          "account is created with the label its founding signer's wallet made up for it, and nothing " +
          'here makes one up instead. Nothing was deployed and nothing was spent.'
      );
    }
    /* The contract's own refusal of an unusable founding seat, reached before a deploy and its fee. */
    await this.refuseUnusableLeaf(foundingLeaf, `the founding signer leaf for "${accountId}"`);
    if (opening.signerLeaves.length > 1) {
      throw new Error(
        `cannot open "${accountId}": the opening names ${opening.signerLeaves.length} founding ` +
          'signers and this path can seat exactly one. The constructor creates the founding ' +
          "signer's seat; every seat after it is an invitation the signers raise and approve and the " +
          'invitee takes from their own wallet (`seatInvited`), and there is no screen for that yet. ' +
          'Open with the founding signer alone.'
      );
    }
    /* Guards this service's records, not the chain: the constructor sets the threshold to one, so a zero never reaches
       it. */
    if (!Number.isInteger(opening.threshold) || opening.threshold < 1) {
      throw new Error(
        `cannot open "${accountId}": a threshold of ${opening.threshold} is not a rule. It is ` +
          'refused here because it would enter our own record of the account as its policy. ' +
          'The chain never sees it: the constructor takes no threshold and founds ' +
          'every account at one, raised afterwards through the ordinary approval path.'
      );
    }
    /* On a chain a company is made on its founding signer's device, and nothing here opens one. */
    throw new Error(
      `cannot open "${accountId}": on a chain, a company's account is created only from its founding signer's ` +
        'browser, held by their own committee key from its first transaction, and this service deploys none. ' +
        "Create the company from the product's own page, in the founding signer's browser. Nothing was deployed " +
        'and nothing was spent.'
    );
  }

  /** Only on a deployment whose companies are made on their founding signer's device. */
  get takesCompaniesFromTheirFoundingSigner(): boolean {
    return this.deployment?.fromTheFoundingSigner === true;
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
      /* Every proposal open at once; one closed is removed from the map, so presence is the answer. */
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

  /** Which of these payees the account has recorded paid, one membership test each, never a walk of the whole set. */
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
    // A commitment with no retrievable blob is the failure mode worth naming
    // loudly rather than returning null and letting it read as "empty account".
    if (!sealed) {
      throw new Error(
        `committed state could not be retrieved for "${accountId}" at key epoch ${keyEpoch}. ` +
          'Either the blob is missing, or the account record names a key epoch the state ' +
          'store holds nothing under.'
      );
    }

    return { commitment: viewDigestOf([]), sealedState: sealed, updatedAt: state.updatedAt };
  }

  /** What is wired, not whether it works: a fee payer in the seat is named, not watched paying. */
  describe(): string {
    return (
      `Midnight ${this.cfg.networkId} via ${shownAddress(this.cfg.nodeUrl)}, ` +
      (paysNoFees(this.sponsor)
        ? 'with no fee payer, so nothing can be written'
        : 'with fees paid by the fee payer it was given')
    );
  }
}

/* The verifier keys are read back and compared by the module the wallet, the page and this service share
 * (`midnight-identity/profile/contract-keys`), re-exported at the top of this file. */

/** What the chain ledger reads and writes through on the ledger underneath it. */
export type LedgerUnderneath = Pick<
  MidnightLedger,
  | 'wiring'
  | 'takesCompaniesFromTheirFoundingSigner'
  | 'address'
  | 'status'
  | 'holdsSigner'
  | 'paidAmong'
  | 'paidOnceAmong'
  | 'fetch'
  | 'open'
>;
