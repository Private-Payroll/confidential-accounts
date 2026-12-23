/**
 * A private run the vault stopped part way is retried from a signer's device, which alone can check its private payments;
 * the served routes refuse a private retry not marked as the device's. Over real HTTP, with named doubles.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import type { Server } from 'node:http';

import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { Hex } from 'vaults-core/core/crypto.js';
import { bodyField, bodyString } from 'vaults-core/testing/answer-body.js';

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

const { SimulatedLedger, SimulatedProofSystem } = await import('vaults-core/core/ledger.js');
const { MidnightCommitments } = await import('vaults-core/midnight/commitments.js');
const { handInWiring } = await import('../wiring/handed-in.js');
const { walletKeyOf } = await import('vaults-core/core/stored-keys.js');
const { openAccount } = await import('vaults-core/core/account.js');
const { AccountService } = await import('../core/account-service.js');
const { SEED_ASSETS, assets: productAssets } = await import('vaults-core/core/assets.js');
const { aRunDrawnHere, payeeHere, payingStateOf } = await import('../testing/payslips-of-a-run-drawn-here.js');
const { aLegWrittenDownHere, aRetryWrittenDownHere } = await import('../testing/a-leg-written-down-here.js');
const { payeeFor } = await import('vaults-core/testing/payees.js');
const { openSealedRun } = await import('vaults-core/core/run-legs.js');
const { aCompanysRecordsReadHere } = await import('vaults-web-shared/testing/a-companys-records-read-here.js');
const { retryOrderHere, retryPaymentsHere } = await import('vaults-web-shared/material-made-here.js');
const { addressOfSlot, signInWithAWallet } = await import('../testing/wallet-session.js');
const { theNetwork } = await import('../network-setting.js');
const { toHex, newWrappingKeypair, signingPublicKeyOf } = await import('vaults-core/core/crypto.js');
const { directorySeats } = await import('vaults-web-shared/testing/directory-seats.js');
const { DEVICE_RAISE_VERSION, paymentsCheckedDigest } = await import('vaults-core/core/device-raise.js');
const { paysCommitmentOf } = await import('vaults-core/core/proposal-filing.js');

const NETWORK = theNetwork();
const SLOT = 82;
const USER = 'usr_device_retry_ada';
const VAULT = toHex(new Uint8Array(32).fill(0xb3));
/* Whichever asset this build can pay privately; the test names none. */
const PRIVATE = SEED_ASSETS.find((a) => a.ledger.shielded !== null)!;

/* ── the chain, and its door for a device's transaction ─────────────────── */

const ledger = new SimulatedLedger(MidnightCommitments);
const leaves = new Map<string, Hex>();
const sent: string[] = [];
/* A double: the simulated ledger records no payments, and a retry is refused until who was paid can be said; here nobody on these runs is. */
Object.assign(ledger, { paidAmong: async () => ({ known: true, paid: [] }) });
Object.assign(ledger, {
  submitProvenCall: async (accountId: string, bytes: Uint8Array, circuit: string) => {
    const built: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
    sent.push(circuit);
    const signer = bodyString(built, 'signer');
    const run = bodyField(bodyField(built, 'order'), 'run');
    const half = bodyField(bodyField(built, 'order'), 'half');
    const r = await ledger.proposeRun(
      accountId,
      {
        root: bodyString(run, 'root'),
        payees: BigInt(bodyString(run, 'payees')),
        opensAt: BigInt(bodyString(run, 'opensAt')),
        closesAt: BigInt(bodyString(run, 'closesAt')),
        vault: bodyString(run, 'vault')
      },
      {
        asset: PRIVATE.code,
        amount: BigInt(bodyString(half, 'changeAmount')),
        batchDigest: bodyString(half, 'changeBatchDigest'),
        salt: bodyString(half, 'proposalSalt')
      },
      { signerId: signer, leaf: leaves.get(`${accountId} ${signer}`)! }
    );
    return { ref: `tx_${r.proposalId.slice(0, 8)}`, at: r.at };
  }
});

