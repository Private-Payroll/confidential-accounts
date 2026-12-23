/**
 * The boundary between the product and Midnight: the Ledger, ProofSystem and CommitmentScheme interfaces and their simulations.
 * Browser entry points import it, so reach `vaults-core/midnight/` only through a dynamic import or the SDK's WebAssembly joins the page.
 */
import { sha256 } from '@noble/hashes/sha2.js';

import type { CommitmentScheme } from './commitment-scheme.js';
import type { Hex, Sealed } from './crypto.js';
import { randomBytes, toHex, utf8 } from './crypto.js';
import type {
  AccountOpening,
  Ledger,
  LedgerAddress,
  LedgerRecord,
  LedgerStatus,
  PaymentsAmong,
  RunProposal,
  SignerRef,
  StateChange,
  TxRef
} from './ledger-port.js';
export { type Circuit, type ProofSystem, SimulatedProofSystem } from './proof-system.js';
import { SIMULATED_COMPANY_CHANGE_MARK } from './simulated-payloads.js';

export { type CommitmentScheme, SimulatedCommitments } from './commitment-scheme.js';
export {
  type AccountOpening,
  ADDRESS_SOURCES,
  type AddressSource,
  type FeeAdded,
  type Ledger,
  type LedgerAddress,
  type LedgerRecord,
  type LedgerStatus,
  type PaymentsAmong,
  type RunProposal,
  type SealedStateAt,
  type SignerRef,
  type StateChange,
  type StateView,
  type TxRef,
  type VaultTxArrival,
  type VaultTxSent,
  type WriteInFlight,
  type WriteStart
} from './ledger-port.js';

/**
 * The value a sealed blob is filed under; both ledgers call it with `[]`, so it is one constant and tells no states apart.
 * Not a commitment the contract holds: never verify against it.
 */
export const viewDigestOf = (assets: readonly { key: string; commitment: Hex }[]): Hex =>
  toHex(
    sha256(
      utf8(
        'account-view:' +
          [...assets]
            .map((a) => `${a.key}=${a.commitment}`)
            .sort()
            .join(',')
      )
    )
  );

/**
 * Simulated state for one account, mirroring the contract's public ledger fields one for one.
 * Its approval marks are `leaf@proposal`, which show who approved where the contract's nullifiers hide it.
 */
interface SimAccount {
  signerLeaves: Set<Hex>;
  threshold: number;
  /** Thirty-two random bytes in the spelling a chain contract address has, handed out once at `open`; nothing here is durable. */
  address: string;
  /** The account's asset blinding, so `status()` reports the opaque keys a chain would. */
  assetBlinding: Hex;
  /** Every approval mark ever given, kept after its proposal closes, so a raise again with one salt counts a signer once. */
  spentApprovals: Set<string>;
  /** Every open proposal, keyed by its blinded id; settling one burns no approvals given to another. */
  openProposals: Map<
    Hex,
    {
      payloadHash: Hex;
      change: Hex;
      approvals: Set<string>;
      /** The vault the proposal concerns, kept because the simulation has no salt to recompute its id from at spend time. */
      vault: Hex;
    }
  >;
  /**
   * The window of every open run, as the contract's proposal record holds it; governance rounds have no row.
   * The chain's closing rules on it (`cancel`, `closeDeadProposal`) are not enforced here: this layer has no clock.
   */
  runWindows: Map<Hex, { opensAt: bigint; closesAt: bigint }>;
  /** The vaults given their own threshold, as the contract's `thresholds`; empty on a new account, absence meaning inherit. */
  vaultThresholds: Map<Hex, number>;
  /** Every movement settled, as blinded commitments; nothing in the simulation writes it, so it stays empty. */
  movements: Set<Hex>;
  /* One ciphertext per key epoch, as the real store keeps them, so a test cannot pass on behaviour the store lacks. */
  sealedStates: Map<number, Sealed>;
  keyEpoch: number;
  updatedAt: string;
}

/**
 * What an invitee's device holds to take the seat an approved invitation names.
 * The coin secret key is the wallet's own; on the chain it never leaves the wallet's proof.
 */
export interface InvitedSeat {
  readonly proposalId: Hex;
  readonly coinSecretKey: Hex;
  readonly addressSalt: Hex;
  readonly signerPublicKey: Hex;
  readonly blinding: Hex;
  readonly scope: Hex;
  /** The threshold the invitation sets once the seat is taken; 0 keeps the one in force. */
  readonly newThreshold: number;
}

