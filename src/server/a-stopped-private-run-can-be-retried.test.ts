/**
 * After a private run stopped part way, a signer's device writes down a retry, and another reading of the company's
 * records gives the same people and payments. It is not sent or paid here; the ledger and clock are stand-ins.
 */
import { describe, expect, it, vi } from 'vitest';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);

import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { Hex } from 'vaults-core/core/crypto.js';

import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { useOnlyTheseSettings } from '../testing/server-under-test.js';

const database = await aDatabaseForTheWholeFile();
useOnlyTheseSettings({
  ALLOW_SIMULATED_COMPANY_ADDRESS: '1',
  DATABASE_URL: database.url,
  SERVE: '0',
  APP_ORIGIN: 'https://payroll.example'
});

const { SimulatedLedger } = await import('vaults-core/core/ledger.js');
const { MidnightCommitments } = await import('vaults-core/midnight/commitments.js');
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
const { addressOfSlot } = await import('../testing/wallet-session.js');
const { theNetwork } = await import('../network-setting.js');
const { toHex, newWrappingKeypair, signingPublicKeyOf } = await import('vaults-core/core/crypto.js');
const { directorySeats } = await import('vaults-web-shared/testing/directory-seats.js');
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
/* A double: the simulated ledger records no payments, and a retry is refused until who was paid can be said; here nobody on these runs is. */
Object.assign(ledger, { paidAmong: async () => ({ known: true, paid: [] }) });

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

describe('A RETRY WRITTEN DOWN ON A DEVICE IS MADE AGAIN FROM THE RECORDS AS IT WAS WRITTEN', () => {
  it('IT NAMES THE PEOPLE ASKED FOR AND COMMITS TO THEIR PAYMENTS', async () => {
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
  });
});
