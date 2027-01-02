/**
 * The payments a device makes for an approved retry: only its people, each at their leaf on the leg, against the
 * retry's own round; and who a page offers to retry. None is sent: HTTP is real, the ledger and clock are stand-ins.
 */
import { runsFiledBy } from 'vaults-core/testing/runs-a-seat-filed.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import type { Server } from 'node:http';

import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { servedProposalsOf, servedRunsOf } from 'vaults-core/core/company-records-served.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { CLOCK_AHEAD_SECONDS } from 'vaults-core/core/proposal-filing.js';
import { noOneOffsHere } from 'vaults-web-shared/testing/no-one-offs.js';
import { everyRunAndProposalEntered, roundsOnATestChain } from 'vaults-web-shared/testing/record-tree-double.js';

import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';

const database = await aDatabaseForTheWholeFile();
useOnlyTheseSettings({
  ALLOW_SIMULATED_COMPANY_ADDRESS: '1',
  DATABASE_URL: database.url,
  SERVE: '0',
  APP_ORIGIN: 'https://payroll.example'
});

const ORIGIN = 'https://payroll.example';

const { theWalletSendsTo } = await import('vaults-web-shared/testing/the-persons-wallet-sends.js');
const { SimulatedLedger } = await import('vaults-core/core/ledger.js');
const { MidnightCommitments } = await import('vaults-core/midnight/commitments.js');
const { payKeyCommitmentOf } = await import('vaults-core/midnight/pay-key-commitment.js');
const { handInWiring } = await import('../wiring/handed-in.js');
const { walletKeyOf } = await import('vaults-core/core/stored-keys.js');
const { openAccount } = await import('vaults-core/core/account.js');
const { AccountService } = await import('../core/account-service.js');
const { runLegOf, openSealedRun } = await import('vaults-core/core/run-legs.js');
const { SEED_ASSETS, assets: productAssets } = await import('vaults-core/core/assets.js');
const { aRunDrawnHere, payeeHere, payingStateOf } = await import('../testing/payslips-of-a-run-drawn-here.js');
const { aLegWrittenDownHere, aRetryWrittenDownHere } = await import('../testing/a-leg-written-down-here.js');
const { payeeFor } = await import('vaults-core/testing/payees.js');
const { directorySeats } = await import('vaults-web-shared/testing/directory-seats.js');
const { raiseOrderHere, retryOrderHere } = await import('vaults-web-shared/material-made-here.js');
const { aCompanysRecordsReadHere, aOneSeatDirectory, ONE_SEAT, ONE_SEATS_COMMITTEE } =
  await import('vaults-web-shared/testing/a-companys-records-read-here.js');
const { buildRun, buildRetryRun } = await import('vaults-core/midnight/payout-tree.js');
const { pathToWire } = await import('vaults-core/midnight/private-payment-wire.js');
const { vaultDetails } = await import('vaults-core/testing/vault-details.js');
const { addressOfSlot, signInWithAWallet } = await import('../testing/wallet-session.js');
const { theNetwork } = await import('../network-setting.js');
const { toHex, newWrappingKeypair, signingPublicKeyOf } = await import('vaults-core/core/crypto.js');
const { unpaidToRetry } = await import('vaults-web-shared/payroll-run-on-device.js');
const { paymentViewHere, privatePaymentsHere } = await import('vaults-web-shared/payments-made-here.js');
const { signedFoundingState } = await import('vaults-core/core/founding-state.js');
const { newSigningKeypair } = await import('vaults-core/core/crypto.js');
const { pureCircuits } = await import('vaults-contracts/account');

const NETWORK = theNetwork();
const SLOT = 83;
const USER = 'usr_retry_once_ada';
const VAULT = toHex(new Uint8Array(32).fill(0xc4));
const PRIVATE = SEED_ASSETS.find((a) => a.ledger.shielded !== null)!;

/* ── the chain, its door for a device's transaction, and its answer to who was paid ── */

