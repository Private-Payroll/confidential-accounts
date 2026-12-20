/** What a vault client reads from the chain and its note pool: balances, reconciliation and the decoded ledger. */
import type { Ledger9ContractProviders } from '@midnightntwrk/midnight-js-contracts';

import type { Contract as Vault, Ledger as VaultState } from '../../contracts/managed-vault/contract/index.js';
import type { Hex } from '../core/crypto.js';
import { fromHex } from '../core/crypto.js';
import { messageOf } from '../core/what-was-thrown.js';
import { contractStateAt } from './contract-state-at.js';
import { poolAgainstChain } from './pool-against-chain.js';
import { heldOf, PublicBalanceUnreadable, type PublicHolding, publicHoldingsOf } from './public-balance.js';
import { assertVaultLedgerIsThisBuilds } from './vault-ledger-shape.js';
import type { NotePool } from './vault-note-pool.js';
import type { Note } from './vault-notes.js';
import { commitmentForNote } from './vault-recovery.js';
import { VaultChainUnreadable, VaultPoolDisagreesWithChain } from './vault-refusals.js';

export const NOTHING_MOVED = 'Nothing was proved or sent, and no money moved.';
/** Why no deposit goes into a vault whose own ledger carries its retired mark, and what to do instead. */
const VAULT_RETIRED =
  'this vault has been retired, so it takes no more money: the vault itself refuses a deposit once it is ' +
  `retired, even after it is adopted again. ${NOTHING_MOVED} Put the money into another of the company's vaults.`;

export abstract class VaultChainReads {
  protected abstract providers: () => Promise<Ledger9ContractProviders<Vault<unknown>>>;
  protected abstract pool: NotePool;

  /**
   * Sums one token only after the whole pool reconciles with the chain: a disagreement or an unreadable chain refuses,
   * because a stale number shown beside a caveat is worse than none; a caller that cannot handle a refusal is the defect.
   */
  async balance(vaultAddress: string, token: Hex): Promise<bigint> {
    const { notes } = await this.pool.load(vaultAddress);
    await this.reconcile(vaultAddress, notes);
    return notes.filter((n: Note) => n.token === token).reduce((a, n) => a + n.value, 0n);
  }

  /**
   * The chain's own balance of one public token, read from the contract state as its latest action left it, not by the indexer's balance query, which answers the deploy's.
   * A read, not a reconciliation: zero is an answer and an unreadable state is VaultChainUnreadable. For a person deciding, not a pre-flight for payout.
   */
  async unshieldedBalance(vaultAddress: string, token: Hex): Promise<bigint> {
    return heldOf(await this.unshieldedHoldings(vaultAddress), token);
  }

  /** Every public token the vault holds now; a token the list omits is held at zero, and an unreadable state is VaultChainUnreadable, never an empty list. */
  async unshieldedHoldings(vaultAddress: string): Promise<PublicHolding[]> {
    const providers = await this.providers();
    const ask = providers?.publicDataProvider?.queryContractState;
    if (typeof ask !== 'function') {
      throw new VaultChainUnreadable(
        vaultAddress,
        "this provider bundle cannot read a contract's state, so nothing here can say what the chain holds " +
          'for this contract',
        'public-balance'
      );
    }

    let state: unknown;
    try {
      /* No block named: the indexer answers the state its latest action left. */
      state = await contractStateAt(providers.publicDataProvider, vaultAddress);
    } catch (cause) {
      throw new VaultChainUnreadable(vaultAddress, `the read itself failed: ${messageOf(cause)}`, 'public-balance');
    }

    if (state == null) {
      throw new VaultChainUnreadable(
        vaultAddress,
        'the indexer has no state for this address, so it has not said what the contract holds yet. That is ' +
          'does not mean the vault is empty',
        'public-balance'
      );
    }

    try {
      return publicHoldingsOf(state);
    } catch (cause) {
      if (cause instanceof PublicBalanceUnreadable) {
        throw new VaultChainUnreadable(vaultAddress, cause.message, 'public-balance');
      }
      throw cause;
    }
  }

