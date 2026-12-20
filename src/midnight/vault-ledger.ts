/**
 * The client for the vault contract: its own deployed handle and note pool, with the providers and fee sponsor shared.
 * It never names the account: the vault pins it on chain, and midnight-js fetches each callee when a circuit calls it.
 */
import type { Witnesses as ContextWitnesses } from '@midnightntwrk/compact-js/effect/CompactContext';
import type { CompiledContract } from '@midnightntwrk/compact-js/effect/CompiledContract';
import type { Ledger9ContractProviders } from '@midnightntwrk/midnight-js-contracts';

import type { Contract as Vault, Witnesses } from '../../contracts/managed-vault/contract/index.js';
import type { Hex } from '../core/crypto.js';
import { fromHex } from '../core/crypto.js';
import type { SignerRef, TxRef } from '../core/ledger.js';
import { messageOf } from '../core/what-was-thrown.js';
import { arityFrom, assertArity } from './circuit-arity.js';
import { depositCoinFor, type DepositMoney, depositReferenceOf } from './deposits-on-the-chain.js';
import { paysNoFees } from './fee-seat.js';
import type { FeeSponsor, MidnightConfig } from './ledger.js';
import { type ChainReadIndex, indexForSpend, type NoteEvents } from './note-index.js';
import { type Payee, type PayeeAddress } from './payee-address.js';
import { STEP_LIMITS } from './payment-plan.js';
import { bareColour } from './public-balance.js';
import { type CallPlan, planCall } from './vault-call-plan.js';
import { isCallable } from './vault-call-reads.js';
import type { VaultDeposited, VaultPaid } from './vault-call-results.js';
import { NOTHING_MOVED, VaultChainReads } from './vault-chain-reads.js';
import { changeCoinOf } from './vault-coins.js';
import type { VaultCallResult } from './vault-contract.js';
import { creatingTransactionOf } from './vault-created-in.js';
import { type DepositJournal, noDepositJournal, noPaymentJournal, type PaymentJournal } from './vault-journals.js';
import type { LoadedNotes, NotePool, PoolVersion } from './vault-note-pool.js';
import {
  afterDeposit,
  afterStep,
  type Note,
  notesToSpend,
  paymentsFit,
  type VaultNotes,
  withIndexRead,
  witnessesOver,
  witnessesWithoutAPool
} from './vault-notes.js';
import { nonceSecretFor, type PaysFromAVault, runArgOf, type VaultPayment } from './vault-payment.js';
import { isALostPoolRace } from './vault-pool.js';
import {
  VaultAlreadyHoldsNotes,
  VaultCannotAfford,
  VaultChainUnreadable,
  VaultPoolDisagreesWithChain
} from './vault-refusals.js';
import { notePlaces } from './vault-step-notes.js';

/** Only the notes, so what is sealed is never the load's own bookkeeping. */
const notesOf = (pool: VaultNotes): VaultNotes => ({ notes: pool.notes });

/** What a set of public payments owes per colour, spelled as the balance is read so one token written two ways is one debt. */
const owedPerColour = (payments: readonly { token: Hex; amount: bigint }[]): Map<Hex, bigint> => {
  const owed = new Map<Hex, bigint>();
  for (const p of payments) {
    const colour = bareColour(p.token) as Hex;
    owed.set(colour, (owed.get(colour) ?? 0n) + p.amount);
  }
  return owed;
};

export class VaultLedger extends VaultChainReads implements PaysFromAVault {
  constructor(
    private cfg: MidnightConfig,
    private sponsor: FeeSponsor,
    /**
     * Built once by whoever supplies it, since it is asked twice per call; an unmemoised factory opens a second private-state
     * store and balances with a different wallet handle than the one whose coin key went into the transaction.
     */
    protected providers: () => Promise<Ledger9ContractProviders<Vault<unknown>>>,
    /** The vault's CompiledContract, its witnesses bound per call. NOT the account's. */
    private compiled: CompiledContract<Vault<unknown>, unknown, ContextWitnesses<Vault<unknown>>>,
    protected pool: NotePool,
    /** The vault's compiled artefacts (contracts/managed-vault), not the account's: the arity guard must read the vault's own ABI. */
    private vaultZkConfigPath: string,
    /** Where a private payment records its attempt before the call; without one a private payment is refused by name before proving. */
    private journal: PaymentJournal = noPaymentJournal(),
    /** Where a private deposit records its coin before the call; without one a private deposit is refused by name before proving. */
    private depositJournal: DepositJournal = noDepositJournal()
  ) {
    super();
  }

