/** The job queue on Midnight: build, prove, balance and submit as separate calls, so a crash while proving leaves nothing sent. Balancing is part of submit, because it expires. */
import type { Hex } from '../core/crypto.js';
import type { Job, JobRunner } from '../core/jobs.js';
import type { LedgerStatus } from '../core/ledger.js';
import { viewDigestOf } from '../core/ledger.js';
import { refuseACallWithoutItsPrivateState } from './governed-call.js';

/** What a job means in contract terms, built by the caller, which knows the circuit and what private state it stages. */
export interface CallPlan {
  contractAddress: string;
  circuit: string;
  args: unknown[];
  /** Where this call's private state is filed, or `null` for a circuit that reads no witness. */
  privateStateId: string | null;
}

/** How to tell later whether a job already happened, from its payload and the chain: the process that sent it may be gone. */
export interface Expectation {
  /** The account's view digest once this landed. Null for every job kind there is: an account reports no assets, so every digest of
   * them is the same and a match would prove nothing. */
  viewDigest: Hex | null;
  /** The proposal this job was built against, or null where there is none. */
  proposalId: Hex | null;
  /** Whether the circuit itself refuses a duplicate, so redoing the job is safe even when nobody can tell if the first landed. */
  duplicateRejectedOnChain: boolean;
  /** When it does not, what a person has to check, shown to them as written. */
  duplicateHazard?: string;
}

export interface JobRunnerDeps {
  /** Assembled by `midnightProviders`. */
  providers: {
    proofProvider: { proveTx(tx: unknown, config?: unknown): Promise<unknown> };
    walletProvider: { balanceTx(tx: unknown, ttl?: Date): Promise<unknown> };
    midnightProvider: { submitTx(tx: unknown): Promise<string> };
    /** Lets go of what a balance booked and no submission took. Required: nothing else ever releases it, so each failed submission would lose its coins. */
    releaseUnspent(): Promise<number>;
    [k: string]: unknown;
  };
  /** The compiled contract, as `findDeployedContract` takes it. */
  compiled: unknown;
  /** Which of that contract's circuits read no witness. Required: without it a dropped private state is proved, and paid for, against no signer. */
  circuitsThatReadNoWitness: ReadonlySet<string>;
  /** Turns a job into a circuit call, staging the private state its witnesses read; called first, so a job that cannot be built fails before a proof is paid for. */
  plan(job: Job): Promise<CallPlan>;
  /** The account's public state, for recovery. */
  status(accountId: string): Promise<LedgerStatus | null>;
  /** What the chain should look like if this job landed. */
  expectation(job: Job): Promise<Expectation>;
  /** How long a balanced transaction stays valid; it has to outlive the call to whoever pays the fee. */
  ttlMinutes?: number;
  now?: () => Date;
}

/** Held in memory between `prove` and `submit`, and never stored: it carries the private inputs of the proof. */
interface ProvenWork {
  plan: CallPlan;
  provenTx: unknown;
}

/** The SDK's two calls as this runner uses them: it holds the contract, its circuits and the providers untyped. */
interface CallBuilder {
  createCallTxOptions(...asked: unknown[]): unknown;
  createUnprovenCallTx(
    providers: unknown,
    options: unknown
  ): Promise<{ readonly private?: { readonly unprovenTx?: unknown } }>;
}

export class MidnightJobRunner implements JobRunner {
  private readonly ttlMinutes: number;
  private readonly now: () => Date;

  constructor(private deps: JobRunnerDeps) {
    this.ttlMinutes = deps.ttlMinutes ?? 20;
    this.now = deps.now ?? (() => new Date());
  }

