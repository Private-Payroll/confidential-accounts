/**
 * The ledger and commitment scheme used against the real chain: reads it, and adds a fee when a payer is wired. Never
 * import it from a module the page loads, as it pulls in the contract's WebAssembly (`one-wiring-point.test.ts`).
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import type {
  AccountOpening,
  FeeAdded,
  Ledger,
  LedgerAddress,
  LedgerRecord,
  LedgerStatus,
  PaymentsAmong,
  TxRef,
  WriteInFlight
} from 'vaults-core/core/ledger.js';
import { shownAddress, shownAddressesIn } from 'vaults-core/core/networks.js';
import { NothingWasSent, saysNothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import {
  type FeePayer,
  type LedgerUnderneath,
  type MidnightConfig,
  MidnightLedger
} from 'vaults-core/midnight/ledger.js';
import { publicDataProviderAt } from 'vaults-core/midnight/providers.js';
import { FeeNotPaid } from 'vaults-core/midnight/sponsor.js';

import { refuseInACompanyTransaction } from '../db/postgres-store.js';
import { FileSealedStateStore } from '../midnight/sealed-store.js';
import { type ContractBook } from './account-contract.js';
import {
  busyWithAnotherFee,
  isOverdue,
  type LaneClock,
  laneOf,
  lanes,
  type Queued,
  REAL_CLOCK,
  refuseQueued,
  type Running,
  secondsOf
} from './chain-write-lane.js';
import type { Deployment } from './deployment.js';
import { askedInItsTime, feeDeadlineFor, feePaidBy } from './handed-back-fee.js';
import { refusalForCapability, type WriteCapability } from './write-capability.js';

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

/** The chain ledger the product is handed: it reads, and adds a fee where a payer is wired. It sends nothing. */
export class ChainLedger implements Ledger {
  // Read from the ledger underneath, so a record is stamped with the same value that ledger would use.
  get wiring() {
    return this.inner.wiring;
  }

  // Why this deployment cannot pay a fee, or null when it can. Every check reads this one field, so no two can
  // disagree.
  private readonly cannotWrite: string | null;

  // Who pays the fees. It is told whose transaction each fee is for; nothing else is read from it.
  private readonly payer: FeePayer | undefined;

  constructor(
    private readonly inner: LedgerUnderneath,
    private readonly deployment: Deployment,
    capability?: WriteCapability,
    private readonly clock: LaneClock = REAL_CLOCK
  ) {
    this.cannotWrite = refusalForCapability(capability);
    this.payer = capability?.sponsor;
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

  /**
   * What is running, in words that stay true for the health route and the boot log. The indexer's address is shown
   * without its query.
   */
  describe(): string {
    return (
      `Midnight ${this.deployment.network} via ${shownAddress(this.deployment.indexerUrl)}, ` +
      (this.cannotWrite === null
        ? "reading and writing (a wallet is wired, so this deployment adds the fee to what a signer's own wallet sends)"
        : 'read-only (no wallet is wired, so nothing can be written to the chain)')
    );
  }

  /** The fee this deployment's payer is busy with, read from the lane every fee waits in, or null. */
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

  // `go` is a function, so the fee is asked for only once its turn has come.
  private async inItsTurn<T>(payer: FeePayer, accountId: string, what: string, go: () => Promise<T>): Promise<T> {
    // One lane per fee payer, which remembers whose transaction it pays for: two at once would record fees against the
    // wrong company and compete for its coins. A fee never settled holds the lane, and once overdue refuses later ones.
    const lane = laneOf(payer);
    if (lane.running && isOverdue(lane.running)) {
      return Promise.reject(new FeeNotPaid(busyWithAnotherFee(lane.running)));
    }
    let refuse!: (e: Error) => void;
    const refused = new Promise<never>((_, reject) => {
      refuse = reject;
    });
    const queued: Queued = { refuse, gaveUp: false };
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
        // Told before the work starts, because the payer reads the company when it records a payment, inside the call
        // below.
        payer.payingFor?.(accountId);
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

  /** Refused by the ledger underneath: a company is made on its founding signer's device. */
  async open(accountId: string, opening: AccountOpening): Promise<TxRef> {
    refuseInACompanyTransaction('opening an account');
    return this.inner.open(accountId, opening);
  }

  /**
   * Adds only the fee to a transaction its owner finished, and hands it back for that owner to send.
   * @throws marked as nothing sent; `FeeNotPaid` when the payer cannot pay now or has not answered within its time.
   */
  async feeAddedTo(accountId: string, what: string, finished: SubmittedTransaction): Promise<FeeAdded> {
    refuseInACompanyTransaction(what);
    const payer = this.payer;
    if (this.cannotWrite !== null || payer === undefined)
      throw new NothingWasSent(`no fee can be paid here: ${this.cannotWrite ?? 'nothing is wired to pay it'}`);
    /*
     * Only a payer that adds one fee at a time uses the lane, so an abandoned fee never delays a payer that can add
     * several.
     */
    const deadline = feeDeadlineFor(finished, Date.now());
    const pay = (asked: AbortSignal) => feePaidBy(payer, finished, deadline, asked);
    try {
      return await askedInItsTime(payer, deadline, (asked) => {
        if (payer.oneAtATime === true) return this.inItsTurn(payer, accountId, what, () => pay(asked));
        payer.payingFor?.(accountId);
        return pay(asked);
      });
    } catch (e: unknown) {
      const said = withShownAddresses(e);
      if (saysNothingWasSent(said)) throw said;
      throw new FeeNotPaid(messageOf(said), said);
    }
  }
}

/** The configuration the ledger takes, derived from the deployment and nowhere else. */
export const configFor = (d: Deployment): MidnightConfig => ({
  indexerUrl: d.indexerUrl,
  indexerWsUrl: d.indexerWsUrl,
  networkId: d.network
});

/**
 * Builds the chain ledger.
 * @param book the product's record of account addresses, asked for one before anything is read.
 */
export function chainLedger(d: Deployment, book: ContractBook, capability?: WriteCapability): ChainLedger {
  const cfg = configFor(d);
  const inner = new MidnightLedger(
    cfg,
    new FileSealedStateStore(d.sealedStateRoot),
    book.lookUp,
    // Built on first use, so this set starts with no indexer reachable; it only reads, so it holds no prover and no private state.
    async () => ({ publicDataProvider: await publicDataProviderAt(cfg) })
  );
  return new ChainLedger(inner, d, capability);
}

/** The chain implementation set, whole; assembled only by the selector next door. */
export function chainWiring(d: Deployment, book: ContractBook, capability?: WriteCapability) {
  return {
    name: 'chain',
    commitments: MidnightCommitments,
    createLedger: () => chainLedger(d, book, capability)
  };
}
