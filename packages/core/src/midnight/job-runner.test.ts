/** The Midnight job runner over a stand-in SDK: what runs in which order, and that recovery never guesses. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Job } from '../core/jobs.js';
import type { LedgerStatus } from '../core/ledger.js';
import { viewDigestOf } from '../core/ledger.js';
import { CIRCUITS_THAT_READ_NO_WITNESS } from './governed-call.js';
import { expectationFor, type JobRunnerDeps, MidnightJobRunner } from './job-runner.js';

// Stood in, because the real `createCallTxOptions` refuses a made-up contract address before `prove` does anything.
const sdk = {
  createCallTxOptions: vi.fn(
    (_compiled: unknown, circuit: string, address: string, psId: string, _m: unknown, args: unknown[]) => ({
      circuitId: circuit,
      contractAddress: address,
      privateStateId: psId,
      args
    })
  ),
  createUnprovenCallTx: vi.fn(
    async (): Promise<{ private: { unprovenTx?: string; newCoins?: unknown[] }; public: object }> => ({
      private: { unprovenTx: 'UNPROVEN', newCoins: [] },
      public: {}
    })
  )
};
vi.mock('@midnightntwrk/midnight-js-contracts', () => sdk);

beforeEach(() => {
  sdk.createUnprovenCallTx.mockClear();
  sdk.createCallTxOptions.mockClear();
  sdk.createUnprovenCallTx.mockImplementation(async () => ({
    private: { unprovenTx: 'UNPROVEN', newCoins: [] },
    public: {}
  }));
});

const job = (over: Partial<Job> = {}): Job => ({
  id: 'job_1',
  accountId: 'acc_1',
  kind: 'approve',
  state: 'submitting',
  signerId: 'sgn_1',
  payload: {},
  attempts: 1,
  createdAt: 'x',
  updatedAt: 'x',
  ...over
});

const PROPOSAL = 'bb'.repeat(32);

// The digest only has to match exactly or not: recover() answers settled on nothing less.
const ASSETS_BEFORE = [{ key: 'aa'.repeat(32), commitment: 'cc'.repeat(32) }];
const ASSETS_AFTER = [{ key: 'aa'.repeat(32), commitment: 'dd'.repeat(32) }];
const LANDED = viewDigestOf(ASSETS_AFTER);

const status = (over: Partial<LedgerStatus> = {}): LedgerStatus => ({
  signerCount: 3,
  assets: ASSETS_BEFORE,
  openProposals: [{ id: PROPOSAL, change: 'ee'.repeat(32), approvals: 2 }],
  threshold: 2,
  vaultThresholds: [],
  movementCount: 0,
  retiredVaults: [],
  ...over
});

const deps = (over: Partial<JobRunnerDeps> = {}): JobRunnerDeps => ({
  providers: {
    releaseUnspent: async () => 0,
    proofProvider: { proveTx: async () => 'PROVEN' },
    walletProvider: { balanceTx: async () => 'FINALISED' },
    midnightProvider: { submitTx: async () => 'tx_1' }
  },
  compiled: {},
  circuitsThatReadNoWitness: CIRCUITS_THAT_READ_NO_WITNESS,
  plan: async () => ({
    contractAddress: '0xcontract',
    circuit: 'approve',
    args: [],
    privateStateId: 'ps_acc_1'
  }),
  status: async () => status(),
  expectation: async () => ({ viewDigest: null, proposalId: null, duplicateRejectedOnChain: true }),
  ...over
});

describe('a plan that drops its private state is refused before anything is proved', () => {
  // Counts the proofs asked for: a refusal after the prover ran would still have paid for one.
  const runnerThatCounts = (over: Partial<JobRunnerDeps>) => {
    let proofsAsked = 0;
    const runner = new MidnightJobRunner(
      deps({
        providers: {
          releaseUnspent: async () => 0,
          proofProvider: {
            proveTx: async () => {
              proofsAsked += 1;
              return 'PROVEN';
            }
          },
          walletProvider: { balanceTx: async () => 'FINALISED' },
          midnightProvider: { submitTx: async () => 'tx_1' }
        },
        ...over
      })
    );
    return { runner, proofsAsked: () => proofsAsked };
  };

  /* RED WHEN: the refusal at the top of `prove` is removed. */
  it('refuses a witness-reading circuit planned with null', async () => {
    const r = runnerThatCounts({
      plan: async () => ({
        contractAddress: '0xcontract',
        circuit: 'approve',
        args: [],
        privateStateId: null
      })
    });
    await expect(r.runner.prove(job())).rejects.toThrow(/built as though it reads no private state/);
    expect(r.proofsAsked()).toBe(0);
  });

  /* RED WHEN: the refusal trusts the type, so a plan that lost its answer in a cast is proved. */
  it('refuses a plan whose answer was dropped entirely', async () => {
    const r = runnerThatCounts({
      plan: async () => JSON.parse('{"contractAddress":"0xcontract","circuit":"approve","args":[]}')
    });
    await expect(r.runner.prove(job())).rejects.toThrow(/without saying where its private state is filed/);
    expect(r.proofsAsked()).toBe(0);
  });

  /* RED WHEN: the runner reaches for the account's set by name instead of the one beside its contract. */
  it('judges against the set the bundle was assembled with', async () => {
    const r = runnerThatCounts({
      circuitsThatReadNoWitness: new Set(['approve']),
      plan: async () => ({
        contractAddress: '0xcontract',
        circuit: 'approve',
        args: [],
        privateStateId: 'ps_acc_1'
      })
    });
    await expect(r.runner.prove(job())).rejects.toThrow(/reads no witness at all/);
    expect(r.proofsAsked()).toBe(0);
  });

  /* RED WHEN: the refusal fires on a sound plan. */
  it('proves a sound plan, and the prover is reached', async () => {
    const r = runnerThatCounts({});
    const { proof } = await r.runner.prove(job());
    expect(proof).toMatchObject({ provenTx: 'PROVEN' });
    expect(r.proofsAsked()).toBe(1);
  });
});