  /** Builds and proves. Nothing reaches the chain, so an interruption here costs only time. */
  async prove(job: Job): Promise<{ proof: unknown }> {
    const plan = await this.deps.plan(job);

    // The SDK leaves an empty private state id out and proves the signer check against no signer, so it is refused here.
    refuseACallWithoutItsPrivateState(plan.circuit, plan.privateStateId, this.deps.circuitsThatReadNoWitness);

    const [{ createUnprovenCallTx, createCallTxOptions }]: [CallBuilder] = await Promise.all([
      import('@midnightntwrk/midnight-js-contracts')
    ]);

    const options = createCallTxOptions(
      this.deps.compiled,
      plan.circuit,
      plan.contractAddress,
      plan.privateStateId,
      undefined,
      plan.args
    );

    const unsubmitted = await createUnprovenCallTx(this.deps.providers, options);

    // The SDK marks this private: it carries the private inputs and the next private state, so it goes to the prover and no log.
    const unprovenTx = unsubmitted?.private?.unprovenTx;
    if (!unprovenTx) {
      throw new Error(
        `building the "${plan.circuit}" call produced no transaction to prove — ` +
          'the private state the witnesses read may not have been staged.'
      );
    }

    const provenTx = await this.deps.providers.proofProvider.proveTx(unprovenTx);
    return { proof: { plan, provenTx } satisfies ProvenWork };
  }

  /** Balances and submits. Past this the chain may know about it. */
  async submit(
    _job: Job,
    proof: { readonly plan?: unknown; readonly provenTx?: unknown } | undefined
  ): Promise<{ txRef: string }> {
    const work = proof;
    if (!work?.provenTx) throw new Error('nothing to submit: this job has no proof in hand');

    const ttl = new Date(this.now().getTime() + this.ttlMinutes * 60_000);
    // Every way out releases what the balance booked. A booking is forgotten once `submitTx` is entered, so nothing sent is released.
    try {
      const finalised = await this.deps.providers.walletProvider.balanceTx(work.provenTx, ttl);
      const txId = await this.deps.providers.midnightProvider.submitTx(finalised);

      if (!txId) throw new Error('the transaction was submitted but no transaction id came back');
      return { txRef: String(txId) };
    } finally {
      // A release that fails must not replace the failure that caused it.
      await this.deps.providers.releaseUnspent().catch(() => undefined);
    }
  }

  /** Asks whether a job found in `submitting` landed, by its effect on the account: the SDK's watch for a transaction never answers no.
   * @throws when the chain cannot tell, so a person checks before anything is sent twice */
  async recover(job: Job): Promise<{ settled: boolean; txRef?: string } | null> {
    const status = await this.deps.status(job.accountId);
    if (!status) {
      throw new Error(
        `cannot tell what happened to this ${job.kind}: the account has no state on chain. ` +
          'Check the contract address before retrying.'
      );
    }

    const expect = await this.deps.expectation(job);

    // The job's own effect is on the chain.
    if (expect.viewDigest && viewDigestOf(status.assets) === expect.viewDigest) {
      return { settled: true, txRef: job.txRef };
    }

    // The proposal is gone: it settled or was cancelled, and nothing on the chain says which.
    if (expect.proposalId && !status.openProposals.some((p) => p.id === expect.proposalId)) {
      throw new Error(
        `this ${job.kind} was built against a proposal that is no longer open on the account. ` +
          'It cannot be applied. If it completed, it may have been by this transaction or by ' +
          'another — check the account before proposing again.'
      );
    }

    // Nothing changed: redone only where the circuit refuses a duplicate.
    if (expect.duplicateRejectedOnChain) return null;

    // Whether it landed cannot be seen and a second attempt is not refused, so a person looks.
    throw new Error(
      `this ${job.kind} was interrupted after being submitted and cannot be checked automatically. ` +
        (expect.duplicateHazard ?? 'Retrying it could apply it twice.') +
        ' Check the account before retrying.'
    );
  }
}

/** What to expect of a job of this contract's circuits; `nextViewDigest` is handed over by whoever queued the job. */
export const expectationFor = (job: Job, proposalId: Hex | null, nextViewDigest: Hex | null): Expectation => {
  const moves = nextViewDigest !== null;

  switch (job.kind) {
    case 'approve':
    case 'propose':
    case 'cancel':
      return {
        proposalId,
        viewDigest: moves ? nextViewDigest : null,
        duplicateRejectedOnChain: true
      };

    default:
      // An unknown kind is unsafe: a needless check costs less than a payment made twice.
      return {
        proposalId,
        viewDigest: null,
        duplicateRejectedOnChain: false,
        duplicateHazard: `"${job.kind}" has no recorded duplicate protection.`
      };
  }
};
