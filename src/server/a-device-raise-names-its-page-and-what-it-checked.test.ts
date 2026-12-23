/**
 * A raise or send from a signer's device names the page version that checked the vault and the payments it checked, and the
 * routes refuse one that does not; the ledger, worker, chain reads and the company's first state are named doubles.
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
const { aLegWrittenDownHere } = await import('../testing/a-leg-written-down-here.js');
const { payeeFor } = await import('vaults-core/testing/payees.js');
const { aCompanysRecordsReadHere } = await import('vaults-web-shared/testing/a-companys-records-read-here.js');
const { addressOfSlot, signInWithAWallet } = await import('../testing/wallet-session.js');
const { theNetwork } = await import('../network-setting.js');
const { toHex, newWrappingKeypair, signingPublicKeyOf } = await import('vaults-core/core/crypto.js');
const { paysCommitmentOf } = await import('vaults-core/core/proposal-filing.js');
const { legPaymentsHere, raiseOrderHere } = await import('vaults-web-shared/material-made-here.js');
const { directorySeats } = await import('vaults-web-shared/testing/directory-seats.js');
const { DEVICE_RAISE_VERSION, paymentsCheckedDigest } = await import('vaults-core/core/device-raise.js');

const NETWORK = theNetwork();
const SLOT = 81;
const USER = 'usr_device_raise_ada';
const VAULT = toHex(new Uint8Array(32).fill(0xb2));
/* Whichever asset this build can pay privately; the test names none. */
const PRIVATE = SEED_ASSETS.find((a) => a.ledger.shielded !== null)!;

/* ── the chain, and its door for a device's transaction ─────────────────── */

const ledger = new SimulatedLedger(MidnightCommitments);
const leaves = new Map<string, Hex>();
const sent: string[] = [];
Object.assign(ledger, {
  submitProvenCall: async (accountId: string, bytes: Uint8Array, circuit: string) => {
    const built: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
    sent.push(circuit);
    const signer = bodyString(built, 'signer');
    const order = bodyField(built, 'order');
    const by = { signerId: signer, leaf: leaves.get(`${accountId} ${signer}`)! };
    if (bodyField(order, 'circuit') === 'cancel') return ledger.cancel(accountId, bodyString(order, 'proposal'), by);
    const run = bodyField(order, 'run');
    const half = bodyField(order, 'half');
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
      by
    );
    return { ref: `tx_${r.proposalId.slice(0, 8)}`, at: r.at };
  }
});

/* ── the companies, written before the server starts ────────────────────── */

const now = Math.floor(Date.now() / 1000);
const WINDOW = { opensAt: String(now - 60), closesAt: String(now + 3_600) };

/* Ada's seat in each company's directory, as her wallet signed it, and the chain's read of it: a stand-in, as the relays check her seat against it. */
const seats = directorySeats();
const { store } = database;
const seeded = await (async () => {
  await store.makePerson({
    id: USER,
    email: 'ada@northwind.example',
    name: 'ada',
    keyBundle: null,
    keyBundleVersion: 0,
    walletKey: walletKeyOf(addressOfSlot(SLOT, NETWORK)),
    createdAt: '2026-09-23T00:00:00.000Z'
  });
  const accounts = new AccountService(store, ledger, MidnightCommitments);
  const aCompany = async (name: string, writtenDown: boolean) => {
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
    const { kept, roster } = await company.read(async (r) => ({
      kept: await r.getAccount(),
      roster: await r.newestRoster()
    }));
    const rec = kept!;
    for (const s of openAccount(rec, viewingKey, roster).signers)
      if (typeof s.leafCommitment === 'string') leaves.set(`${account} ${s.id}`, s.leafCommitment);
    await seats.claimOn(company, account, USER, created.secrets[0]!.signingSecret, 0x61);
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
    const seat = created.secrets[0]!;
    const proposalId = writtenDown
      ? (
          await aLegWrittenDownHere(company, here, runId, people, {
            opensAt: BigInt(WINDOW.opensAt),
            closesAt: BigInt(WINDOW.closesAt),
            vault: VAULT,
            account: companyAddress,
            seat: seat.signerId,
            signingSecret: seat.signingSecret as Hex
          })
        ).proposalId
      : undefined;
    /* The filing key of Ada's seat, which her device sends with every relay. */
    const filer = signingPublicKeyOf(seat.signingSecret as Hex);
    return {
      account,
      scope: created.scope,
      viewingKey,
      runId,
      signer: seat.signerId,
      proposalId,
      filer,
      sealedState,
      assetBlinding: here.assetBlinding
    };
  };
  return {
    /* One company per refusal, so a refusal that failed to refuse cannot turn the next case red for it. */
    raised: await aCompany('Raised', false),
    written: await aCompany('Written', true),
    sendsOnce: await aCompany('Sendsonce', true),
    withdrawn: await aCompany('Withdrawn', true)
  };
})();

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

