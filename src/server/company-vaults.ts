/**
 * A company's vaults as its signers' devices create, hand over and fund them: nothing sent here carries a secret, and this
 * service builds and signs no transaction; it refuses what a route is not for and pays only the network fee.
 */
import express from 'express';

import type { Hex } from '../core/crypto.js';
import type { Ledger } from '../core/ledger.js';
import type { PostgresStore } from '../db/postgres-store.js';
import type { PlaceSignature } from '../midnight/company-authority.js';
import type { AuthorityRead } from '../midnight/ledger.js';
import type { Committee } from '../midnight/vault-committee.js';
import type { VaultStartingLedger } from '../wiring/vault-submission.js';
import { callStateRoutes } from './call-state-routes.js';
import { companyVaultReads } from './company-vault-reads-and-sends.js';
import { contractHoldersRoutes } from './contract-holders-routes.js';
import { feeRoutes } from './fee-routes.js';
import type { SuperAdminChangesStore } from './super-admin-changes-kept.js';
import { vaultCreationAndDepositRoutes } from './vault-creation-and-deposit-routes.js';
import { vaultPaymentOutRoutes } from './vault-payment-out-routes.js';
import { vaultStartRoutes } from './vault-start-routes.js';

export { type AccountNotReady, VAULT_TX_LIMIT, vaultState } from './company-vault-reads-and-sends.js';
export { HANDED_BACK_HELD_MS } from './fee-routes.js';

/** What these routes read about one vault from the chain. */
export interface VaultChain {
  /** The vault's contract state as the indexer serves it, or null when there is none. */
  contractState(vault: Hex): Promise<unknown | null>;
  /** The state's bytes, as a device reads them back. */
  serialize(state: unknown): Uint8Array;
  /** The vault's note commitments now, lower-case hex. */
  notesOf(state: unknown): readonly Hex[];
  /** Every vault the company's account lists on the chain, adopted or retired; throws when the chain could not be asked. */
  accountVaults?(account: Hex): Promise<readonly string[]>;
  /**
   * Returns only when the state is a ledger of this build's vault's shape, and refuses saying how it differs: a field is
   * read by its position, so another shape would answer out of whichever field is in that place.
   */
  ledgerIsThisBuilds?(state: unknown): Promise<void>;
  /** What the vault's ledger holds, read through the vault's own compiled ledger. */
  startingLedgerOf(state: unknown): VaultStartingLedger;
  /** Every output the chain has ever created for the vault. */
  everCreated(vault: Hex): Promise<ReadonlySet<string>>;
  /** One block's view of what a private payment is built on: the vault's state, the tree, the parameters and the account. */
  payoutState?(vault: Hex, account: Hex): Promise<PayoutState | null>;
  /** One block's view of the company account and the ledger parameters, for a proposal to be raised or approved on. */
  accountCallState?(account: Hex): Promise<AccountCallState | null>;
  /**
   * **WHAT ONE TRANSACTION CREATED**, as the chain's own events say: the only
   * place a note's position in the commitment tree is read from.
   */
  eventsOf?(transactionHash: Hex): Promise<readonly ServedEventOnTheWire[]>;
  /** The transaction of this vault's own history that created an output with this commitment, or `null` when none did yet. */
  createdBy?(
    vault: Hex,
    commitment: string
  ): Promise<{ transactionHash: Hex; events: readonly ServedEventOnTheWire[] } | null>;
}

/** The chain as one block saw it, for a private payment to be built on. Every value is the bytes, as base64. */
export interface PayoutState {
  readonly blockHash: string;
  readonly vaultState: string;
  readonly zswapState: string;
  readonly parameters: string;
  readonly accountState: string;
}

/** The company account as one block saw it, for a governed call to be built on. Base64 of the bytes. */
export interface AccountCallState {
  readonly blockHash: string;
  readonly accountState: string;
  readonly parameters: string;
}

/** One zswap event of one transaction, with its position as a decimal string. */
export interface ServedEventOnTheWire {
  readonly transactionHash: string;
  readonly details: {
    readonly tag: string;
    readonly commitment?: string;
    readonly contract?: string;
    readonly mtIndex?: string;
  };
}

export interface CompanyVaultDeps {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly store: SuperAdminChangesStore &
    Pick<
      PostgresStore,
      | 'getAccount'
      | 'putCompanyVault'
      | 'getCompanyVault'
      | 'getAccountDeploy'
      | 'listCompanyVaults'
      | 'getVaultKeyIndex'
      | 'getCommitteeSignatures'
      | 'listCommitteeSignatures'
      | 'takeClaim'
      | 'claimHeld'
      | 'renewClaim'
      | 'releaseClaim'
    >;
  /** The company's account contract address, its approval threshold, how many seats it holds and every vault's own, as the chain holds them. */
  readonly company: (accountId: string) => Promise<{
    address: Hex;
    threshold: number;
    seats: number;
    vaultThresholds: readonly { vault: Hex; threshold: number }[];
  } | null>;
  readonly ledger: Pick<Ledger, 'sendVault' | 'feeAddedTo'>;
  /** The private registries this deployment's network lists: the only contracts besides the company's own whose call it pays a fee for. */
  readonly registries?: readonly string[];
  readonly chain: VaultChain;
  /** Every vault circuit's verifying key, as this build compiled it. */
  readonly verifierKeys: () => Promise<ReadonlyMap<string, Uint8Array>>;
  /** The company account's deployed circuits and their verifying keys, as this build compiled them. */
  readonly account: {
    readonly circuits: readonly string[];
    readonly verifierKeys: () => Promise<ReadonlyMap<string, Uint8Array>>;
    /** The public half of the temporary key this deployment once created accounts under, so a seat it holds is named as this service's. */
    readonly temporaryKey?: { tag: string; value: string };
  };
  readonly readers: { proven(bytes: Uint8Array): Promise<unknown>; finished(bytes: Uint8Array): Promise<unknown> };
  /**
   * Puts one contract's committee update together from the signatures that verify under the committee holding it on the
   * chain, and proves it once they reach its threshold. It takes no key.
   */
  readonly committeeChange?: (input: {
    read: AuthorityRead;
    to: Committee;
    signatures: readonly PlaceSignature[];
    label: string;
  }) => Promise<{
    have: number;
    required: number;
    indexesSigned: number[];
    counted: readonly PlaceSignature[];
    proven: Uint8Array | null;
  }>;
  readonly now?: () => Date;
}

export function companyVaultRoutes(deps: CompanyVaultDeps): express.Router {
  const r = express.Router();
  const reads = companyVaultReads(deps);
  vaultCreationAndDepositRoutes(r, reads);
  const { startStepMayGo } = vaultStartRoutes(r, reads);
  callStateRoutes(r, reads);
  feeRoutes(r, reads, startStepMayGo);
  vaultPaymentOutRoutes(r, reads);
  contractHoldersRoutes(r, reads);
  return r;
}