describe('submit', () => {
  it('balances and then submits, in that order', async () => {
    const order: string[] = [];
    const runner = new MidnightJobRunner(
      deps({
        providers: {
          releaseUnspent: async () => 0,
          proofProvider: { proveTx: async () => 'PROVEN' },
          walletProvider: {
            balanceTx: async () => {
              order.push('balance');
              return 'FINALISED';
            }
          },
          midnightProvider: {
            submitTx: async (tx) => {
              order.push('submit');
              expect(tx).toBe('FINALISED');
              return 'tx_1';
            }
          }
        }
      })
    );
    const out = await runner.submit(job(), { plan: {}, provenTx: 'PROVEN' });
    expect(order).toEqual(['balance', 'submit']);
    expect(out.txRef).toBe('tx_1');
  });

  it('balances at SUBMIT time, not at prove time, because a balance expires', async () => {
    /* RED WHEN: `prove` balances, so a job that waits submits a transaction already expired. */
    const balanceTx = vi.fn(async () => 'FINALISED');
    const runner = new MidnightJobRunner(
      deps({
        providers: {
          releaseUnspent: async () => 0,
          proofProvider: { proveTx: async () => 'PROVEN' },
          walletProvider: { balanceTx },
          midnightProvider: { submitTx: async () => 'tx_1' }
        }
      })
    );

    await runner.prove(job());
    expect(balanceTx).not.toHaveBeenCalled();

    await runner.submit(job(), { plan: {}, provenTx: 'PROVEN' });
    expect(balanceTx).toHaveBeenCalledOnce();
  });

  it('gives the balancer a ttl in the future', async () => {
    let seen: Date | undefined;
    const runner = new MidnightJobRunner(
      deps({
        now: () => new Date('2026-08-13T00:00:00.000Z'),
        ttlMinutes: 20,
        providers: {
          releaseUnspent: async () => 0,
          proofProvider: { proveTx: async () => 'PROVEN' },
          walletProvider: {
            balanceTx: async (_tx, ttl) => {
              seen = ttl;
              return 'FINALISED';
            }
          },
          midnightProvider: { submitTx: async () => 'tx_1' }
        }
      })
    );
    await runner.submit(job(), { plan: {}, provenTx: 'PROVEN' });
    expect(seen!.toISOString()).toBe('2026-08-13T00:20:00.000Z');
  });

  it('refuses to submit without a proof rather than sending something empty', async () => {
    const runner = new MidnightJobRunner(deps());
    await expect(runner.submit(job(), undefined)).rejects.toThrow(/no proof in hand/);
  });

  it('treats a missing transaction id as a failure, not a success', async () => {
    /* RED WHEN: a submission that named no transaction is settled, leaving nothing to look up. */
    const runner = new MidnightJobRunner(
      deps({
        providers: {
          releaseUnspent: async () => 0,
          proofProvider: { proveTx: async () => 'PROVEN' },
          walletProvider: { balanceTx: async () => 'FINALISED' },
          midnightProvider: { submitTx: async () => '' }
        }
      })
    );
    await expect(runner.submit(job(), { plan: {}, provenTx: 'P' })).rejects.toThrow(/no transaction id/);
  });
});