/* ── what the device would have been handed, and what it would send ─────── */

/** What a device makes a written-down leg's payments from: the stored runs and proposals, under a directory believing their signer. */
type Seeded = (typeof seeded)['raised'];
/** The company's runs and proposals as a signer's device reads them, from the database the server serves. */
const recordsHere = (c: Seeded) =>
  aCompanysRecordsReadHere({
    company: c.account,
    person: USER,
    sealedState: c.sealedState,
    registry: productAssets,
    kept: () => store.at(c.scope),
    openOnChain: async () => (await ledger.status(c.account))?.openProposals ?? []
  });
const onTheDevice = async (c: Seeded) => legPaymentsHere(await recordsHere(c), c.account, c.runId, c.viewingKey as Hex);
/** What a signer's device makes a written-down leg's order from: the company's runs and proposals, as `onTheDevice` reads them. */
const writtenDown = async (c: Parameters<typeof onTheDevice>[0]) =>
  raiseOrderHere(await recordsHere(c), c.account, c.runId, c.viewingKey as Hex);
const digestOf = (payments: readonly { kind: string; token: string; amount: string }[]) =>
  paymentsCheckedDigest(payments);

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
  /* Ada's device sends one written down to the chain, then withdraws it there with the call it proves. */
  const w = seeded.withdrawn;
  const order = await writtenDown(w);
  const raise = Buffer.from(JSON.stringify({ signer: w.signer, order: order.order })).toString('base64');
  const sentOnce = await post(`/api/accounts/${w.account}/proposals/${w.proposalId!}/send`, {
    tx: raise,
    version: DEVICE_RAISE_VERSION,
    filer: w.filer
  });
  expect(sentOnce.status, JSON.stringify(sentOnce.body)).toBe(200);
  const cancel = Buffer.from(
    JSON.stringify({ signer: w.signer, order: { circuit: 'cancel', proposal: order.chainId } })
  ).toString('base64');
  const withdrawn = await post(`/api/accounts/${w.account}/proposals/${w.proposalId!}/cancel`, {
    tx: cancel,
    filer: w.filer
  });
  expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(200);
  expect(bodyField(withdrawn.body, 'status')).toBe('cancelled');
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  sent.length = 0;
});

