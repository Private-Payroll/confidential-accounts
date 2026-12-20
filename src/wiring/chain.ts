/**
 * The ledger, proof server and commitment scheme the product uses against the real chain; reads always, writes only with a funded pair.
 * Warning: never imported by a module the page loads (it reaches the contract's WebAssembly runtime); one-wiring-point.test.ts holds that.
 */
import { type FinalizedTx, LedgerTransaction } from '@midnightntwrk/midnight-js-types';
import { newestManifestOf } from 'midnight-identity/wallet/released-versions';

import type { Hex } from '../core/crypto.js';
import { NothingWasSent, saysNothingWasSent } from '../core/jobs.js';
import type {
  AccountOpening,
  FeeAdded,
  Ledger,
  LedgerAddress,
  LedgerRecord,
  LedgerStatus,
  PaymentsAmong,
  TxRef,
  VaultTxArrival,
  VaultTxSent,
  WriteInFlight,
  WriteStart
} from '../core/ledger.js';
import { shownAddress, shownAddressesIn } from '../core/networks.js';
import { messageOf } from '../core/what-was-thrown.js';
import { refuseInACompanyTransaction } from '../db/postgres-store.js';
import type { SubmittedTransaction } from '../midnight/account-deploy.js';
import { MidnightCommitments } from '../midnight/commitments.js';
import { FeeRefused } from '../midnight/fee-ceiling.js';
import { type FeeSponsor, type MidnightConfig, MidnightLedger, MidnightProofSystem } from '../midnight/ledger.js';
import {
  type CustomerWallet,
  midnightProviders,
  type Serializable,
  sponsoredProviders
} from '../midnight/providers.js';
import { FileSealedStateStore } from '../midnight/sealed-store.js';
import { feeAnswerCodeOf, FeeNotPaid } from '../midnight/sponsor.js';
import { type ContractBook } from './account-contract.js';
import {
  isOverdue,
  type LaneClock,
  laneOf,
  lanes,
  type Queued,
  REAL_CLOCK,
  refusalBehindOverdueWrite,
  refuseQueued,
  type Running,
  secondsOf
} from './chain-write-lane.js';
import type { Deployment } from './deployment.js';
import { HANDED_BACK_FOR_MS, settledByTheChain } from './handed-back-booking.js';
import {
  readFinishedTransaction,
  readProvenTransaction,
  refusalForProven,
  refusalUnlessOnlyACallTo
} from './proven-submission.js';
import { noCustomer, noSponsor, refuseUnwired } from './unwired-seats.js';
import { refusalForCapability, type WriteCapability } from './write-capability.js';

export {
  OPENING_ATTEMPTS,
  OPENING_WAITS_MS,
  SLOWEST_RECORDED_WRITE_MS,
  WRITE_OVERDUE_AFTER_MS
} from '../core/chain-write-bound.js';

// The same error with every node address shown without its query, where the network's project token travels;
// its class, marks and code are untouched.
function withShownAddresses(e: unknown): unknown {
  if (e !== null && typeof e === 'object' && 'message' in e && typeof e.message === 'string') {
    try {
      e.message = shownAddressesIn(e.message);
    } catch {
      /* A message that cannot be rewritten (frozen, or only a getter) leaves the error as it is: its mark and code matter more than its text. */
    }
  }
  return e;
}

const isSerializable = (v: unknown): v is Serializable =>
  typeof v === 'object' && v !== null && 'serialize' in v && typeof v.serialize === 'function';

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

/**
 * The chain ledger the product is handed: reads and permitted writes are delegated whole, and a write this deployment was not given the means for is refused here by name.
 */
export class ChainLedger implements Ledger {
  // Taken from the ledger underneath, so a record is stamped with the value it would have used.
  get wiring() {
    return this.inner.wiring;
  }

  // Null means this deployment can write; it is the only thing any write consults, so no second check can disagree.
  private readonly cannotWrite: string | null;

  // Who pays, told whose transaction each write is; nothing reads a balance or a decision off it.
  private readonly payer: FeeSponsor | undefined;

  // The company's side, for the one write that skips the ledger underneath: a transaction a signer's device proved.
  private readonly company: CustomerWallet | undefined;