const ledger = new SimulatedLedger(MidnightCommitments);
const signerLeaves = new Map<string, Hex>();
/** The leaves the account records as paid. The simulated ledger records none, so this file says. */
const paidLeaves = new Set<string>();
/** When set, the next question about who was paid waits until the test lets it go. */
let heldQuestion: { asked: boolean; opened: Promise<void> } | null = null;
Object.assign(ledger, {
  paidAmong: async (_account: string, leaves: Hex[]) => {
    const hold = heldQuestion;
    if (hold) {
      heldQuestion = null;
      hold.asked = true;
      await hold.opened;
    }
    return { known: true, paid: leaves.filter((l) => paidLeaves.has(l)) };
  }
});
/** The chain taking the raise a person's own wallet sends, as the stand-in ledger proposes it. */
const takesProvenCalls = {
  submitProvenCall: async (accountId: string, bytes: Uint8Array) => {
    const built = JSON.parse(Buffer.from(bytes).toString('utf8'));
    const o = built.order;
    const r = await ledger.proposeRun(
      accountId,
      {
        root: o.run.root,
        payees: BigInt(o.run.payees),
        opensAt: BigInt(o.run.opensAt),
        closesAt: BigInt(o.run.closesAt),
        vault: o.run.vault
      },
      {
        asset: PRIVATE.code,
        amount: BigInt(o.half.changeAmount),
        batchDigest: o.half.changeBatchDigest,
        salt: o.half.proposalSalt
      },
      { signerId: built.signer, leaf: signerLeaves.get(`${accountId} ${built.signer}`)! }
    );
    return { ref: `tx_${r.proposalId.slice(0, 8)}`, at: r.at };
  }
};

/* ── the clock, and the companies ─────────────────────────────────────────── */

vi.useFakeTimers({ toFake: ['Date'] });
const now = Math.floor(Date.now() / 1000);
const LEG_WINDOW = { opensAt: String(now - 60), closesAt: String(now + 30) };
/* A retry's window, open from when the leg's closes. */
const WINDOW = { opensAt: String(now + 30), closesAt: String(now + 3_600) };
const atTheLegsRaise = () => vi.setSystemTime(now * 1000);
/* Once the chain surely holds the leg's window closed and a retry's surely open, by a clock that may be off the chain's. */
const afterTheLegsWindow = () => vi.setSystemTime((now + 60 + 2 * CLOCK_AHEAD_SECONDS) * 1000);

const { store } = database;
await store.makePerson({
  id: USER,
  email: 'ada@retry-once.example',
  name: 'ada',
  keyBundle: null,
  keyBundleVersion: 0,
  walletKey: walletKeyOf(addressOfSlot(SLOT, NETWORK)),
  createdAt: '2026-09-23T00:00:00.000Z'
});
const accounts = new AccountService(store, ledger, MidnightCommitments);

/** A company with three people on one private leg, raised and held by the chain. */
/* Ada's seat in each directory, as her wallet signed it: the relays check the sending seat against it. */
const seats = directorySeats();
const LEG = runLegOf(PRIVATE.code, 'shielded');
const aCompany = async (name: string, legWindowOpen = false) => {
  const created = await accounts.create(
    name,
    [{ name: 'Ada', role: 'admin', userId: USER }],
    1,
    undefined,
    drawCompanyLabel()
  );
  const { viewingKey } = created;
  const account = created.account.id;
  const company = store.at(created.scope);
  const rec = (await company.read((r) => r.getAccount()))!;
  for (const s of openAccount(rec, viewingKey, await company.read((reads) => reads.newestRoster())).signers)
    if (typeof s.leafCommitment === 'string') signerLeaves.set(`${account} ${s.id}`, s.leafCommitment);
  const seat = created.secrets[0]!;
  await seats.claimOn(company, account, USER, seat.signingSecret, 0x63);
  const sealedState = (await ledger.fetch(account, 0))!.sealedState;
  const here = {
    accountId: account,
    viewingKey: viewingKey as Hex,
    label: rec.companyLabel!,
    registry: productAssets,
    ...payingStateOf(sealedState, viewingKey as Hex)
  };
  /* Admitted on a signer's device: paid privately at their own address, their slips sealed to their own key. */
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
  const window = legWindowOpen ? WINDOW : LEG_WINDOW;
  const by = { seat: seat.signerId, signingSecret: seat.signingSecret as Hex, vault: VAULT, account: companyAddress };
  /* The leg, raised and written down on Ada's device; it is sent to the chain over the served route once the server is up. */
  const written = await aLegWrittenDownHere(company, here, runId, people, {
    ...by,
    opensAt: BigInt(window.opensAt),
    closesAt: BigInt(window.closesAt),
    createdAt: new Date(now * 1000).toISOString()
  });
  const legLeaves = openSealedRun((await company.read((r) => r.getRun(runId)))!, viewingKey as Hex).payout![LEG]!
    .leaves as Hex[];
  return {
    account,
    company,
    viewingKey,
    runId,
    seat,
    here,
    by,
    sealedState,
    filer: signingPublicKeyOf(seat.signingSecret as Hex),
    leg: { id: written.proposalId, chainId: written.chainId },
    legLeaves
  };
};
type Company = Awaited<ReturnType<typeof aCompany>>;

