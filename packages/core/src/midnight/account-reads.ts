/** What a company's account contract holds on the chain, read through the indexer by the compiled contract's own reader. */
import { countIn } from 'midnight-identity/profile/account-count';
import type { Ledger } from 'vaults-contracts/account';

import { type Hex, toHex } from '../core/crypto.js';
import { contractStateAt } from './contract-state-at.js';
import type { FeeSponsor, MidnightConfig, SealedStateStore } from './ledger.js';
import type { MaintenanceAuthorityChoice } from './partial-contract.js';
import type { AccountProviders } from './providers.js';
import type { RetryOptions } from './retry.js';

/** A 32-byte zero, for an argument a circuit takes and does not read; `persistentCommit` never yields it. */
export const ZERO_32: Hex = '00'.repeat(32);

/** The head an account's roles hold under the anchor's own `key`: thirty-two zero bytes before the first anchor. */
export const anchorHeadOf = (roles: Pick<Ledger['signerRoles'], 'member' | 'lookup'>, key: Uint8Array): Hex =>
  roles.member(key) ? toHex(roles.lookup(key)) : ZERO_32;

/** What the steps read of an account's state at one moment. */
export interface ContractStateRead {
  readonly assets: { key: string; commitment: Hex }[];
  readonly openProposals: { id: Hex; change: Hex; approvals: number }[];
  readonly threshold: bigint;
  readonly vaultThresholds: { vault: Hex; threshold: number }[];
  readonly signerCount: bigint;
  readonly movementCount: bigint;
  readonly retiredVaults: Hex[];
  /** The record anchor's head the account holds now (zero bytes before the first), carried by every raise. */
  readonly anchorHead: Hex;
  readonly updatedAt: string;
}

export class AccountReads {
  constructor(
    protected cfg: MidnightConfig,
    protected sponsor: FeeSponsor,
    protected blobs: SealedStateStore,
    /** Resolves an account id to its deployed contract address. */
    protected addressOf: (accountId: string) => Promise<string | null>,
    /** Built once by `midnightProviders()`; lazy, so building this needs no node. */
    protected providers: () => Promise<AccountProviders>,
    /** Only for a process that deploys; a client that calls an existing account holds none of it. */
    protected deployment?: {
      /** Where a new account's address is recorded, so `addressOf` finds it on the next call. */
      register: (accountId: string, address: string) => Promise<void>;
      /** Set where companies are made on their founding signer's device, which is every chain deployment. */
      fromTheFoundingSigner?: true;
      /** The maintenance authority a deploy from this process would give the account. */
      maintenanceAuthority?: MaintenanceAuthorityChoice;
      /** Passed through so a script keeps its own logging. */
      retry?: RetryOptions;
    }
  ) {}

  /** The account's ledger as the compiled contract reads it from the indexer now, or null with no state. */
  protected async ledgerAt(address: string): Promise<Ledger | null> {
    const { ledger: readLedger } = await import('vaults-contracts/account');
    const providers = await this.providers();
    const state = await contractStateAt(providers.publicDataProvider, address);
    return state === null ? null : readLedger(state.data);
  }

  /** The account's `movements` set, or null when it is not on this ledger. */
  protected async movementsOf(accountId: string): Promise<Ledger['movements'] | null> {
    const address = await this.addressOf(accountId);
    if (!address) return null;
    return (await this.ledgerAt(address))?.movements ?? null;
  }

  /**
   * A signer leaf the contract will not seat, refused before a fee is paid: an unusable founding seat could never be
   * replaced. The vacancy marker is the compiled contract's own, never restated.
   */
  protected async refuseUnusableLeaf(leaf: Hex, what: string): Promise<void> {
    if (leaf === ZERO_32) {
      throw new Error(
        `${what} is thirty-two zero bytes. Supply a signer leaf that is neither thirty-two ` +
          'zero bytes nor the vacancy marker. The contract refuses this value — it answers ' +
          '"that is not a usable signer leaf", in its constructor for a founding leaf and in ' +
          '`reseatSigner` for a leaf being seated — because thirty-two zero bytes is what an ' +
          'empty slot reads as, so a seat holding it is a seat nothing can ever prove.'
      );
    }
    const { pureCircuits } = await import('vaults-contracts/account');
    if (leaf === toHex(pureCircuits.vacantSlot())) {
      throw new Error(
        `${what} is the vacancy marker itself. Supply a signer leaf that is neither ` +
          'thirty-two zero bytes nor the vacancy marker. The contract refuses this value — it ' +
          'answers "that is not a usable signer leaf", in its constructor for a founding leaf ' +
          'and in `reseatSigner` for a leaf being seated — because the tree uses the marker to ' +
          'mean THIS SLOT IS EMPTY, so seating it makes a slot that is simultaneously taken ' +
          'and free.'
      );
    }
  }

  /** The account's public state now, each collection sorted so two reads of one state compare equal; null with none. */
  protected async readContractState(address: string): Promise<ContractStateRead | null> {
    const { pureCircuits } = await import('vaults-contracts/account');
    const parsed = await this.ledgerAt(address);
    if (parsed === null) return null;
    const anchorKey = pureCircuits.anchorKey();
    return {
      assets: [],
      openProposals: [...parsed.proposals]
        .map(([id, { change }]) => ({
          id: toHex(id),
          change: toHex(change),
          approvals: countIn(parsed.approvalCounts.lookup(id).read())
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      threshold: parsed.threshold,
      vaultThresholds: [...parsed.thresholds]
        .map(([vault, threshold]) => ({ vault: toHex(vault), threshold: countIn(threshold) }))
        .sort((a, b) => a.vault.localeCompare(b.vault)),
      signerCount: parsed.signerLeaves.size(),
      movementCount: parsed.movements.size(),
      retiredVaults: [...parsed.retiredAt].map(([vault]) => toHex(vault)).sort((a, b) => a.localeCompare(b)),
      anchorHead: anchorHeadOf(parsed.signerRoles, anchorKey),
      updatedAt: new Date().toISOString()
    };
  }
}