  constructor(
    private readonly inner: LedgerUnderneath,
    private readonly deployment: Deployment,
    capability?: WriteCapability,
    private readonly clock: LaneClock = REAL_CLOCK
  ) {
    this.cannotWrite = refusalForCapability(capability);
    this.payer = capability?.sponsor;
    this.company = capability?.customer;
  }

  // A rejected promise, never a synchronous throw, so a caller's `.catch` sees the refusal.
  private refuse(what: string): Promise<never> {
    return Promise.reject(new Error(`${what} needs to write to the chain, and ${this.cannotWrite}`));
  }

  async address(accountId: string): Promise<LedgerAddress | null> {
    refuseInACompanyTransaction('reading the chain');
    return this.inner.address(accountId);
  }

  async status(accountId: string): Promise<LedgerStatus | null> {
    refuseInACompanyTransaction('reading the chain');
    return this.inner.status(accountId);
  }

  async holdsSigner(accountId: string, leaf: Hex): Promise<boolean | null> {
    refuseInACompanyTransaction('reading the chain');
    return this.inner.holdsSigner(accountId, leaf);
  }

  async paidAmong(accountId: string, leaves: Hex[]): Promise<PaymentsAmong | null> {
    refuseInACompanyTransaction('reading the chain');
    return this.inner.paidAmong(accountId, leaves);
  }

  async paidOnceAmong(accountId: string, nonces: Hex[]): Promise<PaymentsAmong | null> {
    refuseInACompanyTransaction('reading the chain');
    return this.inner.paidOnceAmong(accountId, nonces);
  }

  async fetch(accountId: string, keyEpoch: number): Promise<LedgerRecord | null> {
    refuseInACompanyTransaction('reading the chain');
    return this.inner.fetch(accountId, keyEpoch);
  }

  /** Delegated: a property of this deployment, which sends nothing. */
  get takesCompaniesFromTheirFoundingSigner(): boolean {
    return this.inner.takesCompaniesFromTheirFoundingSigner;
  }

  /**
   * What is running, said narrowly enough to be true for the health route and boot log, with the indexer named without its query.
   */
  describe(): string {
    return (
      `Midnight ${this.deployment.network} via ${shownAddress(this.deployment.indexerUrl)}, ` +
      (this.cannotWrite === null
        ? 'reading and writing (a wallet is wired, so this deployment can open companies ' + 'and raise rounds)'
        : 'read-only (no wallet is wired, so nothing can be written to the chain)')
    );
  }

  /** The write this deployment's fee payer is busy with, read from the same lane every write goes through, or null. */
  writeInFlight(): WriteInFlight | null {
    if (this.cannotWrite || !this.payer) return null;
    const r = lanes.get(this.payer)?.running;
    if (!r) return null;
    return {
      what: r.what,
      since: new Date(r.startedAt).toISOString(),
      seconds: secondsOf(r),
      overdue: isOverdue(r),
      waiting: lanes.get(this.payer)?.queued.size ?? 0
    };
  }

  // The one gate and the one place a write names its company: after this layer nobody can tell whose transaction it is.
  // `go` is a thunk so the inner call starts only once the refusal is decided.
  private async write<T>(
    accountId: string,
    what: string,
    go: () => Promise<T>,
    started?: () => Promise<void>
  ): Promise<T> {
    refuseInACompanyTransaction(what);
    if (this.cannotWrite) return this.refuse(what);
    const payer = this.payer!;
    // Warning: one write at a time per fee payer, keyed on the fee payer: it holds whose transaction it pays for on itself,
    // and two at once would misrecord fees and race for its coins. A write never settling holds the lane; later ones are refused once it is overdue.
    const lane = laneOf(payer);
    if (lane.running && isOverdue(lane.running)) {
      return Promise.reject(new Error(refusalBehindOverdueWrite(what, lane.running)));
    }
    let refuse!: (e: Error) => void;
    const refused = new Promise<never>((_, reject) => {
      refuse = reject;
    });
    const queued: Queued = { what, refuse, gaveUp: false };
    lane.queued.add(queued);

    const clock = this.clock;
    const run = async (): Promise<T> => {
      lane.queued.delete(queued);
      /* Turned away while it waited; the caller has its refusal already. */
      if (queued.gaveUp) return refused;
      const running: Running = {
        what,
        startedAt: clock.now(),
        clock,
        overdue: false,
        timer: undefined
      };
      lane.running = running;
      running.timer = setTimeout(() => {
        running.overdue = true;
        if (lane.running === running) refuseQueued(lane, running);
      }, clock.overdueAfterMs);
      /* A process with nothing else to do is not kept alive by this clock. */
      running.timer.unref?.();
      try {
        // Told before the work starts: the fee payer reads it as it records a payment, inside the call below.
        payer.payingFor(accountId);
        await started?.();
        return await go();
      } finally {
        clearTimeout(running.timer);
        if (lane.running === running) lane.running = null;
      }
    };
    const turn = lane.tail.then(run);
    lane.tail = turn.then(
      () => undefined,
      () => undefined
    );
    return Promise.race([turn, refused]);
  }

