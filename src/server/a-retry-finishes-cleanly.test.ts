/**
 * A retry is refused over anyone the run marked not to be paid, and its people are released once the run that covered them
 * can no longer pay. Runs the device's own raise checks by name; the company's records and the clock are named doubles.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { PayrollRun } from 'vaults-core/core/types.js';
import type { FactsHere } from 'vaults-web-shared/raise-checks-here.js';

const { SimulatedLedger } = await import('vaults-core/core/ledger.js');
const { MidnightCommitments } = await import('vaults-core/midnight/commitments.js');
const { aDatabaseForTheWholeFile } = await import('../testing/fresh-store.js');
const { openAccount } = await import('vaults-core/core/account.js');
const { AccountService } = await import('../core/account-service.js');
const { SEED_ASSETS, assets: productAssets } = await import('vaults-core/core/assets.js');
const { aRunDrawnHere, payeeHere, payingStateOf } = await import('../testing/payslips-of-a-run-drawn-here.js');
const { aLegWrittenDownHere, aRetryWrittenDownHere } = await import('../testing/a-leg-written-down-here.js');
const { aCompanysRecordsReadHere } = await import('vaults-web-shared/testing/a-companys-records-read-here.js');
const { payeeFor } = await import('vaults-core/testing/payees.js');
const { openSealedRun, runLegOf, sealedRunOf } = await import('vaults-core/core/run-legs.js');
const { theNetwork } = await import('../network-setting.js');
const { PostgresStore, versionOf } = await import('../db/postgres-store.js');
const { toHex, newWrappingKeypair } = await import('vaults-core/core/crypto.js');
const { RAISE_CHECKS } = await import('vaults-web-shared/raise-checks-here.js');
const { proposalsListedHere } = await import('vaults-web-shared/run-rebuilt-here.js');
const { payrollRoundsHere } = await import('vaults-web-shared/payroll-rounds-here.js');

const NETWORK = theNetwork();
const VAULT = toHex(new Uint8Array(32).fill(0xc5));
const PRIVATE = SEED_ASSETS.find((a) => a.ledger.shielded !== null)!;
const LEG_OF = runLegOf(PRIVATE.code, 'shielded');

const ledger = new SimulatedLedger(MidnightCommitments);

vi.useFakeTimers({ toFake: ['Date'] });
afterAll(() => {
  vi.useRealTimers();
});
const now = Math.floor(Date.now() / 1000);
const at = (s: number) => vi.setSystemTime((now + s) * 1000);
const LEG = { opensAt: now - 60, closesAt: now + 30 };
/* Retry windows. Each opens after the leg's has closed; the late one has not opened by the time it is withdrawn. */
const EARLY = { opensAt: now + 30, closesAt: now + 600 };
const LATER = { opensAt: now + 30, closesAt: now + 3_600 };
const UNOPENED = { opensAt: now + 5_000, closesAt: now + 9_000 };

const store = await PostgresStore.open((await aDatabaseForTheWholeFile()).sql);
/* The service makes each company; its people, run, leg and retries are made as a signer's device makes them. */
const accounts = new AccountService(store, ledger, MidnightCommitments);