/** The ledger locally and without consensus, refusing the sequences the chain refuses; it cannot say whether a circuit proves. */
export class SimulatedLedger implements Ledger {
  /** Nothing this class writes has ever been near a chain, and it says so itself. */
  readonly wiring = 'simulated' as const;
  private accounts = new Map<string, SimAccount>();
  constructor(
    /** Must be the scheme `AccountService` uses, with no default, so the answer comes from one place. */
    private commitments: CommitmentScheme
  ) {}

  /** The scheme this ledger was handed, so a test can check the ledger and scheme were built as a pair. */
  get scheme(): CommitmentScheme {
    return this.commitments;
  }

  async open(accountId: string, opening: AccountOpening): Promise<TxRef> {
    if (this.accounts.has(accountId)) throw new Error('account is already open on this ledger');
    if (opening.threshold < 1 || opening.threshold > opening.signerLeaves.length) {
      throw new Error(`threshold ${opening.threshold} is not valid for ${opening.signerLeaves.length} signers`);
    }
    const at = new Date().toISOString();
    this.accounts.set(accountId, {
      signerLeaves: new Set(opening.signerLeaves),
      threshold: opening.threshold,
      /* Sixty-four lower-case hex characters, the chain's spelling of a contract address. */
      address: toHex(randomBytes(32)),
      assetBlinding: opening.assetBlinding,
      // Empty, exactly as the contract's constructor leaves `proposals`.
      openProposals: new Map(),
      // Empty, as the contract's constructor leaves `approvals`.
      spentApprovals: new Set(),
      // Empty, exactly as the contract's constructor leaves `thresholds`.
      vaultThresholds: new Map(),
      // Empty, as the contract's constructor leaves `proposals`.
      runWindows: new Map(),
      movements: new Set(),
      sealedStates: new Map([[opening.sealedState.keyEpoch, opening.sealedState.sealed]]),
      keyEpoch: opening.sealedState.keyEpoch,
      updatedAt: at
    });
    return this.ref(at);
  }

  /** The address assigned at `open`; it is forgotten when this process ends, so `AccountService.create` writes it down. */
  async address(accountId: string): Promise<LedgerAddress | null> {
    const a = this.accounts.get(accountId);
    /* Said, because the shape cannot say it: data sealed under an invented address loses its key once a contract is deployed. */
    return a ? { value: a.address, source: 'simulated' } : null;
  }

  async status(accountId: string): Promise<LedgerStatus | null> {
    const a = this.accounts.get(accountId);
    if (!a) return null;
    return {
      // The account keeps no books, so there are no per-asset commitments to report.
      assets: [],
      openProposals: [...a.openProposals.entries()]
        .map(([id, p]) => ({ id, change: p.change, approvals: p.approvals.size }))
        .sort((x, y) => x.id.localeCompare(y.id)),
      threshold: a.threshold,
      /* Sorted, so two reads of an unchanged account answer the same. */
      vaultThresholds: [...a.vaultThresholds.entries()]
        .map(([vault, threshold]) => ({ vault, threshold }))
        .sort((x, y) => x.vault.localeCompare(y.vault)),
      signerCount: a.signerLeaves.size,
      /* Always zero and empty: nothing here writes `movements` or retires a vault; never point a payment detector at this class. */
      movementCount: a.movements.size,
      retiredVaults: []
    };
  }

  /** Answers `known: false`: this class records no payments, and an empty `paid` would say nobody was paid. */
  async paidAmong(accountId: string, _leaves: Hex[]): Promise<PaymentsAmong | null> {
    const a = this.accounts.get(accountId);
    if (!a) return null;
    return { known: false, paid: [] };
  }

  /** This class records no payments, so it answers that it does not know; see `paidAmong`. */
  async paidOnceAmong(accountId: string, _nonces: Hex[]): Promise<PaymentsAmong | null> {
    const a = this.accounts.get(accountId);
    if (!a) return null;
    return { known: false, paid: [] };
  }

  async holdsSigner(accountId: string, leaf: Hex): Promise<boolean | null> {
    const a = this.accounts.get(accountId);
    return a ? a.signerLeaves.has(leaf) : null;
  }