  open(accountId: string, opening: AccountOpening): Promise<TxRef> {
    return this.write(accountId, 'opening an account', () => this.inner.open(accountId, opening));
  }

  /**
   * Pays for and sends a vault transaction a signer's device built, refused with `check`'s sentence until it answers null, the fee payer adding only DUST.
   * @throws marked as nothing sent for every failure before the submission or a refusal at the node's admission; any other submission failure may have landed.
   */
  sendVault(
    accountId: string,
    what: string,
    arrival: VaultTxArrival,
    bytes: Uint8Array,
    check: (tx: SubmittedTransaction) => string | null | Promise<string | null>,
    read: (bytes: Uint8Array) => Promise<SubmittedTransaction>,
    sending: WriteStart = {}
  ): Promise<VaultTxSent> {
    let submitting = false;
    return this.write(
      accountId,
      what,
      async () => {
        const { payer, finalised, transactionHash } = await this.paidFor(what, arrival, bytes, check, read);
        submitting = true;
        const ref = await payer.submit(finalised);
        /* The fee payer answers the hash of what it sent when that is not what it was given. */
        return { ref: String(ref.ref), at: ref.at, transactionHash: ref.transactionHash ?? transactionHash };
      },
      sending.started
    ).catch((e: unknown) => {
      const said = withShownAddresses(e);
      if (submitting || saysNothingWasSent(said)) throw said;
      throw new NothingWasSent(messageOf(said));
    });
  }

  /**
   * The same transaction as `sendVault`, paid for and handed back finished for whoever submits it; nothing is submitted here.
   * Warning: the booking stays until the chain says it can no longer land, or, with a fee payer that cannot read the chain, until that payer settles it.
   */
  feeAddedTo(
    accountId: string,
    what: string,
    arrival: VaultTxArrival,
    bytes: Uint8Array,
    check: (tx: SubmittedTransaction) => string | null | Promise<string | null>,
    read: (bytes: Uint8Array) => Promise<SubmittedTransaction>
  ): Promise<FeeAdded> {
    return this.write(accountId, what, async () => {
      const { payer, finalised, transactionHash, deadline, booking } = await this.paidFor(
        what,
        arrival,
        bytes,
        check,
        read,
        true
      );
      let tx: Uint8Array;
      try {
        if (!isSerializable(finalised)) throw new Error('the fee payer answered something that is not a transaction');
        tx = finalised.serialize();
      } catch (e) {
        try {
          await payer.release(finalised);
        } catch {
          /* the unreadable transaction is the error */
        }
        throw new NothingWasSent(`the paid transaction could not be written out (${messageOf(e)}). Nothing was sent.`);
      }
      settledByTheChain(payer, finalised, deadline);
      const done = payer.done;
      return {
        tx,
        transactionHash,
        ...(done === undefined || booking === null ? {} : { done: () => done.call(payer, booking) })
      };
    }).catch((e: unknown) => {
      const said = withShownAddresses(e);
      if (saysNothingWasSent(said)) throw said;
      throw new NothingWasSent(messageOf(said));
    });
  }