const aCompany = async (name: string) => {
  const created = await accounts.create(name, [{ name: 'Ada', role: 'admin' }], 1, undefined, drawCompanyLabel());
  const { viewingKey } = created;
  const account = created.account.id;
  const company = store.at(created.scope);
  const rec = (await company.read((r) => r.getAccount()))!;
  const sealedState = (await ledger.fetch(account, 0))!.sealedState;
  const here = {
    accountId: account,
    viewingKey: viewingKey as Hex,
    label: rec.companyLabel!,
    registry: productAssets,
    ...payingStateOf(sealedState, viewingKey as Hex)
  };
  const people = [0, 1, 2].map((i) =>
    payeeHere(here, {
      name: `${name} payee ${i}`,
      email: `p${i}@${name.toLowerCase()}.example`,
      asset: PRIVATE.code,
      baseAmount: BigInt(100 + i) * 1_000_000n,
      address: payeeFor((i + 1).toString(16).padStart(2, '0').repeat(32), NETWORK),
      payslipKey: newWrappingKeypair().publicKey,
      keyFrom: null
    })
  );
  const companyAddress = rec.contractAddress ?? null;
  const runId = await aRunDrawnHere(company, here, '2026-08', people, companyAddress);
  const seat = created.secrets[0]!;
  const by = { seat: seat.signerId, signingSecret: seat.signingSecret as Hex, vault: VAULT, account: companyAddress };
  const leaf = openAccount(rec, viewingKey, await company.read((reads) => reads.newestRoster())).signers.find(
    (s) => s.id === seat.signerId
  )!.leafCommitment;
  if (typeof leaf !== 'string') throw new Error("the founding signer's seat has no leaf");
  at(0);
  const leg = await aLegWrittenDownHere(company, here, runId, people, {
    ...by,
    opensAt: BigInt(LEG.opensAt),
    closesAt: BigInt(LEG.closesAt)
  });
  const raised = openSealedRun((await company.read((r) => r.getRun(runId)))!, viewingKey as Hex).payout![LEG_OF]!;
  await ledger.proposeRun(
    account,
    {
      root: raised.root,
      payees: raised.payees,
      opensAt: raised.opensAt,
      closesAt: raised.closesAt,
      vault: VAULT
    },
    { asset: PRIVATE.code, amount: leg.amount, batchDigest: leg.batchDigest, salt: leg.salt },
    { signerId: seat.signerId, leaf }
  );
  at(60);
  /* The chain's rounds this company's proposals were withdrawn from by a `cancel` call; any other that closed was carried out. */
  const cancelled = new Set<string>();
  const records = await aCompanysRecordsReadHere({
    company: account,
    person: 'usr_ada',
    sealedState,
    registry: productAssets,
    kept: () => company,
    openOnChain: async () => (await ledger.status(account))?.openProposals ?? [],
    closedBy: (chainId) => (cancelled.has(chainId.toLowerCase()) ? ['cancel'] : ['a call this test does not name'])
  });
  return { account, company, viewingKey: viewingKey as Hex, runId, seat, here, by, leaf, records, cancelled };
};
type Company = Awaited<ReturnType<typeof aCompany>>;

const runOf = async (c: Company): Promise<PayrollRun> =>
  openSealedRun((await c.company.read((r) => r.getRun(c.runId)))!, c.viewingKey);

/** What the retry checks read, as the device reads it: proposals and their chain standing, the rounds, the time; anything else throws. */
const retryFactsOf = async (c: Company): Promise<FactsHere> => {
  const records = c.records;
  const proposals = await proposalsListedHere({ ...records, proposals: records.proposals! });
  const nowInSeconds = BigInt(Math.floor(Date.now() / 1000));
  const notRead = (what: string): never => {
    throw new Error(`the retry checks do not read ${what}`);
  };
  return {
    rounds: payrollRoundsHere(proposals, c.account, c.viewingKey, { identity: records.roundIdentity, nowInSeconds }),
    standingOf: (id) => proposals.find((p) => p.id === id && p.accountId === c.account),
    nowInSeconds,
    registry: productAssets,
    get people() {
      return notRead('the people');
    },
    get directory() {
      return notRead('the directory');
    },
    get policy() {
      return notRead('the policy');
    },
    get others() {
      return notRead('other runs');
    },
    get live() {
      return notRead('live runs');
    },
    get circuits() {
      return notRead('the payments');
    },
    get spendingPolicy() {
      return notRead('the spending policy');
    }
  };
};

/** The checks a retry of a written-down leg is refused by, in the order every raise and approval runs them. */
const RETRY_CHECKS = ['leg-no-longer-pays', 'not-on-another-retry', 'decided-not-to-pay'];
const checksOf = () => RAISE_CHECKS.filter((c) => RETRY_CHECKS.includes(c.name));