/* A retry of the people at `indices`, raised and written down on Ada's device once the leg's window has closed. */
const aRetry = (c: Company, indices: number[]) =>
  aRetryWrittenDownHere(c.company, c.here, c.runId, indices, {
    ...c.by,
    opensAt: BigInt(WINDOW.opensAt),
    closesAt: BigInt(WINDOW.closesAt),
    createdAt: new Date((now + 60) * 1000).toISOString()
  });

const seeded = {
  paysARetry: await aCompany('Paysaretry'),
  stillPaying: await aCompany('Stillpaying', true),
  view: await aCompany('View')
};
const approvedRetry = await aRetry(seeded.paysARetry, [1, 2]);
const viewRetry = await aRetry(seeded.view, [1]);

handInWiring({
  name: 'simulated',
  commitments: MidnightCommitments,
  createLedger: () => ledger,
  directoryChain: seats.directoryChain
});

const { app } = await importTheServer();

let server: Server;
let base: string;
let token = '';
type Res = { status: number; body: unknown };
const call = async (method: string, path: string, opts: { token?: string; body?: unknown } = {}): Promise<Res> => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

/** The leg as the service keeps it now, opened with the company's key. */
const legNow = async (c: Company) =>
  openSealedRun((await c.company.read((r) => r.getRun(c.runId)))!, c.viewingKey as Hex).payout![LEG]!;
const retriesOf = async (c: Company) => (await legNow(c)).retries ?? [];
/** The company's runs and proposals as a signer's device reads them, from the database the server serves. */
const recordsOf = (c: Company) =>
  aCompanysRecordsReadHere({
    company: c.account,
    person: USER,
    sealedState: c.sealedState,
    registry: productAssets,
    kept: () => c.company,
    openOnChain: async () => (await ledger.status(c.account))?.openProposals ?? []
  });