  // Reads, refuses, binds unless a depositor's wallet did, and adds the capped fee; every failure here is before anything was sent.
  private async paidFor(
    what: string,
    arrival: VaultTxArrival,
    bytes: Uint8Array,
    check: (tx: SubmittedTransaction) => string | null | Promise<string | null>,
    read: (bytes: Uint8Array) => Promise<SubmittedTransaction>,
    handBack = false
  ): Promise<{
    payer: FeeSponsor;
    finalised: unknown;
    transactionHash: string | null;
    deadline: Date;
    booking: string | null;
  }> {
    let tx: SubmittedTransaction;
    try {
      tx = await read(bytes);
    } catch {
      throw new NothingWasSent(
        `this is not a transaction this service can read, so ${what} was not paid for. Nothing was sent.`
      );
    }
    const refusal = await check(tx);
    if (refusal !== null) throw new NothingWasSent(refusal);
    /* Only a depositor's wallet binds and signs what it finished; everything else a device sends is bound here. */
    const bound = arrival === 'finished-by-the-depositor' ? tx : tx.bind();
    const deadline = new Date(Date.now() + (handBack ? HANDED_BACK_FOR_MS : 20 * 60_000));
    const payer = this.payer!;
    let finalised: unknown;
    let booking: string | null = null;
    try {
      if (handBack && payer.addFeeToHandBack !== undefined) {
        ({ finalised, booking } = await payer.addFeeToHandBack(bound, deadline));
      } else {
        finalised = await payer.addFeeAndFinalise(bound, deadline);
      }
    } catch (e) {
      // Nothing was booked or sent. A fee over the ceiling keeps its own words and no code (trying again would be
      // refused again); anything else says the fee was not paid.
      throw feeAnswerCodeOf(e) !== null || e instanceof FeeRefused ? e : new FeeNotPaid(messageOf(e));
    }
    let transactionHash: string | null = null;
    try {
      if (typeof finalised === 'object' && finalised !== null && 'transactionHash' in finalised) {
        if (typeof finalised.transactionHash === 'function') transactionHash = String(finalised.transactionHash());
      }
    } catch {
      /* the reference the submission answers still names it */
    }
    return { payer, finalised, transactionHash, deadline, booking };
  }

  /**
   * Balances, pays for and submits a transaction a signer's device already proved, refused unless it only calls this company's own contract.
   * @throws marked as nothing sent for every failure before the submission or a refusal at the node's door; any other submission failure may have landed.
   */
  submitProven(
    accountId: string,
    proven: Uint8Array,
    read: (bytes: Uint8Array) => Promise<SubmittedTransaction> = readProvenTransaction
  ): Promise<TxRef> {
    return this.sendProven(accountId, proven, read, null);
  }

  /** The same door for a transaction about to be recorded as one call, refused unless it is exactly one call to that circuit. */
  submitProvenCall(
    accountId: string,
    proven: Uint8Array,
    circuit: string,
    {
      read = readProvenTransaction,
      started
    }: WriteStart & { readonly read?: (bytes: Uint8Array) => Promise<SubmittedTransaction> } = {}
  ): Promise<TxRef> {
    return this.sendProven(accountId, proven, read, circuit, started);
  }