  /**
   * Witnesses go on the CompiledContract, where the SDK reads them; attached to the found contract they would be inert.
   * The vault's own find is used, since the SDK's would store a signing key under the vault's address.
   */
  private async connect(address: string, witnesses: Witnesses<unknown>) {
    const [{ findDeployedVaultContract }, { withWitnesses }] = await Promise.all([
      import('./vault-contract.js'),
      import('@midnightntwrk/compact-js/effect/CompiledContract')
    ]);
    const compiledContract = withWitnesses(this.compiled, witnesses);
    return findDeployedVaultContract(await this.providers(), { compiledContract, contractAddress: address });
  }

  /** Attempts rather than a deadline, since each is a local read, seal and filing; losing five in a row is a fault another will not mend. */
  private static readonly POOL_WRITE_ATTEMPTS = 5;

  /**
   * Applies a change to the pool as it stands now and retries only a lost race, so another writer's note is carried forward, not erased.
   * The change refuses when it cannot be true, and that refusal is not caught here.
   */
  private async advancePool(
    vaultAddress: string,
    /** What is being recorded, in the product's own words, for the refusal below. */
    what: string,
    /** Called again on each attempt against a fresh load; it must refuse rather than guess when the pool is not the one it belongs to. */
    change: (now: LoadedNotes) => VaultNotes
  ): Promise<void> {
    let lost: unknown;
    for (let attempt = 1; attempt <= VaultLedger.POOL_WRITE_ATTEMPTS; attempt += 1) {
      const now = await this.pool.load(vaultAddress);
      try {
        await this.pool.save(vaultAddress, notesOf(change(now)), now.readAt);
        return;
      } catch (cause) {
        if (!isALostPoolRace(cause)) throw cause;
        lost = cause;
      }
    }
    /* The money has moved and the pool does not record it. */
    throw new Error(
      `${what} could not be recorded in this vault's note pool: another writer filed the next ` +
        `version first on all ${VaultLedger.POOL_WRITE_ATTEMPTS} attempts, each of which read the ` +
        'pool again and applied this change to what it held. **Nothing has been written and ' +
        'nothing has been erased.**\n' +
        'This matters because the money has already moved on chain and the pool is the only ' +
        'record of what a note IS — the chain publishes commitments, which disclose nothing. So ' +
        'the vault now holds money this machine cannot name, and a payment that would reach it is ' +
        'refused.\n' +
        'Stop writing this pool from anywhere else, then rebuild it from the chain and the ' +
        'versions this pool has been written at: reconcileVaultPool in ' +
        'src/midnight/vault-recovery.ts. Losing this race five times running is not three writers ' +
        'being busy, so find what else is writing before running anything that spends.',
      { cause: lost }
    );
  }

  /** Calls a circuit on the vault and submits it; the pool is loaded fresh and read through a getter, so the contract sees it as it stands. */
  private async call(
    address: string,
    circuit: string,
    args: unknown[],
    /**
     * Coin key to encryption key for each payee. It is a transaction option the contract cannot check: a missing key is refused by
     * midnight-js, and a wrong one settles into a coin the payee cannot see.
     */
    encryptionKeys?: Record<string, Hex>,
    /** The notes this call spends in place order, each with the index read just before; applied to this call's copy and never saved. */
    readIndexes?: readonly { note: Note; index: ChainReadIndex }[],
    /** The vault's nonce secret for a circuit that asks for it; without one the witness refuses by name. */
    secret?: Uint8Array
  ): Promise<{ result: VaultCallResult; notes: VaultNotes; spent?: Hex; readAt: PoolVersion }> {
    const loaded = await this.pool.load(address);
    for (const readIndex of readIndexes ?? []) {
      /* An index belongs to the coin it was read for; if the pool holds something else under that nonce it belongs to nothing here. */
      const now = loaded.notes.find((n) => n.nonce === readIndex.note.nonce);
      if (
        !now ||
        now.token !== readIndex.note.token ||
        now.value !== readIndex.note.value ||
        now.createdIn !== readIndex.note.createdIn
      ) {
        throw new Error(
          `the vault's note ${readIndex.note.nonce} changed or left the pool while its place in the ` +
            'chain\x27s commitment tree was being read. Nothing is proved or paid. Pay again, and ' +
            'the note will be chosen and read afresh.'
        );
      }
    }
    /* Only the note whose index was just read keeps one in this copy, so a witness that picks another note refuses it by name. */
    const notes = readIndexes
      ? readIndexes.reduce((pool, r) => withIndexRead(pool, r.note.nonce, r.index), {
          ...loaded,
          notes: loaded.notes.map(({ index: _notReadHere, ...n }) => n)
        } as VaultNotes)
      : loaded;
    const pending: { spending?: Hex } = {};

    /* Bound per call: pending.spending records which note the contract actually took, which a client must not assume. */
    const over = witnessesOver(() => notes, pending, readIndexes?.[0]?.note.nonce);
    const result = await this.submit(
      address,
      planCall(circuit, args, encryptionKeys),
      secret === undefined
        ? over
        : {
            ...over,
            /* Hands the secret over and leaves the private state as it found it. */
            nonceSecret: (ctx: { privateState?: unknown }) => [ctx?.privateState, Uint8Array.from(secret)]
          }
    );

    return { result, notes, spent: pending.spending, readAt: loaded.readAt };
  }