beforeAll(async () => {
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const a = server.address();
  if (!a || typeof a === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${a.port}`;
  const signedIn = await signInWithAWallet(call, { slot: SLOT, origin: ORIGIN, network: NETWORK });
  expect(signedIn.userId).toBe(USER);
  token = signedIn.token;
  /* Ada's wallet sends what her device wrote down, and the service is told to read it: each leg while its window is open, then each retry once it has closed. */
  const sendFromAda = async (c: Company, id: string, order: () => Promise<unknown>) => {
    const tx = Buffer.from(JSON.stringify({ signer: c.seat.signerId, order: await order() })).toString('base64');
    await theWalletSendsTo(c.account, takesProvenCalls.submitProvenCall).toChain(tx, {
      kind: 'account-call',
      contract: c.account,
      circuit: 'propose'
    });
    const r = await call('POST', `/api/accounts/${c.account}/proposals/${id}/standing`, { token, body: {} });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  atTheLegsRaise();
  for (const c of Object.values(seeded))
    await sendFromAda(
      c,
      c.leg.id,
      async () => (await raiseOrderHere(await recordsOf(c), c.account, c.runId, c.viewingKey as Hex)).order
    );
  afterTheLegsWindow();
  for (const [c, r] of [
    [seeded.paysARetry, approvedRetry],
    [seeded.view, viewRetry]
  ] as const) {
    await sendFromAda(
      c,
      r.proposalId,
      async () =>
        (await retryOrderHere(await recordsOf(c), c.account, c.runId, c.viewingKey as Hex, r.proposalId)).order
    );
  }
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  vi.useRealTimers();
});
beforeEach(() => {
  paidLeaves.clear();
});

/** A read a view of this file never makes. */
const notReadHere = (): never => {
  throw new Error('this view never makes this read');
};
const viewHere = (c: Company) => {
  const api = async (path: string) => (await call('GET', path, { token })).body;
  const unread = async (): Promise<never> => {
    throw new Error("a payment view reads only the company's runs, its proposals and who filed them");
  };
  const founder = newSigningKeypair();
  return paymentViewHere(
    everyRunAndProposalEntered(
      {
        oneOffs: noOneOffsHere(),
        directory: () => aOneSeatDirectory(c.account, 'ada', founder.publicKey),
        people: unread,
        state: unread,
        runs: async () =>
          runsFiledBy(servedRunsOf(await api(`/api/accounts/${c.account}/runs`)), c.account, founder.secret),
        proposals: async () => servedProposalsOf(await api(`/api/accounts/${c.account}/proposals`)),
        /* Where each proposal stands, as the person's own wallet reads this file's chain. */
        roundsOnChain: roundsOnATestChain(async () => (await ledger.status(c.account))?.openProposals ?? []),
        registry: productAssets,
        roundIdentity: pureCircuits,
        payments: {
          payKeyCircuits: pureCircuits,
          paidOnceOf: notReadHere,
          paidMovementOf: notReadHere,
          read: async () => notReadHere()
        },
        policy: async () => notReadHere()
      },
      c.account,
      [founder.secret]
    ),
    c.account,
    c.runId,
    c.viewingKey,
    {
      detailsOf: vaultDetails,
      runPayload: pureCircuits.runPayload,
      proposalIdOf: pureCircuits.proposalIdOf,
      paidAmong: (leaves) => ledger.paidAmong(c.account, [...leaves])
    }
  );
};
/** What a vault is handed to pay a leg or a retry, as a device makes it from the served runs and proposals and a re-signed first state. */
const paysHere = async (c: Company, retry?: string) => {
  const api = async (path: string) => (await call('GET', path, { token })).body;
  const founder = newSigningKeypair();
  const state = signedFoundingState(
    c.account,
    { keyEpoch: 0, sealed: (await ledger.fetch(c.account, 0))!.sealedState },
    founder.secret
  );
  return privatePaymentsHere(
    everyRunAndProposalEntered(
      {
        oneOffs: noOneOffsHere(),
        directory: () => aOneSeatDirectory(c.account, 'ada', founder.publicKey),
        people: async () => ({ people: [], notBelieved: [], notPayable: [] }),
        state: async (id: string) => (id === '0' ? state : null),
        runs: async () =>
          runsFiledBy(servedRunsOf(await api(`/api/accounts/${c.account}/runs`)), c.account, founder.secret),
        proposals: async () => servedProposalsOf(await api(`/api/accounts/${c.account}/proposals`)),
        /* Where each proposal stands, as the person's own wallet reads this file's chain. */
        roundsOnChain: roundsOnATestChain(async () => (await ledger.status(c.account))?.openProposals ?? []),
        registry: productAssets,
        roundIdentity: pureCircuits,
        payments: {
          payKeyCircuits: pureCircuits,
          paidOnceOf: pureCircuits.paidOnceOf,
          paidMovementOf: pureCircuits.paidMovementOf,
          read: async () => ({
            payKeyCommitments: [payKeyCommitmentOf(c.here.payKey)],
            payKeyLinks: ['00'.repeat(32)],
            payKeyWraps: [],
            held: [],
            heldBefore: [],
            openRounds: [],
            entries: 0
          })
        },
        policy: async () => notReadHere()
        /* Founded on the chain by that seat, its first anchor holding the first state. */
      },
      c.account,
      [founder.secret],
      { seat: ONE_SEAT, signingSecret: founder.secret, records: [state], committee: [ONE_SEATS_COMMITTEE] }
    ),
    c.account,
    c.runId,
    c.viewingKey,
    {
      detailsOf: vaultDetails,
      runPayload: pureCircuits.runPayload,
      proposalIdOf: pureCircuits.proposalIdOf,
      paidAmong: (leaves) => ledger.paidAmong(c.account, [...leaves])
    },
    undefined,
    retry
  );
};

describe('1. AN APPROVED PRIVATE RETRY IS PAID, AND ONLY ITS PEOPLE ARE PAID', () => {
  it('the device makes the payments of the retry named, against its own round, and only the people it names', async () => {
    const c = seeded.paysARetry;
    const retryRecord = (await c.company.read((r) => r.getProposal(approvedRetry.proposalId)))!;
    /* The chain holds the retry with the one approval a threshold of one needs: a signer's device reads it as approved. */
    const held = (await ledger.status(c.account))?.openProposals.find(
      (p) => p.id.toLowerCase() === retryRecord.chainId.toLowerCase()
    );
    expect(held?.approvals).toBe(1);
    /* RED WHEN: only the leg's own round is read - an approved retry then has nothing a vault can pay. */
    const r = { body: await paysHere(c, approvedRetry.proposalId) };
    /* RED WHEN: the order names the leg's round, so a vault pays against the wrong approval. The root, count and window are the retry's own. */
    expect(r.body.proposal).toBe(retryRecord.chainId);
    expect(r.body.proposal).not.toBe(c.leg.chainId);
    const written = (await retriesOf(c)).find((x) => x.proposalId === approvedRetry.proposalId)!;
    expect(r.body.root).toBe(written.root);
    /* RED WHEN: the retry is paid over the leg's whole tree - an approval of it would then let anybody on the leg be paid. Its own tree pays its two. */
    expect(r.body.payees).toBe('2');
    expect(r.body.root).not.toBe((await legNow(c)).root);
    expect([r.body.opensAt, r.body.closesAt]).toEqual([WINDOW.opensAt, WINDOW.closesAt]);
    expect(r.body.salt).toBe(approvedRetry.salt);
    /* RED WHEN: anybody the retry does not name is offered to pay - #1 was paid by the leg, or is some other round's. */
    expect(r.body.payments.map((p) => p.index)).toEqual([1, 2]);
    /* RED WHEN: a person is paid at a leaf other than the one the leg already holds for them - a second payment nothing would refuse. */
    expect(r.body.payments.map((p) => p.leaf)).toEqual([c.legLeaves[1], c.legLeaves[2]]);
    /* RED WHEN: a payment's path is not its place in the retry's own tree - the vault then finds it is not in the approved round. */
    const leg = await legNow(c);
    const retryTree = buildRetryRun(
      buildRun(
        { accountId: c.account, runId: leg.runId, payKeyEpoch: leg.payKeyEpoch },
        [...leg.facts],
        vaultDetails,
        { key: c.here.payKey, records: [...(leg.records ?? [])] },
        PRIVATE.code
      ),
      [1, 2]
    );
    expect(r.body.payments.map((p) => p.path)).toEqual([0, 1].map((i) => pathToWire(retryTree.payeeArgs(i).path)));
    expect(retryTree.tree.root).toBe(written.root);

    /* The leg's own payments: all three, against the leg's round. */
    const wholeLeg = await paysHere(c);
    expect(wholeLeg.proposal).toBe(c.leg.chainId);
    expect(wholeLeg.payments.map((p) => p.index)).toEqual([0, 1, 2]);
  });

  it('reports a retry person the account records paid as paid, and pays nothing for a proposal that is not a retry of this run', async () => {
    const c = seeded.paysARetry;
    paidLeaves.add(c.legLeaves[2]!);
    const r = await paysHere(c, approvedRetry.proposalId);
    /* RED WHEN: the retry's payments are not asked about by their own leaves - a paid person is offered to pay again. */
    expect(r.payments.map((p) => [p.index, p.paid])).toEqual([
      [1, false],
      [2, true]
    ]);
    /* RED WHEN: the leg's own round, named as if a retry, is answered as one. */
    await expect(paysHere(c, c.leg.id)).rejects.toThrow(/records no retry raised as that proposal/u);
    await expect(paysHere(c, 'prp_nowhere')).rejects.toThrow(/records no retry raised as that proposal/u);
  });
});

describe('6. RETRY IS NOT OFFERED WHILE THE RUN IS PAYING, NOR FOR PEOPLE A SENT RETRY COVERS', () => {
  it("while the leg's own window is open, the page is offered nobody", async () => {
    const c = seeded.stillPaying;
    const view = await viewHere(c);
    /* RED WHEN: the page's choice ignores the view's phase AND reads its outstanding rather than its stranded - all three are then offered while the leg can still pay them. */
    expect(view.answered && view.status.phase).toBe('open');
    expect(unpaidToRetry(view)).toEqual([]);
  });

  it("once the leg's window has closed, the page is offered only the people nothing can still pay", async () => {
    const c = seeded.view;
    const view = await viewHere(c);
    expect(view.answered && view.status.phase).toBe('closed');
    /* RED WHEN: #2, whom a sent retry can still pay, is offered again - the company would refuse it. */
    expect(unpaidToRetry(view)).toEqual([0, 2]);
  });
});
