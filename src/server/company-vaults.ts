/**
 * The routes signers' devices use to create, change and fund a company's vaults. Nothing sent here carries a secret.
 * This service builds and signs no transaction: it refuses what a route is not for, and pays only the network fee.
 */
import express from 'express';
import type { ReleasedKeysAnswer } from 'midnight-identity/profile/contract-keys';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { Ledger } from 'vaults-core/core/ledger.js';
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import type { CommitteeSignaturesCounted, PlaceSignature } from 'vaults-core/midnight/company-authority.js';
import type { AuthorityRead } from 'vaults-core/midnight/ledger.js';
import type { VaultStartingLedger } from 'vaults-core/midnight/vault-circuits.js';
import type { Committee } from 'vaults-core/midnight/vault-committee.js';

import type { PostgresStore } from '../db/postgres-store.js';
import type { CreationExpected } from './account-creation-checks.js';
import { callStateRoutes } from './call-state-routes.js';
import { companyVaultReads } from './company-vault-reads-and-sends.js';
import { contractHoldersRoutes } from './contract-holders-routes.js';
import { feeRoutes } from './fee-routes.js';
import type { SuperAdminChangesStore } from './super-admin-changes-kept.js';
import { vaultCreationRoutes } from './vault-creation-routes.js';

export { VAULT_TX_LIMIT } from './company-vault-reads-and-sends.js';

/** What these routes read about one vault from the chain. */
export interface VaultChain {
  /** The vault's contract state as the indexer serves it, or null when there is none. */
  contractState(vault: Hex): Promise<unknown | null>;
  /** Every vault the company's account lists on the chain, adopted or retired; throws when the chain could not be asked. */
  accountVaults?(account: Hex): Promise<readonly string[]>;
  /** Whether a transaction named by any of these identifiers is on the chain; throws when the chain could not be asked. */
  landed?(identifiers: readonly string[]): Promise<boolean>;
  /** What the vault's ledger holds, read through the vault's own compiled ledger. */
  startingLedgerOf(state: unknown): VaultStartingLedger;
  /** One block's view of the company account and the ledger parameters, for a proposal to be raised or approved on. */
  accountCallState?(account: Hex): Promise<AccountCallState | null>;
}

/** The company account as one block saw it, for a governed call to be built on. Base64 of the bytes. */
export interface AccountCallState {
  readonly blockHash: string;
  readonly accountState: string;
  readonly parameters: string;
}

export interface CompanyVaultDeps {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly store: SuperAdminChangesStore &
    Pick<PostgresStore, 'ownerOfAddress' | 'superAdminScopeOf' | 'openInvitation'>;
  /**
   * The company as the chain holds it: its account's address, its approval threshold, how many seats it holds, and the
   * threshold of every vault that has its own.
   */
  readonly company: (accountId: string) => Promise<{
    address: Hex;
    threshold: number;
    seats: number;
    vaultThresholds: readonly { vault: Hex; threshold: number }[];
    /** Every vault the account has retired: it still pays out, and takes no money in. */
    retiredVaults: readonly Hex[];
    /** Every proposal open on the chain, by its id. */
    openProposals: readonly Hex[];
  } | null>;
  readonly ledger: Pick<Ledger, 'feeAddedTo'>;
  /**
   * The private registries this deployment's network lists. They are the only contracts, besides the company's own, for
   * whose calls it pays a fee.
   */
  readonly registries?: readonly string[];
  readonly chain: VaultChain;
  /** Every vault circuit's verifying key, as this build compiled it. */
  readonly verifierKeys: () => Promise<ReadonlyMap<string, Uint8Array>>;
  /** The company account's creation circuits, and the verifying keys of the circuits named, as this build compiled them. */
  readonly account: {
    readonly circuits: readonly string[];
    readonly verifierKeys: (circuits: readonly string[]) => Promise<ReadonlyMap<string, Uint8Array>>;
  };
  readonly readers: {
    proven(bytes: Uint8Array): Promise<SubmittedTransaction>;
    finished(bytes: Uint8Array): Promise<SubmittedTransaction>;
  };
  /**
   * Counts the signatures on one contract's committee update that verify under the committee holding it on the chain, at
   * its counter there. It builds no transaction, proves nothing and takes no key.
   */
  readonly committeeChange?: (input: {
    read: AuthorityRead;
    to: Committee;
    signatures: readonly PlaceSignature[];
    label: string;
  }) => Promise<CommitteeSignaturesCounted>;
  /** What a company's creation is read against, for the fee of its deploy and later steps. Absent, none is paid for. */
  readonly creation?: CreationExpected;
  /** Which published version of a contract a state runs; the published list by default. */
  readonly releasedKeys?: (state: unknown, contract: 'account' | 'vault') => ReleasedKeysAnswer;
  readonly now?: () => Date;
  readonly pause?: (ms: number) => Promise<void>;
}

export function companyVaultRoutes(deps: CompanyVaultDeps): express.Router {
  const r = express.Router();
  const reads = companyVaultReads(deps);
  vaultCreationRoutes(r, reads);
  callStateRoutes(r, reads);
  feeRoutes(r, reads);
  contractHoldersRoutes(r, reads);
  return r;
}