describe('recover', () => {
  it('says settled when the chain already holds the state this job meant to write', async () => {
    const runner = new MidnightJobRunner(
      deps({
        status: async () => status({ assets: ASSETS_AFTER }),
        expectation: async () => ({ viewDigest: LANDED, proposalId: null, duplicateRejectedOnChain: true })
      })
    );
    expect(await runner.recover(job({ txRef: 'tx_maybe' }))).toEqual({
      settled: true,
      txRef: 'tx_maybe'
    });
  });

  it('is not fooled by a view digest that is merely different', async () => {
    const runner = new MidnightJobRunner(
      deps({
        status: async () => status({ assets: ASSETS_BEFORE }),
        expectation: async () => ({ viewDigest: LANDED, proposalId: null, duplicateRejectedOnChain: true })
      })
    );
    expect(await runner.recover(job())).toBeNull();
  });

  it('refuses when the proposal this job was built against is no longer open', async () => {
    /* RED WHEN: a proposal that closed is read as settled, or as one to try again. */
    const runner = new MidnightJobRunner(
      deps({
        status: async () => status({ openProposals: [] }),
        expectation: async () => ({ viewDigest: LANDED, proposalId: PROPOSAL, duplicateRejectedOnChain: true })
      })
    );
    await expect(runner.recover(job())).rejects.toThrow(/no longer open on the account/);
  });

  it("is not disturbed by somebody ELSE's proposal settling", async () => {
    /* RED WHEN: another proposal's closing stops this job, which can still be applied. */
    const runner = new MidnightJobRunner(
      deps({
        status: async () =>
          status({
            openProposals: [{ id: PROPOSAL, change: 'ee'.repeat(32), approvals: 2 }]
          }),
        expectation: async () => ({ viewDigest: LANDED, proposalId: PROPOSAL, duplicateRejectedOnChain: true })
      })
    );
    expect(await runner.recover(job())).toBeNull();
  });

  it('allows a redo only where the CIRCUIT rejects a duplicate', async () => {
    const runner = new MidnightJobRunner(
      deps({
        expectation: async () => ({
          viewDigest: null,
          proposalId: PROPOSAL,
          duplicateRejectedOnChain: true
        })
      })
    );
    expect(await runner.recover(job({ kind: 'approve' }))).toBeNull();
  });

  it('REFUSES TO GUESS where there is no on-chain duplicate check', async () => {
    /* RED WHEN: a step the chain would accept twice is redone without asking a person. */
    const runner = new MidnightJobRunner(
      deps({
        expectation: async () => ({
          viewDigest: null,
          proposalId: null,
          duplicateRejectedOnChain: false,
          duplicateHazard: 'A second attempt would apply it twice.'
        })
      })
    );
    await expect(runner.recover(job({ kind: 'approve' }))).rejects.toThrow(/apply it twice/);
  });

  it('refuses rather than assuming, when the account has no state at all', async () => {
    const runner = new MidnightJobRunner(deps({ status: async () => null }));
    await expect(runner.recover(job())).rejects.toThrow(/no state on chain/);
  });

  it('never calls watchForTxData, because it cannot answer "no"', async () => {
    /* RED WHEN: recovery waits on the SDK's watch, which has no timeout and never says no. */
    const watchForTxData = vi.fn();
    const d = deps();
    d.providers.publicDataProvider = { watchForTxData };
    const runner = new MidnightJobRunner(d);
    await runner.recover(job());
    expect(watchForTxData).not.toHaveBeenCalled();
  });
});