  /**
   * Throws on any disagreement between the pool and the vault's on-chain note set, with no boolean, so a caller sees which notes differ.
   * Commitments come from the vault contract's own pure circuits, so the rule exists once.
   */
  private async reconcile(vaultAddress: string, notes: Note[]): Promise<void> {
    const onChain = await this.chainNotes(vaultAddress);
    const { pureCircuits } = await import('../../contracts/managed-vault/contract/index.js');

    /* The commitment composition is imported from vault-recovery.ts, which proposes rebuilt notes with the same one, never spelled out again. */
    const commitmentOf = (n: Note): Hex => commitmentForNote(pureCircuits, vaultAddress as Hex, n);

    /* The comparison is poolAgainstChain's, as on a signer's device; only the reading of the chain and the wording are here. */
    const verdict = poolAgainstChain(
      notes.map((n) => ({ note: n, commitment: commitmentOf(n) })),
      { has: (c) => onChain.member(fromHex(c as Hex)), size: onChain.size() }
    );

    if (verdict.of === 'pool-claims-more') {
      const { missing } = verdict;
      /* The pool claims money the chain will not honour: each such note would be offered to a payment and refused. */
      const overstated = missing.reduce((a, n) => a + n.value, 0n);
      throw new VaultPoolDisagreesWithChain(
        vaultAddress,
        `${missing.length} of ${notes.length} note(s) in this pool are NOT in the vault's ` +
          `on-chain set, worth ${overstated} between them. The pool claims MORE than the chain ` +
          'will honour, and every one of those notes would be refused at payment time. ' +
          `Unknown to the chain: ${missing.map((n) => n.nonce).join(', ')}`
      );
    }

    if (verdict.of === 'counts-differ') {
      /* The pool names one note more than once, so a balance summed from it counts money twice. */
      throw new VaultPoolDisagreesWithChain(
        vaultAddress,
        `this pool holds ${verdict.poolHolds} note(s) and names one of them more than once, so it counts money ` +
          'twice. Rebuild the pool from the chain with replayVault.'
      );
    }
    /* A note the chain holds and the pool does not is ignored: anyone may deposit, and a coin whose opening never reached this pool is spendable by nobody. */
  }

  /** The vault's note set as the chain holds it, or VaultChainUnreadable; forADeposit also refuses a retired vault. */
  protected async chainNotes(vaultAddress: string, forADeposit = false): Promise<VaultState['notes']> {
    return (await this.chainLedger(vaultAddress, forADeposit)).notes;
  }

  /** The vault's ledger as the compiled contract decodes it; forADeposit also refuses a retired vault. */
  protected async chainLedger(vaultAddress: string, forADeposit: boolean): Promise<VaultState> {
    const providers = await this.providers();

    let state: Awaited<ReturnType<typeof contractStateAt>>;
    try {
      state = await contractStateAt(providers.publicDataProvider, vaultAddress);
    } catch (cause) {
      throw new VaultChainUnreadable(vaultAddress, `the read itself failed: ${messageOf(cause)}`);
    }
    if (!state) {
      /* Not "the vault holds nothing": a state the node finalised can read as absent to the indexer a moment later. */
      throw new VaultChainUnreadable(vaultAddress, 'the indexer returned no state for this address');
    }

    /* The shape is checked before any field is read: fields are addressed by position, so a vault from another build would answer about whatever sits there. */
    await assertVaultLedgerIsThisBuilds(state);

    let parsed: VaultState;
    try {
      const { ledger: readVault } = await import('../../contracts/managed-vault/contract/index.js');
      parsed = readVault(state.data);
    } catch (cause) {
      throw new VaultChainUnreadable(vaultAddress, `the state did not decode: ${messageOf(cause)}`);
    }

    if (forADeposit && parsed.retired) throw new Error(VAULT_RETIRED);
    return parsed;
  }
}