describe('A SEND FROM A DEVICE NAMES ITS PAGE, AND CARRIES ONLY THE CALL IT PROVED', () => {
  const send = async (c: Seeded, more: Record<string, unknown>) =>
    post(`/api/accounts/${c.account}/proposals/${(await writtenDown(c)).proposalId}/send`, {
      tx: Buffer.from('{}').toString('base64'),
      filer: c.filer,
      ...more
    });

  it('3. A SEND THAT NAMES NO VERSION, OR ANOTHER, IS REFUSED, AND NOTHING IS SENT', async () => {
    const c = seeded.written;
    for (const [why, more] of [
      ['no version', {}],
      ['the version before', { version: DEVICE_RAISE_VERSION - 1 }],
      ['a version after', { version: DEVICE_RAISE_VERSION + 1 }],
      ['the right number spelled as a string', { version: String(DEVICE_RAISE_VERSION) }]
    ] as const) {
      const r = await send(c, more);
      /* RED WHEN: a send from a page that may not have checked the vault is sent. */
      expect(r.status, why).toBe(422);
      expect(bodyField(r.body, 'nothingWasSent'), why).toBe(true);
      expect(String(bodyField(r.body, 'error')), why).toMatch(/Reload the page and try again\. Nothing was sent\./u);
    }
    expect(sent).toEqual([]);
  });

  /* What the device checked is compared on the device; the send carries only the proven call and the page's version. */
  it('6. A SEND THAT CARRIES WHAT THE DEVICE CHECKED, OR A KEY, IS REFUSED AS A FIELD THE ROUTE DOES NOT TAKE, AND NOTHING IS SENT', async () => {
    const c = seeded.written;
    const checked = digestOf((await onTheDevice(c)).payments);
    for (const [why, more] of [
      ['the digest of what was checked', { version: DEVICE_RAISE_VERSION, checked }],
      ['the viewing key', { version: DEVICE_RAISE_VERSION, viewingKey: c.viewingKey }]
    ] as const) {
      const r = await send(c, more);
      /* RED WHEN: the send route stops being strict, so a key or anything the device checked rides in with the call. */
      expect(r.status, why).toBe(400);
      expect(bodyField(r.body, 'nothingWasSent'), why).toBe(true);
    }
    expect(sent).toEqual([]);
  });

  it('A SEND OF EXACTLY WHAT WAS WRITTEN DOWN GOES OUT', async () => {
    const c = seeded.sendsOnce;
    const order = await writtenDown(c);
    /* RED WHEN: what the leg was written down as paying is not what a signer's device makes its payments from the company's records - every good send is then refused on the device. */
    expect(order.pays).toBe(
      paysCommitmentOf(
        { vault: VAULT, asset: PRIVATE.code, payments: (await onTheDevice(c)).payments },
        order.order.half.proposalSalt,
        c.assetBlinding
      )
    );
    const built = Buffer.from(JSON.stringify({ signer: c.signer, order: order.order })).toString('base64');
    const ok = await post(`/api/accounts/${c.account}/proposals/${order.proposalId}/send`, {
      tx: built,
      version: DEVICE_RAISE_VERSION,
      filer: c.filer
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(sent).toEqual(['propose']);
  });

  it('A SEND OF A WITHDRAWN PROPOSAL IS REFUSED AS WITHDRAWN', async () => {
    const c = seeded.withdrawn;
    const id = c.proposalId!;
    const r = await post(`/api/accounts/${c.account}/proposals/${id}/send`, {
      tx: Buffer.from('{}').toString('base64'),
      version: DEVICE_RAISE_VERSION,
      filer: c.filer
    });
    /* RED WHEN: a withdrawn proposal is sent, or refused as anything a send again would mend. */
    expect(r.status).toBe(422);
    expect(bodyField(r.body, 'nothingWasSent')).toBe(true);
    expect(String(bodyField(r.body, 'error'))).toMatch(
      /this proposal is cancelled, so it is not sent to the chain\. Nothing was sent\./u
    );
    expect(sent).toEqual([]);
  });
});

describe("THE SERVICE HANDS OUT NOTHING A RAISE IS BUILT FROM: THE DEVICE MAKES IT FROM THE COMPANY'S RECORDS", () => {
  it("NO ROUTE ANSWERS WITH A LEG'S PAYMENTS, A WRITTEN-DOWN ORDER, THE LEGS OR WHAT A VAULT PAYS", async () => {
    const c = seeded.raised;
    for (const path of [
      'leg-payments',
      'raise-order',
      'legs',
      'retry-payments',
      'retry-order',
      'payments',
      'private-payments',
      'propose',
      'retry'
    ]) {
      const r = await post(`/api/runs/${c.runId}/${path}`, {
        viewingKey: c.viewingKey,
        indices: [0],
        proposalId: 'prp_x'
      });
      /* RED WHEN: a route that opened the run with the viewing key and handed out what a device makes for itself, or raised a run or a retry with it, is back. */
      expect(r.status, path).toBe(404);
      expect(JSON.stringify(r.body), path).not.toMatch(/amount|payments|leaves|salt/u);
    }
  });
});