describe('expectationFor', () => {
  it.each(['approve', 'propose', 'cancel'] as const)(
    '%s is safe to redo, because the circuit rejects a duplicate',
    (kind) => {
      expect(expectationFor(job({ kind }), PROPOSAL, null).duplicateRejectedOnChain).toBe(true);
    }
  );

  it('an unrecognised kind is unsafe, not safe', () => {
    /* RED WHEN: a kind nobody recorded is redone, which can pay twice. */
    // @ts-expect-error a kind this version of the runner does not know
    const e = expectationFor(job({ kind: 'somethingNew' }), PROPOSAL, null);
    expect(e.duplicateRejectedOnChain).toBe(false);
  });

  it('carries the intended view digest through when the caller supplies one', () => {
    /* RED WHEN: the digest a caller expects is dropped, so `recover` has nothing to compare. */
    const e = expectationFor(job({ kind: 'approve' }), PROPOSAL, LANDED);
    expect(e.viewDigest).toBe(LANDED);
    expect(e.proposalId).toBe(PROPOSAL);
  });
});

describe('the split the whole design rests on', () => {
  it('proving touches neither the wallet nor the node', async () => {
    /* RED WHEN: `prove` balances or submits, so a redone proof could send twice. */
    const balanceTx = vi.fn(async () => 'FINALISED');
    const submitTx = vi.fn(async () => 'tx_1');
    const runner = new MidnightJobRunner(
      deps({
        providers: {
          releaseUnspent: async () => 0,
          proofProvider: { proveTx: async () => 'PROVEN' },
          walletProvider: { balanceTx },
          midnightProvider: { submitTx }
        }
      })
    );
    const { proof } = await runner.prove(job());
    expect(proof).toMatchObject({ provenTx: 'PROVEN' });
    expect(balanceTx).not.toHaveBeenCalled();
    expect(submitTx).not.toHaveBeenCalled();
  });

  it('proves the transaction the builder produced, not something else', async () => {
    const proveTx = vi.fn(async () => 'PROVEN');
    const runner = new MidnightJobRunner(
      deps({
        providers: {
          releaseUnspent: async () => 0,
          proofProvider: { proveTx },
          walletProvider: { balanceTx: async () => 'F' },
          midnightProvider: { submitTx: async () => 't' }
        }
      })
    );
    await runner.prove(job());
    expect(proveTx).toHaveBeenCalledWith('UNPROVEN');
  });

  it('passes the plan through to the SDK unchanged', async () => {
    /* RED WHEN: the circuit or the private state id reaches the SDK changed, so the wrong witnesses are read. */
    const runner = new MidnightJobRunner(
      deps({
        plan: async () => ({
          contractAddress: '0xcontract',
          circuit: 'approve',
          args: [1, 2],
          privateStateId: 'ps_acc_9'
        })
      })
    );
    await runner.prove(job());
    expect(sdk.createCallTxOptions).toHaveBeenCalledWith(
      expect.anything(),
      'approve',
      '0xcontract',
      'ps_acc_9',
      undefined,
      [1, 2]
    );
  });

  it('says what is wrong when the build produces nothing to prove', async () => {
    /* RED WHEN: a build that produced no transaction reaches the prover. */
    sdk.createUnprovenCallTx.mockImplementation(async () => ({ private: {}, public: {} }));
    const proveTx = vi.fn(async () => 'PROVEN');
    const runner = new MidnightJobRunner(
      deps({
        providers: {
          releaseUnspent: async () => 0,
          proofProvider: { proveTx },
          walletProvider: { balanceTx: async () => 'F' },
          midnightProvider: { submitTx: async () => 't' }
        }
      })
    );
    await expect(runner.prove(job())).rejects.toThrow(/no transaction to prove/);
    expect(proveTx).not.toHaveBeenCalled();
  });

  it('keeps the proof out of anything that gets stored', async () => {
    /* RED WHEN: the job record carries the proof or the private inputs. */
    const runner = new MidnightJobRunner(deps());
    const j = job();
    await runner.prove(j);
    expect(JSON.stringify(j)).not.toMatch(/UNPROVEN|PROVEN/);
  });

  it('plans before proving, so an impossible job fails in a second not eighty', async () => {
    const proveTx = vi.fn(async () => 'PROVEN');
    const runner = new MidnightJobRunner(
      deps({
        plan: async () => {
          throw new Error('there is no open proposal on this account');
        },
        providers: {
          releaseUnspent: async () => 0,
          proofProvider: { proveTx },
          walletProvider: { balanceTx: async () => 'F' },
          midnightProvider: { submitTx: async () => 't' }
        }
      })
    );
    await expect(runner.prove(job())).rejects.toThrow(/no open proposal/);
    expect(proveTx).not.toHaveBeenCalled();
  });
});