  /** Never loads the pool: the unshielded circuits read no witness, and a separate method keeps the load out of the path. */
  private async callWithoutPool(
    address: string,
    circuit: string,
    args: unknown[]
  ): Promise<{ result: VaultCallResult }> {
    /* No encryption mapping: an unshielded output is public, so the payee's wallet finds it by looking. */
    const result = await this.submit(address, planCall(circuit, args), witnessesWithoutAPool());
    return { result };
  }

  /** Arity, connect and dispatch for both call paths, so the guard the money depends on is written once. */
  private async submit(address: string, plan: CallPlan, witnesses: Witnesses<unknown>): Promise<VaultCallResult> {
    /* Arity is checked against the vault's own ABI and counts circuit arguments only; the transaction context is not one. */
    assertArity(arityFrom(this.vaultZkConfigPath), plan.circuit, plan.args.length);

    const contract = await this.connect(address, witnesses);
    const fn: unknown = Reflect.get(contract.callTx, plan.circuit);
    if (!isCallable(fn)) {
      throw new Error(`the deployed vault has no circuit "${plan.circuit}"`);
    }

    /*
     * The mapping travels in a real transaction context as the first argument, the only place midnight-js reads it.
     * Exactly one circuit call goes in each scope, so one payment is one transaction.
     */
    return this.scopedCall(fn, plan);
  }

  /**
   * Submits one circuit call inside a transaction scope; protected so a test can watch what the SDK is handed,
   * while vault-call-convention.test.ts drives the real scope.
   */
  protected async scopedCall(
    fn: (txCtx: unknown, ...args: unknown[]) => unknown,
    plan: CallPlan
  ): Promise<VaultCallResult> {
    const { withContractScopedTransaction } = await import('@midnightntwrk/midnight-js-contracts');
    return withContractScopedTransaction(
      await this.providers(),
      async (txCtx) => {
        await fn(txCtx, ...plan.args);
      },
      { scopeName: `vault:${plan.circuit}`, additionalCoinEncPublicKeyMappings: plan.mappings }
    );
  }

  private txRef(result: VaultCallResult, by: SignerRef): TxRef {
    /* `by` is taken so a caller decides who is paying; attribution lives in the caller's records, not in the reference. */
    void by;
    return { ref: result.public.txId, at: new Date().toISOString() };
  }

  /**
   * Creates a vault's first pool, and only when the chain says its note set is empty: a non-empty or unreadable set refuses.
   * Run after the deploy and before the first deposit; a vault with no pool must not be offered as a destination for money.
   */
  async openPool(vaultAddress: string): Promise<void> {
    const onChain = await this.chainNotes(vaultAddress);
    const holds = onChain.size();
    if (holds !== 0n) throw new VaultAlreadyHoldsNotes(vaultAddress, holds);
    await this.pool.create(vaultAddress, { notes: [] });
  }