  async propose(
    accountId: string,
    payloadHash: Hex,
    change: StateChange,
    by: SignerRef,
    vault: Hex,
    _raiseBy?: bigint
  ): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    /*
     * A governance proposal names no vault, as the contract refuses one: with a vault it would mint the id a run mints,
     * with no payment window, so a payment could be recorded against it and `cancel` could not stop it.
     */
    if (vault !== this.commitments.noVault()) {
      throw new Error(
        'a governance round cannot name a vault: it would mint the same id a payroll run ' +
          'mints, with no payment window, which recordPayment can pay and cancel cannot stop.'
      );
    }
    const id = this.commitments.proposalId(payloadHash, change.salt, vault);
    /* The payload is kept beside the change: without the salt at spend time the simulation compares the payload, not the id. */
    return this.openProposal(a, id, payloadHash, this.changeCommitmentOf(a, change), by, vault);
  }

  async proposeCompanyChange(
    accountId: string,
    payloadHash: Hex,
    salt: Hex,
    by: SignerRef,
    _raiseBy?: bigint
  ): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    const vault = this.commitments.noVault();
    const id = this.commitments.proposalId(payloadHash, salt, vault);
    return this.openProposal(a, id, payloadHash, SIMULATED_COMPANY_CHANGE_MARK, by, vault);
  }

  /**
   * Opens a proposal with `stored` beside it, refusing an id already open; the raise counts as the raiser's approval.
   * The raiser's mark is added unchecked, as the contract adds it, so raising again with the same salt counts once more.
   */
  private openProposal(a: SimAccount, id: Hex, payloadHash: Hex, stored: Hex, by: SignerRef, vault: Hex): TxRef {
    if (a.openProposals.has(id)) throw new Error('that proposal is already open');
    const raiser = `${by.leaf}@${id}`;
    a.spentApprovals.add(raiser);
    a.openProposals.set(id, { payloadHash, change: stored, approvals: new Set([raiser]), vault });
    return this.touch(a);
  }

  /**
   * Raises a payroll run as the contract's run branch does: a `runPayload` id, a `runWindows` row and a real vault.
   * Nothing here pays against the id: a green run through this class does not show that a vault could spend it.
   */
  async proposeRun(
    accountId: string,
    run: RunProposal,
    change: StateChange,
    by: SignerRef,
    _raiseBy?: bigint
  ): Promise<TxRef & { proposalId: Hex }> {
    const a = this.requireSigner(accountId, by);

    /* Refused here as on chain, so a person gets a sentence before a fee: a run with no payees, a window that ends first. */
    if (run.payees < 1n) throw new Error('a payroll run needs at least one payee');
    if (run.opensAt >= run.closesAt) {
      throw new Error(
        `this run's window closes at ${run.closesAt} and opens at ${run.opensAt}, ` +
          'so no payment could ever fall inside it'
      );
    }
    /* As `MidnightLedger` refuses it: block time is seconds, and a millisecond window opens in the year 56000. */
    if (run.closesAt > 32_503_680_000n) {
      throw new Error(
        `this run's window closes in the year ${new Date(
          Number(run.closesAt) * 1000
        ).getUTCFullYear()}, which is not a time in seconds. Block time is seconds since the ` +
          'Unix epoch, not milliseconds.'
      );
    }
    /* A run raised at `noVault()` could never be paid: a vault recomputes the id from its own address (`runIdOf`). */
    if (run.vault === this.commitments.noVault()) {
      throw new Error(
        'a payroll run must name the vault that will pay it: the vault is folded into the ' +
          'proposal id and recordPayment recomputes the id from it, so a run raised at the ' +
          'no-vault sentinel is one no vault can ever present.'
      );
    }

    const payloadHash = this.commitments.runPayload(
      run.root,
      run.payees,
      run.opensAt,
      run.closesAt,
      run.required ?? 0n
    );
    const id = this.commitments.proposalId(payloadHash, change.salt, run.vault);

    /*
     * The raise counts as the raiser's approval. The contract counts a run's raiser only when their rights let them
     * approve on the run's vault; this simulation holds no rights, so every raiser here may approve and is counted.
     */
    this.openProposal(a, id, payloadHash, this.changeCommitmentOf(a, change), by, run.vault);
    /* The window's row is what tells a run from a governance round, as on chain. */
    a.runWindows.set(id, { opensAt: run.opensAt, closesAt: run.closesAt });
    return { ...this.touch(a), proposalId: id };
  }

  /** A run's approved window, or `undefined` when that id is not a run; off the `Ledger` interface, as `publicView` is. */
  runWindowOf(accountId: string, proposalId: Hex): { opensAt: bigint; closesAt: bigint } | undefined {
    return this.accounts.get(accountId)?.runWindows.get(proposalId);
  }

  async approve(accountId: string, proposalId: Hex, by: SignerRef): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    const p = a.openProposals.get(proposalId);
    if (!p) throw new Error('there is no open proposal with that id');
    /* `leaf@proposal` where the contract burns `approvalNullifier`; kept for the account's life, across a close. */
    const nullifier = `${by.leaf}@${proposalId}`;
    if (a.spentApprovals.has(nullifier)) throw new Error('you have already approved this proposal');
    a.spentApprovals.add(nullifier);
    p.approvals.add(nullifier);
    return this.touch(a);
  }

  async cancel(accountId: string, proposalId: Hex, by: SignerRef): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    if (!a.openProposals.has(proposalId)) {
      throw new Error('there is no open proposal with that id');
    }
    a.openProposals.delete(proposalId);
    /* A window outliving its proposal would mark an id no longer open as a run; the contract's `closeProposal` drops it too. */
    a.runWindows.delete(proposalId);
    return this.touch(a);
  }

  /**
   * Takes the seat an approved invitation names, as the contract's `seatInvited`: the leaf is built here, never handed in.
   * Refuses a leaf already seated, an unapproved invitation, and a threshold not a whole number or above the seats.
   */
  async seatInvited(accountId: string, seat: InvitedSeat): Promise<TxRef> {
    const a = this.accounts.get(accountId);
    if (!a) throw new Error('account is not open on this ledger');
    const address = this.commitments.inviteAddressOf(
      this.commitments.coinPublicKeyOf(seat.coinSecretKey),
      seat.addressSalt
    );
    const approved = this.requireApproved(a, seat.proposalId);
    if (approved.payloadHash !== this.commitments.signerInvitePayload(address, seat.scope, seat.newThreshold)) {
      throw new Error('that proposal does not invite this wallet with these rights');
    }
    const leaf = this.commitments.signerLeaf(seat.signerPublicKey, seat.blinding, seat.scope);
    if (a.signerLeaves.has(leaf)) throw new Error('that signer is already on this account');
    /* The contract's `Uint<64>` keeps the range its type holds; a `number` here keeps it by this check. */
    if (!Number.isSafeInteger(seat.newThreshold) || seat.newThreshold < 0) {
      throw new Error('the threshold an invitation sets must be a whole number; 0 keeps the one in force');
    }
    if (seat.newThreshold !== 0 && a.signerLeaves.size + 1 < seat.newThreshold) {
      throw new Error('the threshold an invitation sets cannot exceed the signers seated once it is taken');
    }
    a.signerLeaves.add(leaf);
    if (seat.newThreshold !== 0) a.threshold = seat.newThreshold;
    a.openProposals.delete(seat.proposalId);
    return this.touch(a);
  }

  async removeSigner(
    accountId: string,
    removedLeaf: Hex,
    retirement: Hex,
    proposalId: Hex,
    by: SignerRef
  ): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    const approved = this.requireApproved(a, proposalId);
    if (approved.payloadHash !== this.commitments.signerRemovePayload(removedLeaf, 0, retirement)) {
      throw new Error('that proposal is not for this removal');
    }
    if (!a.signerLeaves.has(removedLeaf)) throw new Error('that leaf is not on this account');
    /* Refused before the removal, where the contract checks after: an account below its threshold could never approve again. */
    if (a.signerLeaves.size - 1 < a.threshold) {
      throw new Error(
        `that would leave ${a.signerLeaves.size - 1} signers against a threshold of ` +
          `${a.threshold}, and the account could never approve anything again`
      );
    }

    a.signerLeaves.delete(removedLeaf);
    a.openProposals.delete(proposalId);
    return this.touch(a);
  }

  async setThreshold(accountId: string, newThreshold: number, proposalId: Hex, by: SignerRef): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    const approved = this.requireApproved(a, proposalId);
    if (approved.payloadHash !== this.commitments.signerThresholdPayload(newThreshold)) {
      throw new Error('that proposal is not for this threshold');
    }
    /* `Number.isInteger` as `setVaultThreshold` has it, so the two floors are spelled alike. */
    if (!Number.isInteger(newThreshold) || newThreshold < 1) {
      throw new Error('the threshold must be at least one');
    }
    /* A threshold above the seated signers would leave an account that can never approve anything again. */
    if (newThreshold > a.signerLeaves.size) {
      throw new Error(
        `the threshold cannot exceed the ${a.signerLeaves.size} signers on this account, ` +
          'or one signer could seat their own'
      );
    }

    a.threshold = newThreshold;
    /* Other open proposals keep their approvals and are measured against the new threshold when they settle. */
    a.openProposals.delete(proposalId);
    return this.touch(a);
  }

  /**
   * Gives one vault its own threshold, as the contract's `setVaultThreshold` does.
   * Measured against the account's threshold (the proposal names `noVault()`), so a vault's lowered bar never lowers itself.
   */
  async setVaultThreshold(
    accountId: string,
    vault: Hex,
    newThreshold: number,
    proposalId: Hex,
    by: SignerRef
  ): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    const approved = this.requireApproved(a, proposalId);
    if (approved.payloadHash !== this.commitments.vaultThresholdPayload(vault, newThreshold)) {
      throw new Error('that proposal does not authorise this vault threshold');
    }
    /* Zero would authorise anything: `approvals >= 0` holds before anybody approves. */
    if (!Number.isInteger(newThreshold) || newThreshold < 1) {
      throw new Error('a vault threshold of zero would authorise anything');
    }
    /* The contract also refuses a bar above the seats or past the policy bar; this simulation checks neither. */
    a.vaultThresholds.set(vault, newThreshold);
    a.openProposals.delete(proposalId);
    return this.touch(a);
  }

  async fetch(accountId: string, keyEpoch: number): Promise<LedgerRecord | null> {
    const a = this.accounts.get(accountId);
    if (!a) return null;
    const sealedState = a.sealedStates.get(keyEpoch);
    if (!sealedState) {
      throw new Error(
        `no sealed state for "${accountId}" at key epoch ${keyEpoch}. The account record names ` +
          'a key epoch the state store holds nothing under, so the two disagree about which ' +
          'viewing key is current.'
      );
    }
    return { commitment: this.viewDigest(a), sealedState, updatedAt: a.updatedAt };
  }

  /** Everything an outside observer could see. Used to prove the isolation claim. */
  publicView() {
    return {
      commitments: [...this.accounts.entries()].map(([accountId, a]) => ({
        accountId,
        commitment: this.viewDigest(a),
        updatedAt: a.updatedAt
      })),
      /* No settlements: nothing settles at the account; the threshold and counts shown are public on chain by design. */
      proposals: [...this.accounts.entries()].flatMap(([accountId, a]) =>
        [...a.openProposals.entries()].map(([id, p]) => ({
          accountId,
          id,
          approvalCount: p.approvals.size,
          threshold: a.threshold
        }))
      )
    };
  }

  describe() {
    return 'SimulatedLedger (local, no consensus)';
  }

  /** The change commitment, under the same scheme the client uses. */
  private changeCommitmentOf(a: SimAccount, c: StateChange): Hex {
    return this.commitments.changeCommitment(
      this.commitments.assetKey(c.asset, a.assetBlinding),
      c.amount,
      c.batchDigest,
      c.salt
    );
  }

  /** The contract's `requireApproved`: open and past the threshold, returning what was approved. */
  private requireApproved(a: SimAccount, proposalId: Hex): { payloadHash: Hex; change: Hex } {
    const p = a.openProposals.get(proposalId);
    if (!p) throw new Error('there is no open proposal with that id');
    /*
     * The bar is the account's threshold, never a vault's, as in the contract's `requireApproved`: every caller is governance.
     * Unlike the contract this never re-derives the id with `noVault()` folded in; it compares the payload hash.
     */
    const bar = a.threshold;
    if (p.approvals.size < bar) {
      throw new Error(`not enough approvals yet: ${p.approvals.size} of ${bar}`);
    }
    /* The governance methods compare the payload; the change half has no reader. */
    return { payloadHash: p.payloadHash, change: p.change };
  }

  private requireSigner(accountId: string, by: SignerRef): SimAccount {
    const a = this.accounts.get(accountId);
    if (!a) throw new Error('account is not open on this ledger');
    // The contract proves membership with a Merkle path and never learns which leaf; here it is a set lookup.
    if (!a.signerLeaves.has(by.leaf)) throw new Error('not a signer on this account');
    return a;
  }

  /** The value `fetch` and `publicView` file the account under: one constant, never a commitment the contract holds. */
  private viewDigest(_a: SimAccount): Hex {
    // Through `viewDigestOf`, so what an observer sees has one definition.
    return viewDigestOf([]);
  }

  private touch(a: SimAccount): TxRef {
    const at = new Date().toISOString();
    a.updatedAt = at;
    return this.ref(at);
  }

  private ref(at: string): TxRef {
    return { ref: 'sim:' + toHex(randomBytes(8)), at };
  }
}