/** A retry of the people at `indices` for window `w`, checked as the device checks it and, if none refuses, written down as it writes it. */
const aRetry = async (c: Company, indices: number[], w: { opensAt: number; closesAt: number } = LATER) => {
  const run = await runOf(c);
  const leg = run.payout![LEG_OF]!;
  const round = {
    run,
    leg: LEG_OF,
    filedBy: c.seat.signerId,
    vault: VAULT,
    made: {
      kind: 'payroll' as const,
      payKeys: [c.here.payKey],
      identity: { accountId: c.account, runId: leg.runId, payKeyEpoch: leg.payKeyEpoch },
      facts: leg.facts,
      records: leg.records ?? [],
      asset: PRIVATE.code,
      opensAt: String(w.opensAt),
      closesAt: String(w.closesAt),
      required: '0',
      retry: indices
    }
  };
  const facts = await retryFactsOf(c);
  for (const check of checksOf()) check.check(round, facts);
  return aRetryWrittenDownHere(c.company, c.here, c.runId, indices, {
    ...c.by,
    opensAt: BigInt(w.opensAt),
    closesAt: BigInt(w.closesAt)
  });
};
const retriesOf = async (c: Company) => (await runOf(c)).payout![LEG_OF]!.retries ?? [];
const retryRoundsOf = async (c: Company) => (await retryFactsOf(c)).rounds.filter((r) => r.retry !== undefined);
const putRun = async (c: Company, run: PayrollRun) => {
  const kept = (await c.company.read((r) => r.getRun(c.runId)))!;
  await c.company.write((ops) =>
    ops.putRun({ ...kept, ...sealedRunOf(run, c.viewingKey, kept.keyEpoch) }, versionOf(kept))
  );
};

/** The run's record of who it left out, naming somebody on the leg: reached by writing the run directly, as no product path makes it. */
const markNotToBePaid = async (
  c: Company,
  legIndex: number,
  over: Partial<{ proposalId: string; unskip: boolean }> = {}
) => {
  const run = await runOf(c);
  const person = run.employees.filter((e) => e.asset === PRIVATE.code)[legIndex]!;
  const decided = { index: 0, skip: true, by: c.seat.signerId, at: new Date().toISOString(), reason: 'left in August' };
  run.skips = {
    people: [{ employeeId: person.id, name: person.name, waiting: 'them' }],
    decisions: {
      proposalId: (over.proposalId ?? run.id) as Hex,
      payees: 1,
      decisions: over.unskip
        ? [decided, { index: 0, skip: false, by: c.seat.signerId, at: new Date().toISOString() }]
        : [decided]
    }
  };
  await putRun(c, run);
};

/** A retry written down whose raise did not answer: its round kept and the leg's entry naming none, reached by writing both directly. */
const anUntoldRetry = async (c: Company, indices: number[], w: { opensAt: number; closesAt: number }) => {
  const written = await aRetryWrittenDownHere(c.company, c.here, c.runId, indices, {
    ...c.by,
    opensAt: BigInt(w.opensAt),
    closesAt: BigInt(w.closesAt)
  });
  const run = await runOf(c);
  const leg = run.payout![LEG_OF]!;
  await putRun(c, {
    ...run,
    payout: {
      ...run.payout,
      [LEG_OF]: {
        ...leg,
        retries: (leg.retries ?? []).map(({ proposalId, ...r }) =>
          proposalId === written.proposalId ? r : { ...r, proposalId }
        )
      }
    }
  });
};

type Written = Awaited<ReturnType<typeof aRetry>>;
/** The retry `w` sent: its round taken by the chain, as the send relay hands it over. */
const sent = async (c: Company, w: Written) => {
  const entry = (await retriesOf(c)).find((r) => r.proposalId === w.proposalId)!;
  await ledger.proposeRun(
    c.account,
    {
      root: entry.root,
      payees: entry.payees,
      opensAt: entry.opensAt,
      closesAt: entry.closesAt,
      vault: VAULT
    },
    { asset: PRIVATE.code, amount: w.amount, batchDigest: w.batchDigest, salt: w.salt },
    { signerId: c.seat.signerId, leaf: c.leaf }
  );
};
/** The sent retry `w` withdrawn on the chain by a `cancel` call. */
const withdrawn = async (c: Company, w: Written) => {
  await ledger.cancel(c.account, w.chainId, { signerId: c.seat.signerId, leaf: c.leaf });
  c.cancelled.add(w.chainId.toLowerCase());
};