  /**
   * Throws unless the pool agrees with the chain and its notes cover these payments one at a time, since notes do not merge and a sum is not
   * the question. It returns nothing on purpose: a caller that can read a false and carry on would start a run against an unreconciled pool.
   */
  async affordable(
    vaultAddress: string,
    /** The payee is required: its kind decides whether a note or the ledger's public balance is the treasury being asked. */
    payments: readonly { payee: Payee; token: Hex; amount: bigint }[]
  ): Promise<void> {
    if (payments.length === 0) throw new Error('a run with no payments is not a run');

    /* Split by the payee's kind: a mixed run is normal, the pool knows nothing of public tokens and the chain's balance says nothing of notes. */
    const priv = payments.filter((p) => p.payee.kind === 'shielded');
    const pub = payments.filter((p) => p.payee.kind === 'unshielded');

    if (priv.length > 0) {
      try {
        /* Any token reconciles the whole pool; the sum is discarded and paymentsFit asks the real question. */
        await this.balance(vaultAddress, priv[0]!.token);
      } catch (cause) {
        if (cause instanceof VaultChainUnreadable) {
          throw new VaultCannotAfford(
            vaultAddress,
            'chain-unreadable',
            'the chain could not be read, so nothing has confirmed what this vault holds. ' +
              'THIS IS NOT THE CHAIN SAYING NO and it is still not a reason to pay: an ' +
              'unconfirmed balance is one a run would be sized against',
            { cause }
          );
        }
        if (cause instanceof VaultPoolDisagreesWithChain) {
          throw new VaultCannotAfford(
            vaultAddress,
            'pool-disagrees',
            `the pool and the chain disagree, so this vault has no balance. ${cause.message}`,
            { cause }
          );
        }
        throw cause;
      }

      const { notes } = await this.pool.load(vaultAddress);
      try {
        paymentsFit({ notes }, priv);
      } catch (cause) {
        throw new VaultCannotAfford(vaultAddress, 'notes-do-not-cover', messageOf(cause), { cause });
      }
    }

    /* An all-public run never touches the pool, so nothing on its path may require one. */
    for (const [colour, owed] of owedPerColour(pub)) {
      let held: bigint;
      try {
        held = await this.unshieldedBalance(vaultAddress, colour);
      } catch (cause) {
        if (cause instanceof VaultChainUnreadable) {
          throw new VaultCannotAfford(
            vaultAddress,
            'chain-unreadable',
            'the chain could not be read, so nothing has confirmed what this vault holds in ' +
              'public money. THIS IS NOT THE CHAIN SAYING NO, and it is still not a reason to ' +
              'start paying people',
            { cause }
          );
        }
        throw cause;
      }
      if (held < owed) {
        /* Named as a total: the ledger subtracts each output from one number, so an overshoot pays the first payees and not the rest. */
        throw new VaultCannotAfford(
          vaultAddress,
          'public-balance-short',
          `this run pays ${owed} of a public token the chain says this vault holds ${held} of. ` +
            'A public balance is one number the ledger subtracts from, so the payees before ' +
            'the shortfall settle and the ones after do not'
        );
      }
    }
  }

  /**
   * Money arriving, with no approval since nobody needs permission to be paid; the circuit derives the blinding from the coin
   * and the vault's address, so a deposit by anyone makes a note this company can still open.
   */
  async deposit(
    vaultAddress: string,
    /** A token and an amount, not a coin: the coin is made against the vault's deposit key, so no caller hands one in. */
    money: DepositMoney,
    by: SignerRef,
    /** Where to read the creating transaction from when the call reports no hash, which would leave a note nothing can spend. */
    events?: NoteEvents
  ): Promise<VaultDeposited> {
    if (money.value <= 0n) throw new Error('a note of nothing is not a deposit');
    /* The pool and the vault's ledger must read before a line is filed, and the line is filed before the call. */
    await this.pool.load(vaultAddress);
    const onChain = await this.chainLedger(vaultAddress, true);
    const { pureCircuits } = await import('../../contracts/managed-vault/contract/index.js');
    const { coin: note, sender } = depositCoinFor(onChain, pureCircuits, money);
    await this.depositJournal.file(vaultAddress, note, new Date().toISOString());

    const { result } = await this.call(vaultAddress, 'deposit', [
      { nonce: fromHex(note.nonce), color: fromHex(note.token), value: note.value },
      sender,
      depositReferenceOf()
    ]);

    /* Settled before the one pool write, so the note records the transaction it is spent by and nothing between the pool read and the write waits on a network. */
    const recorded = await creatingTransactionOf(result, events, note, vaultAddress);

    /* A crash between the call and this write leaves the pool behind the chain; replayVault (src/midnight/vault-recovery.ts) rebuilds it. */
    /* Read and written now, with the note added to whatever the pool holds, so a writer that advanced it meanwhile is carried forward. */
    await this.advancePool(vaultAddress, "the deposit's note", (now) =>
      afterDeposit(now, {
        ...note,
        ...(recorded.createdIn === undefined ? {} : { createdIn: recorded.createdIn })
      })
    );
    return { ...this.txRef(result, by), ...recorded };
  }