/* ── the companies, each with a leg the chain holds, written before the server starts ── */

/* The clock is the test's: each leg's window closes half a minute on and the clock moves a minute past it, since a retry is
 * raised only once the leg's own round can no longer pay; each retry's window then stays open an hour. */
vi.useFakeTimers({ toFake: ['Date'] });
const now = Math.floor(Date.now() / 1000);
const LEG_WINDOW = { opensAt: String(now - 60), closesAt: String(now + 30) };
const WINDOW = { opensAt: String(now + 30), closesAt: String(now + 3_600) };
const atTheLegsRaise = () => vi.setSystemTime(now * 1000);
const afterTheLegsWindow = () => vi.setSystemTime((now + 60) * 1000);
/* The people the vault did not reach: the second and the third of three. */
const UNPAID = [1, 2];

const { store } = database;
await store.makePerson({
  id: USER,
  email: 'ada@northwind.example',
  name: 'ada',
  keyBundle: null,
  keyBundleVersion: 0,
  walletKey: walletKeyOf(addressOfSlot(SLOT, NETWORK)),
  createdAt: '2026-09-23T00:00:00.000Z'
});
/* The service makes each company; its people, run, leg and retry are made as a signer's device makes them. */
const accounts = new AccountService(store, ledger, MidnightCommitments);