const seeded = {
  marked: await aCompany('Marked'),
  unmarked: await aCompany('Unmarked'),
  otherRegister: await aCompany('Otherregister'),
  untold: await aCompany('Untold'),
  withdrawn: await aCompany('Withdrawn')
};

describe('4. A RETRY NAMING A PERSON MARKED NOT TO BE PAID IS REFUSED, AND NOTHING IS WRITTEN DOWN', () => {
  it('refuses the whole retry and writes nothing', async () => {
    const c = seeded.marked;
    await markNotToBePaid(c, 1);
    /* RED WHEN: the device never reads the run's record of who it left out - #2 is then raised for payment. */
    await expect(aRetry(c, [1, 2])).rejects.toThrow(/#2 is marked on run .* as not to be paid/u);
    /* RED WHEN: the refusal comes after the retry is written onto the leg or its round is written down. */
    expect(await retriesOf(c)).toEqual([]);
    expect(await retryRoundsOf(c)).toEqual([]);
    /* The people nobody marked are still retried: the refusal is about #2 and not about the run. */
    const ok = await aRetry(c, [2]);
    expect((await retriesOf(c)).map((r) => r.proposalId)).toEqual([ok.proposalId]);
  });

  it('reads the decision in force, so a person put back in is retried', async () => {
    const c = seeded.unmarked;
    await markNotToBePaid(c, 1, { unskip: true });
    /* RED WHEN: any decision about a person is read as marking them, not the latest one. */
    const ok = await aRetry(c, [1]);
    expect((await retriesOf(c)).map((r) => r.proposalId)).toEqual([ok.proposalId]);
  });

  it("refuses a record of who was left out that is not this run's rather than reading it as nobody", async () => {
    const c = seeded.otherRegister;
    await markNotToBePaid(c, 0, { proposalId: 'run_somebody_else' });
    /* RED WHEN: a record from another run is ignored, or applied as though it were this run's. */
    await expect(aRetry(c, [2])).rejects.toThrow(/those skips are for run run_somebody_else/u);
    expect(await retriesOf(c)).toEqual([]);
  });
});

describe('5. A CLOSED WINDOW RELEASES ITS PEOPLE, AND A WITHDRAWN RETRY COVERS NOBODY', () => {
  it('a retry whose raise did not answer covers its people until its window closes, then releases them', async () => {
    const c = seeded.untold;
    await anUntoldRetry(c, [1, 2], EARLY);
    expect((await retriesOf(c)).map((r) => r.proposalId)).toEqual([undefined]);
    /* While its window is open, #2 is refused on another retry: the run may be on chain. */
    await expect(aRetry(c, [1], LATER)).rejects.toThrow(/whose raise did not answer/u);
    at(EARLY.closesAt - now + 1);
    /* RED WHEN: the untold round counts after its window has closed - its people are then unretryable for ever. */
    const released = await aRetry(c, [1], LATER);
    expect((await retriesOf(c)).map((r) => r.proposalId)).toEqual([undefined, released.proposalId]);
    at(60);
  });

  it('a retry withdrawn before its window opened covers nobody', async () => {
    const c = seeded.withdrawn;
    const first = await aRetry(c, [1, 2], UNOPENED);
    await sent(c, first);
    expect((await retriesOf(c)).map((r) => r.proposalId)).toEqual([first.proposalId]);
    await expect(aRetry(c, [1], LATER)).rejects.toThrow(/already on retry/u);
    await withdrawn(c, first);
    expect((await retryFactsOf(c)).standingOf(first.proposalId)?.status).toBe('cancelled');
    /* RED WHEN: a withdrawn retry is still counted - the people it named can then never be retried. */
    const again = await aRetry(c, [1], LATER);
    expect((await retriesOf(c)).map((r) => r.proposalId)).toEqual([first.proposalId, again.proposalId]);
  });
});