  /**
   * Public money arriving, with no pool in the method at all: an unshielded balance is the chain's own number, so nothing local is read or recovered.
   * A zero deposit and a retired vault are refused before a fee, as the contract does, with a sentence for a person.
   */
  async depositUnshielded(vaultAddress: string, money: { token: Hex; amount: bigint }, by: SignerRef): Promise<TxRef> {
    if (money.amount <= 0n) {
      throw new Error(
        'a deposit of nothing is not a deposit. It moves no money, and the vault refuses it. ' +
          'Nothing was proved or sent.'
      );
    }

    await this.chainNotes(vaultAddress, true);
    const { result } = await this.callWithoutPool(vaultAddress, 'depositUnshielded', [
      fromHex(money.token),
      money.amount
    ]);
    return this.txRef(result, by);
  }

  /**
   * Pays one payee of an approved run; the payee's kind picks the circuit, so no caller can name one kind and supply the other.
   * Refused here before a fee when the pool cannot cover it; the contract refuses too, but without a sentence for a person.
   */
  async payout(
    vaultAddress: string,
    p: VaultPayment,
    by: SignerRef,
    /** The chain's events, where a private payment reads the spent note's index just before it spends; refused by name when absent. */
    events?: NoteEvents,
    /** The vault's nonce secret, from which the payee's coin and the change take their nonces; required for a private payment, never read by a public one. */
    nonceSecret?: Hex
  ): Promise<VaultPaid> {
    /* The payee's network must be this vault's: both address kinds are network-independent bytes, so nothing downstream would notice a wrong chain. */
    const payee = p.payee;
    if (payee.network !== this.cfg.networkId) {
      throw new Error(
        `this payee's address is for ${payee.network} and this vault is on ` +
          `${this.cfg.networkId}. The ${payee.kind === 'shielded' ? 'coin key' : 'user address'}` +
          ' would be accepted either way, so nothing further down would notice.'
      );
    }

    if (payee.kind === 'unshielded') {
      return this.payPublicly(vaultAddress, p, payee.userAddress, by);
    }
    return this.payPrivately(vaultAddress, p, payee, by, events, nonceSecret);
  }

  /**
   * Pays in public money with no pool, note, change or encryption mapping; the account's rulebook is kept through the same account call.
   * The ledger checks sufficiency, so a client-side balance read would only be a third answer to the same question.
   */
  private async payPublicly(
    vaultAddress: string,
    p: VaultPayment,
    userAddress: Hex,
    by: SignerRef
  ): Promise<VaultPaid> {
    const { result } = await this.callWithoutPool(vaultAddress, 'payoutUnshielded', [
      runArgOf(p),
      /* The recipient is the userAddress the dispatch narrowed to; no coin key is in scope in this method. */
      fromHex(userAddress),
      fromHex(p.token),
      p.amount,
      fromHex(p.blinding)
    ]);
    return { ...this.txRef(result, by), kind: 'unshielded' };
  }