/* Ada's seat in each company's directory, as her wallet signed it, and the chain's read of it: a stand-in, as the relays check her seat against it. */
const seats = directorySeats();
const aStoppedRun = async (name: string) => {
  const created = await accounts.create(
    name,
    [{ name: 'Ada', role: 'admin', userId: USER }],
    1,
    undefined,
    drawCompanyLabel()
  );
  const { viewingKey } = created;
  const account = created.account.id;
  const { scope } = created;
  const company = store.at(scope);
  const rec = (await company.read((reads) => reads.getAccount()))!;
  for (const s of openAccount(rec, viewingKey, await company.read((reads) => reads.newestRoster())).signers)
    if (typeof s.leafCommitment === 'string') leaves.set(`${account} ${s.id}`, s.leafCommitment);
  await seats.claimOn(company, account, USER, created.secrets[0]!.signingSecret, 0x62);
  const here = {
    accountId: account,
    viewingKey: viewingKey as Hex,
    label: rec.companyLabel!,
    registry: productAssets,
    ...payingStateOf((await ledger.fetch(account, 0))!.sealedState, viewingKey as Hex)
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
  const seat = created.secrets[0]!;
  const by = { seat: seat.signerId, signingSecret: seat.signingSecret as Hex, vault: VAULT, account: companyAddress };
  atTheLegsRaise();
  /* The leg, raised and written down on Ada's device and taken by the chain, whose window then closes with #2 and #3 unpaid. */
  const leg = await aLegWrittenDownHere(company, here, runId, people, {
    ...by,
    opensAt: BigInt(LEG_WINDOW.opensAt),
    closesAt: BigInt(LEG_WINDOW.closesAt)
  });
  const raised = openSealedRun((await company.read((reads) => reads.getRun(runId)))!, viewingKey as Hex);
  const legRaised = Object.values(raised.payout!)[0]!;
  await ledger.proposeRun(
    account,
    {
      root: legRaised.root,
      payees: legRaised.payees,
      opensAt: legRaised.opensAt,
      closesAt: legRaised.closesAt,
      vault: VAULT
    },
    {
      asset: PRIVATE.code,
      amount: leg.amount,
      batchDigest: leg.batchDigest,
      salt: leg.salt
    },
    { signerId: seat.signerId, leaf: leaves.get(`${account} ${seat.signerId}`)! }
  );
  afterTheLegsWindow();
  /* The retry of #2 and #3, written down on Ada's device and not yet sent. */
  const retry = await aRetryWrittenDownHere(company, here, runId, UNPAID, {
    ...by,
    opensAt: BigInt(WINDOW.opensAt),
    closesAt: BigInt(WINDOW.closesAt)
  });
  const filer = signingPublicKeyOf(seat.signingSecret as Hex);
  return {
    account,
    scope,
    viewingKey,
    runId,
    signer: seat.signerId,
    leg: leg.proposalId,
    retryId: retry.proposalId,
    filer,
    assetBlinding: here.assetBlinding,
    sealedState: (await ledger.fetch(account, 0))!.sealedState
  };
};

const seeded = {
  written: await aStoppedRun('Written'),
  sendsOnce: await aStoppedRun('Sendsonce')
};

handInWiring({
  name: 'simulated',
  commitments: MidnightCommitments,
  createLedger: () => ledger,
  createProofSystem: () => new SimulatedProofSystem(),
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
const post = (path: string, body: unknown) => call('POST', path, { token, body });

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
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  sent.length = 0;
});

/* ── what the device would have been handed, and what it would send ─────── */

type Company = (typeof seeded)['written'];
/** The company's runs and proposals as a signer's device reads them, from the database the server serves. */
const recordsHere = (c: Company) =>
  aCompanysRecordsReadHere({
    company: c.account,
    person: USER,
    sealedState: c.sealedState,
    registry: productAssets,
    kept: () => store.at(c.scope),
    openOnChain: async () => (await ledger.status(c.account))?.openProposals ?? []
  });
/** What a signer's device pays the people at `indices` of the leg: their recorded payments. */
const retryPayments = async (c: Company, indices: number[]) =>
  retryPaymentsHere(await recordsHere(c), c.account, c.runId, c.viewingKey as Hex, indices);
const digestOf = (payments: readonly { kind: string; token: string; amount: string }[]) =>
  paymentsCheckedDigest(payments);

describe('A RETRY WRITTEN DOWN ON A DEVICE IS SENT ONLY FROM THE CURRENT PAGE, AS THE CALL IT PROVED', () => {
  const send = (c: Company & { retryId?: string; filer: string }, more: Record<string, unknown>) =>
    post(`/api/accounts/${c.account}/proposals/${c.retryId}/send`, {
      tx: Buffer.from('{}').toString('base64'),
      filer: c.filer,
      ...more
    });

  it('3c. A RETRY SEND FROM AN OUT-OF-DATE PAGE, OR CARRYING WHAT THE DEVICE CHECKED, IS REFUSED, AND NOTHING IS SENT', async () => {
    const c = seeded.written;
    const asked = (await retryPayments(c, UNPAID)).payments;
    for (const [why, more, status] of [
      ['no version', {}, 422],
      ['another version', { version: DEVICE_RAISE_VERSION + 1 }, 422],
      [
        'the digest of what was checked beside the call',
        { version: DEVICE_RAISE_VERSION, checked: digestOf(asked) },
        400
      ]
    ] as const) {
      const r = await send(c, more);
      /* RED WHEN: a retry is sent from a page that may not have checked the vault, or the send route takes more than the call. */
      expect(r.status, why).toBe(status);
      expect(bodyField(r.body, 'nothingWasSent'), why).toBe(true);
    }
    expect(sent).toEqual([]);
  });

  it('A SEND OF EXACTLY THE RETRY WRITTEN DOWN GOES OUT', async () => {
    const c = seeded.sendsOnce;
    const o = await retryOrderHere(await recordsHere(c), c.account, c.runId, c.viewingKey as Hex, c.retryId);
    /* RED WHEN: the retry written down names other people than the device was asked to retry. */
    expect(o.indices).toEqual(UNPAID);
    /* RED WHEN: what the retry was written down as paying is not what a signer's device makes those people's payments from the leg's record. */
    expect(o.pays).toBe(
      paysCommitmentOf(
        { vault: VAULT, asset: PRIVATE.code, payments: (await retryPayments(c, UNPAID)).payments },
        o.order.half.proposalSalt,
        c.assetBlinding
      )
    );
    const order = o.order;
    const built = Buffer.from(JSON.stringify({ signer: c.signer, order })).toString('base64');
    const ok = await send({ ...c }, { tx: built, version: DEVICE_RAISE_VERSION });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(sent).toEqual(['propose']);
  });
});