  private sendProven(
    accountId: string,
    proven: Uint8Array,
    read: (bytes: Uint8Array) => Promise<SubmittedTransaction>,
    only: string | null,
    started?: () => Promise<void>
  ): Promise<TxRef> {
    let submitting = false;
    // A deployment that cannot write is refused by the lane before anything below runs, and marked on the way out.
    return this.write(
      accountId,
      'sending an approval proved on a device',
      async () => {
        const address = await this.inner.address(accountId);
        if (!address) {
          throw new NothingWasSent(
            'this company has no contract on this chain that this deployment can find, so ' +
              'there is nothing to send an approval to. Nothing was sent.'
          );
        }
        const tx = await read(proven);
        const refusal =
          refusalForProven(tx, address.value) ?? (only === null ? null : refusalUnlessOnlyACallTo(tx, only));
        if (refusal) throw new NothingWasSent(refusal);
        // What either side books is let go: a failed balance releases both inside, a submission takes both over, and anything
        // refused between the two is released below.
        const providers = sponsoredProviders(this.company!, this.payer!);
        try {
          const unbound = LedgerTransaction.seal('v9', 'Unbound', tx);
          let finalised: FinalizedTx;
          try {
            finalised = await providers.walletProvider.balanceTx(unbound);
          } catch (e) {
            /* As for a vault's step: nothing was sent; a fee over the ceiling keeps its own words, anything else says the fee was not paid. */
            throw feeAnswerCodeOf(e) !== null || e instanceof FeeRefused ? e : new FeeNotPaid(messageOf(e));
          }
          submitting = true;
          const ref = await providers.midnightProvider.submitTx(finalised);
          return { ref: String(ref), at: new Date().toISOString() };
        } finally {
          if (!submitting) {
            await providers.releaseUnspent().catch(() => {
              /* The release's own failure is not reported in place of the refusal that brought it here. */
              return 0;
            });
          }
        }
      },
      started
    ).catch((e: unknown) => {
      const said = withShownAddresses(e);
      if (submitting || saysNothingWasSent(said)) throw said;
      throw new NothingWasSent(messageOf(said));
    });
  }
}

/** How a vault transaction a device sent is read: bound and signed when a depositor's wallet finished it, proven and unbound otherwise. */
export const vaultTransactionReader = (
  arrival: VaultTxArrival
): ((bytes: Uint8Array) => Promise<SubmittedTransaction>) =>
  arrival === 'finished-by-the-depositor' ? readFinishedTransaction : readProvenTransaction;

/** The configuration the ledger takes, derived from the deployment and nowhere else. */
export const configFor = (d: Deployment): MidnightConfig => ({
  indexerUrl: d.indexerUrl,
  indexerWsUrl: d.indexerWsUrl,
  proverUrl: d.proverUrl,
  nodeUrl: d.nodeUrl,
  zkConfigPath: d.zkConfigPath,
  networkId: d.network,
  privateStateId: d.privateStateId
});

/**
 * Builds the chain ledger.
 * @param book the product's record of account addresses, both halves: opening hands the new address to its writing half before anything reads it.
 */
export function chainLedger(d: Deployment, book: ContractBook, capability?: WriteCapability): ChainLedger {
  const cfg = configFor(d);
  const refusal = refusalForCapability(capability);
  const nobodyPays = noSponsor(refusal ?? 'nothing is wired to pay fees on this deployment');
  const inner = new MidnightLedger(
    cfg,
    capability?.sponsor ?? nobodyPays,
    new FileSealedStateStore(d.sealedStateRoot),
    book.lookUp,
    // Providers are built on first use, so this set starts with no node, indexer or proof server reachable.
    () =>
      midnightProviders({
        config: cfg,
        // Only a write uses this, and every write refuses above this line on a deployment with nobody to be.
        customer:
          capability?.customer ?? noCustomer(refusal ?? 'nothing is wired to balance writes on this deployment'),
        sponsor: capability?.sponsor ?? nobodyPays,
        artifactsPath: d.zkConfigPath,
        expectedManifestHash: newestManifestOf('account'),
        privateStateId: d.privateStateId,
        // Only a write unlocks the private state store; it refuses with its own cause, so it stays true if reached elsewhere.
        storagePassword:
          capability?.storagePassword ??
          (async () =>
            refuseUnwired(
              'the private state store',
              'no key is wired to unlock it, and this deployment writes nothing that would need it'
            ))
      }),
    // Opening needs this bag: where the founding signer's deploy writes its address, and who may maintain the contract.
    // Accounts are deployed from the founding signer's browser, so this ledger is given no key to deploy under.
    capability && {
      register: book.record,
      fromTheFoundingSigner: true
    }
  );
  return new ChainLedger(inner, d, capability);
}

/** The chain implementation set, whole; assembled only by the selector next door. */
export function chainWiring(d: Deployment, book: ContractBook, capability?: WriteCapability) {
  return {
    name: 'chain',
    commitments: MidnightCommitments,
    createLedger: () => chainLedger(d, book, capability),
    createProofSystem: () => new MidnightProofSystem(configFor(d))
  };
}