  /** A payment in private money — the path this client has always had. */
  private async payPrivately(
    vaultAddress: string,
    p: VaultPayment,
    payee: PayeeAddress,
    by: SignerRef,
    events?: NoteEvents,
    nonceSecret?: Hex
  ): Promise<VaultPaid> {
    if (events === undefined) {
      throw new Error(
        'a private payment spends a note, and a note is spent by its place in the chain\x27s ' +
          'commitment tree, which is read from the chain just before the payment. No source of ' +
          'the chain\x27s events was given, so nothing is proved or paid. Pass the indexer\x27s ' +
          'events to payout and pay again.'
      );
    }
    /* Both before the pool is read or anything is written down. */
    const secret = nonceSecretFor(nonceSecret);
    const run = runArgOf(p);
    const current = await this.pool.load(vaultAddress);
    /* Throws with what the pool holds and names merging when that is the problem; the first note is the one the vault is offered. */
    const [chosen, ...further] = notesToSpend(current.notes, p.token, p.amount);
    if (chosen === undefined) {
      throw new Error(
        `no note was chosen to pay ${p.amount} of ${p.token}, and a private payment spends at least one. ${NOTHING_MOVED}`
      );
    }
    /* Every chosen note's index is read from the chain now, before a fee and a proof; a note or chain that cannot answer stops the payment here. */
    const readIndexes: { note: Note; index: ChainReadIndex }[] = [];
    for (const note of [chosen, ...further]) {
      readIndexes.push({ note, index: await indexForSpend(vaultAddress as Hex, note, events) });
    }

    /* The attempt is written down before the call and this line may not move below it: a journal that throws then stops the payment with nothing spent. */
    await this.journal.record(vaultAddress, {
      spent: { nonce: chosen.nonce, token: chosen.token, value: chosen.value },
      ...(further.length === 0
        ? {}
        : { further: further.map((n) => ({ nonce: n.nonce, token: n.token, value: n.value })) }),
      step: 'payment',
      amount: p.amount,
      attemptedAt: new Date().toISOString()
    });

    const { result, spent } = await this.call(
      vaultAddress,
      'payout',
      [
        run,
        fromHex(payee.coinPublicKey),
        fromHex(p.token),
        p.amount,
        fromHex(p.blinding),
        /* The further notes chosen above, each at the place the chain filed it; an unused place when there are none. */
        notePlaces(
          readIndexes.slice(1).map(({ note, index }) => ({
            nonce: fromHex(note.nonce),
            color: fromHex(note.token),
            value: note.value,
            mt_index: index
          })),
          STEP_LIMITS.paymentNotes - 1
        )
        /* Both halves from one value, so no call site pairs one payee's coin key with another's reading key. */
      ],
      { [payee.coinPublicKey]: payee.encryptionPublicKey },
      readIndexes,
      secret
    );

    if (spent !== undefined && spent !== chosen.nonce) {
      /* The witness hands over only the note it was offered; anything else is a model of the vault this client does not hold. */
      throw new Error(
        `the vault spent note ${spent} first where this payment offered ${chosen.nonce}. The pool cannot be ` +
          'advanced safely; rebuild it from the chain with replayVault before paying again.'
      );
    }
    if (!spent) {
      /* The contract cannot have paid without asking for a note; stop rather than guess at a model of the vault this client does not hold. */
      throw new Error(
        'the vault paid without asking for a note. The pool cannot be advanced safely; ' +
          'rebuild it from the chain with replayVault before paying again.'
      );
    }

    /*
     * The change coin is read from the call's own result, not derived again, so one value names the money;
     * changeCoinOf refuses a state it cannot read rather than recording a payment that kept nothing.
     */
    const kept = changeCoinOf(result.private.nextZswapLocalState, vaultAddress as Hex);

    /* A crash between the call and this write leaves the pool behind the chain; replayVault (src/midnight/vault-recovery.ts) rebuilds it. */
    /*
     * The change is applied to the pool as it stands now, not to the copy the call was made from, so a note another writer filed meanwhile survives;
     * indexes are stripped as `call` does, because a spend reads its index from the chain.
     */
    /* The change note's transaction is settled like a deposit's, before the one pool write; a change recorded without it cannot be spent, so the answer says so. */
    const recorded = kept === undefined ? undefined : await creatingTransactionOf(result, events, kept, vaultAddress);
    await this.advancePool(vaultAddress, "the payment's change note", (now) =>
      afterStep(
        { notes: now.notes.map(({ index: _readAtTheSpend, ...note }) => note) },
        { spent: [spent, ...further.map((n) => n.nonce)], pays: p.amount, kept },
        recorded?.createdIn
      )
    );
    return {
      ...this.txRef(result, by),
      kind: 'shielded',
      spentNote: spent,
      ...(recorded === undefined ? {} : { change: recorded })
    };
  }

  /** For a caller that wants the pool without reaching through the store. */
  async notes(vaultAddress: string): Promise<VaultNotes> {
    return this.pool.load(vaultAddress);
  }

  /** Named so a reader can see what this class does NOT hold. */
  describe(): string {
    return (
      `vault client on ${this.cfg.networkId}, ` +
      `${paysNoFees(this.sponsor) ? 'with no fee payer' : 'with fees paid by the fee payer it was given'}; ` +
      'the account it calls is pinned by the vault on chain, never by this client'
    );
  }
}
