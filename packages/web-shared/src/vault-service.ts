import type { Hex } from '../../../src/core/crypto.js';
import type { Committee } from '../../../src/midnight/vault-committee.js';

/**
 * What the company's service answers for one vault's chain route: the service's own read, shown only, never an answer to
 * whether money may go in or out (`vaultFundableHere` is that).
 */
export interface ServedVaultChain {
  readonly vault: Hex;
  readonly onChain: boolean;
  readonly state?: string;
  readonly notes?: readonly Hex[];
  readonly everCreated?: readonly string[];
  readonly authority?: {
    readonly committee: readonly { tag: string; value: string }[];
    readonly threshold: number;
    readonly counter: string;
    readonly shape: string;
  } | null;
  readonly committee?: Committee | null;
  /** Whether the vault is held by the same keys, at the same threshold, as the company's account: shown, never a gate on money. */
  readonly heldByCommittee?: boolean;
  /** Base64 of the deploy the vault's address was made from, as the service kept it when it sent it. */
  readonly deployed?: string | null;
  /** Whether the service reads the vault's first secret as set with every sealed copy written. */
  readonly started?: boolean;
  readonly notesFromThisBuild?: boolean;
  readonly notesWhy?: string;
}

/** What the service answered for one step of a vault's start it sent. */
interface StartStepSent {
  readonly txRef: string;
  readonly transactionHash?: string | null;
}

/** The company vault routes, as the page calls them: the router `companyVaultRoutes` (`src/server/company-vaults.ts`) builds them from its route files. */
export interface VaultService {
  deploy(tx: string): Promise<{ vault: Hex; txRef: string }>;
  handover(vault: Hex, tx: string): Promise<{ txRef: string }>;
  chain(vault: Hex): Promise<ServedVaultChain>;
  deposit(vault: Hex, tx: string): Promise<{ txRef: string; transactionHash: string | null }>;
  /**
   * Sends a public deposit into the vault, fee paid; the service reads the token and amount from the transaction and
   * refuses one that is not exactly one public token, a positive amount of it, into this vault.
   */
  depositPublicly?(vault: Hex, tx: string): Promise<{ txRef: string; transactionHash: string | null }>;
  /**
   * One block's view of the vault and the company's account, as the service reads it; the page reads its block on
   * the device instead (`chainAtOneBlockHere`).
   */
  payoutState(vault: Hex): Promise<{
    vault: Hex;
    account: Hex;
    blockHash: string;
    vaultState: string;
    zswapState: string;
    parameters: string;
    accountState: string;
  }>;
  payout(vault: Hex, tx: string): Promise<{ txRef: string; transactionHash: string | null }>;
  /** Sends a merge of the vault's own notes, with the network fee paid for it. It moves nothing out of the vault. */
  merge(vault: Hex, tx: string): Promise<{ txRef: string; transactionHash: string | null }>;
  /** Sends a public payment out of the vault, with the network fee paid for it. */
  payoutPublicly(vault: Hex, tx: string): Promise<{ txRef: string; transactionHash: string | null }>;
  /**
   * A step of the vault's start on the company's account, proved on this device: a round approved, the adoption
   * carried out, or an adoption past its time closed. Each round is raised with its record (`VaultStartProposals`).
   */
  startAccountCall?(
    vault: Hex,
    body: { tx: string; step: 'adoption' | 'secret-run'; call: 'approve' | 'adopt' | 'closeDeadProposal' }
  ): Promise<StartStepSent>;
  /** The vault's first secret set under its approved run. */
  startSecret?(vault: Hex, tx: string): Promise<StartStepSent>;
  /** One signer's sealed copy of the secret written, by its place in the approved tree. */
  startCopy?(vault: Hex, tx: string, place: number): Promise<StartStepSent>;
}
