/**
 * Two devices act on one proposal at once, through the page's own device module and the served relays, and the record is
 * right afterwards. The ledger, the device's worker and chain reads, and the chain's seat holders are named doubles.
 */
import type { Server } from 'node:http';

import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';
import type { Hex } from 'vaults-core/core/crypto.js';
import { bodyField, bodyString } from 'vaults-core/testing/answer-body.js';
import { TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { runsFiledBy } from 'vaults-core/testing/runs-a-seat-filed.js';
import type { RoundOnThePage } from 'vaults-web-shared/governed-call-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import type { RaiseDoors } from 'vaults-web-shared/payroll-run-on-device.js';
import { type CompanyRecordsHere, standingOnChainHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { noOneOffsHere } from 'vaults-web-shared/testing/no-one-offs.js';
import {
  everyRunAndProposalEntered,
  heldEntering,
  roundsOnATestChain
} from 'vaults-web-shared/testing/record-tree-double.js';
import { viewOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { aGate } from '../testing/a-gate.js';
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
const { versionOf } = await import('../db/postgres-store.js');
const { walletKeyOf } = await import('vaults-core/core/stored-keys.js');
const { openAccount } = await import('vaults-core/core/account.js');
const { AccountService } = await import('../core/account-service.js');
const { aRunDrawnHere, payeeHere, payingStateOf } = await import('../testing/payslips-of-a-run-drawn-here.js');
const { aLegWrittenDownHere } = await import('../testing/a-leg-written-down-here.js');
const { payeeFor } = await import('vaults-core/testing/payees.js');
const { raiseOrderHere } = await import('vaults-web-shared/material-made-here.js');
const { DEVICE_RAISE_VERSION } = await import('vaults-core/core/device-raise.js');
const { registryWithTestPrivateForms, aVaultHolding } = await import('vaults-core/testing/assets.js');
const { addressOfSlot, signInWithAWallet } = await import('../testing/wallet-session.js');
const { theNetwork } = await import('../network-setting.js');
const { toHex, fromHex, newSigningKeypair, newWrappingKeypair, signingPublicKeyOf } =
  await import('vaults-core/core/crypto.js');
const { pureCircuits } = await import('vaults-contracts/account');
const { directorySeats } = await import('vaults-web-shared/testing/directory-seats.js');
const { signedFoundingState } = await import('vaults-core/core/founding-state.js');
const device = {
  ...(await import('vaults-web-shared/governed-call-on-device.js')),
  ...(await import('vaults-web-shared/payroll-run-on-device.js')),
  ...(await import('vaults-web-shared/proposal-approved-on-device.js')),
  ...(await import('vaults-web-shared/proposal-withdrawn-on-device.js'))
};
const { chainReadThroughTheWallet } = await import('vaults-web-shared/spending-policy-here.js');
const { spendingPolicyKeysOf } = await import('vaults-web-shared/governed-call-builder.js');

const NETWORK = theNetwork();
const SLOTS = { ada: 71, blake: 72, cy: 73, cleo: 74 } as const;
/** Cy signs in and is a member of none of these companies. */
const USERS = {
  ada: 'usr_two_devices_ada',
  blake: 'usr_two_devices_blake',
  cy: 'usr_two_devices_cy',
  cleo: 'usr_two_devices_cleo'
} as const;
const VAULT = toHex(new Uint8Array(32).fill(0xa1));

/* ── the chain, and its door for a device's transaction ─────────────────── */

const ledger = new SimulatedLedger(MidnightCommitments);
const leaves = new Map<string, Hex>();
const sent: { circuit: string; signer: string }[] = [];

const waiters = new Set<() => void>();
const stir = () => {
  for (const w of [...waiters]) w();
};
/** The circuit of the call this file's chain took that closed each proposal, by its identity on chain. */
const closedWith = new Map<string, string>();
/** What the door does with a call it was handed; `land` carries it out on the chain. */
let door: (
  circuit: string,
  land: () => Promise<{ ref: string; at: string }>
) => Promise<{ ref: string; at: string }> = (_c, land) => land();
/* Each seat's approval this file's chain holds, as `proposal signer`: its raise of the proposal or its approval of it. */
const approvedOnChain = new Set<string>();
/* Each seat's raise this file's chain holds, as `proposal signer`: the seat whose withdraw key the proposal's hold carries. */
const raisedOnChain = new Set<string>();
Object.assign(ledger, {
  submitProvenCall: async (accountId: string, bytes: Uint8Array, circuit: string) => {
    const built: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
    const signer = bodyString(built, 'signer');
    sent.push({ circuit, signer });
    stir();
    const by = { signerId: signer, leaf: leaves.get(`${accountId} ${signer}`)! };
    const land = async () => {
      const o = bodyField(built, 'order');
      const handed = bodyField(o, 'circuit');
      if (handed === 'approve') {
        const done = await ledger.approve(accountId, bodyString(o, 'proposal'), by);
        approvedOnChain.add(`${bodyString(o, 'proposal').toLowerCase()} ${signer}`);
        return done;
      }
      if (handed === 'cancel') {
        const done = await ledger.cancel(accountId, bodyString(o, 'proposal'), by);
        closedWith.set(bodyString(o, 'proposal').toLowerCase(), 'cancel');
        return done;
      }
      const run = bodyField(o, 'run');
      const half = bodyField(o, 'half');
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
          asset: TEST_TOKEN,
          amount: BigInt(bodyString(half, 'changeAmount')),
          batchDigest: bodyString(half, 'changeBatchDigest'),
          salt: bodyString(half, 'proposalSalt')
        },
        by
      );
      approvedOnChain.add(`${String(r.proposalId).toLowerCase()} ${signer}`);
      raisedOnChain.add(`${String(r.proposalId).toLowerCase()} ${signer}`);
      return { ref: `tx_${r.proposalId.slice(0, 8)}`, at: r.at };
    };
    return door(circuit, land);
  }
});

/* ── the companies, written before the server starts ────────────────────── */

/** Each company's seats as the chain holds them: Ada's, Blake's and Cleo's, whose wallets signed their directory entries. */
const seats = directorySeats();

const { store } = database;
const seeded = await (async () => {
  for (const who of ['ada', 'blake', 'cy', 'cleo'] as const) {
    await store.makePerson({
      id: USERS[who],
      email: `${who}@northwind.example`,
      name: who,
      keyBundle: null,
      keyBundleVersion: 0,
      walletKey: walletKeyOf(addressOfSlot(SLOTS[who], NETWORK)),
      createdAt: '2026-09-17T00:00:00.000Z'
    });
  }
  const registry = registryWithTestPrivateForms();
  const accounts = new AccountService(store, ledger, MidnightCommitments);
  const aCompany = async (name: string, threshold: number, onChain: boolean) => {
    const created = await accounts.create(
      name,
      [
        { name: 'Ada', role: 'admin', userId: USERS.ada },
        { name: 'Blake', role: 'approver', userId: USERS.blake },
        { name: 'Cleo', role: 'approver', userId: USERS.cleo }
      ],
      threshold,
      undefined,
      drawCompanyLabel()
    );
    const viewingKey = created.viewingKey;
    const account = created.account.id;
    const company = store.at(created.scope);
    const rec = (await company.read((reads) => reads.getAccount()))!;
    const opened = openAccount(rec, viewingKey, await company.read((reads) => reads.newestRoster()));
    for (const s of opened.signers) {
      if (typeof s.leafCommitment !== 'string') throw new Error(`the seat ${s.id} has no leaf`);
      leaves.set(`${account} ${s.id}`, s.leafCommitment);
    }
    /* Ada's, Blake's and Cleo's wallets sign their entries in the company's directory, under the keys their devices file with. */
    await seats.claimOn(company, account, USERS.ada, created.secrets[0]!.signingSecret, 0x51);
    await seats.claimOn(company, account, USERS.blake, created.secrets[1]!.signingSecret, 0x52);
    await seats.claimOn(company, account, USERS.cleo, created.secrets[2]!.signingSecret, 0x53);
    const sealedState = (await ledger.fetch(account, 0))!.sealedState;
    const here = {
      accountId: account,
      viewingKey: viewingKey as Hex,
      label: rec.companyLabel!,
      registry,
      ...payingStateOf(sealedState, viewingKey as Hex)
    };
    /* Admitted on a signer's device: paid privately at their own address, their slips sealed to their own key. */
    const people = [0, 1, 2].map((i) =>
      payeeHere(here, {
        name: `${name} payee ${i}`,
        email: `p${i}@${name.toLowerCase()}.example`,
        asset: TEST_TOKEN,
        baseAmount: 100_00n,
        address: payeeFor((i + 1).toString(16).padStart(2, '0').repeat(32), NETWORK),
        payslipKey: newWrappingKeypair().publicKey,
        keyFrom: null
      })
    );
    const runId = await aRunDrawnHere(company, here, '2026-08', people, rec.contractAddress ?? null);
    const now = Math.floor(Date.now() / 1000);
    /* The company's records a device reads the run from: first state, a directory believing that seat, the people, runs and proposals. */
    const founder = newSigningKeypair();
    /* Ada's device raises the leg and writes it down, its proposal filed by the founding seat's key: who every device believes raised it. */
    const { proposalId } = await aLegWrittenDownHere(company, here, runId, people, {
      opensAt: BigInt(now - 60),
      closesAt: BigInt(now + 3_600),
      vault: VAULT,
      account: rec.contractAddress ?? null,
      seat: created.secrets[0]!.signerId,
      signingSecret: founder.secret
    });
    const state = signedFoundingState(
      account,
      { keyEpoch: 0, sealed: (await ledger.fetch(account, 0))!.sealedState },
      founder.secret
    );
    const committee = { tag: 'schnorr', value: '7a'.repeat(32) };
    /* The one seat holds the account; nothing else of who holds it is read here. */
    const holders: AccountHoldersRead = {
      committee: [committee],
      threshold: 1,
      seats: ['4e'.repeat(32)],
      approvals: 1,
      vaultThresholds: [],
      policyBar: null,
      seatBar: 1,
      adoptedVaults: [],
      founding: '',
      foundingCommittee: [],
      account: accountAddressFrom('ac'.repeat(32))
    };
    const records: CompanyRecordsHere = everyRunAndProposalEntered(
      {
        oneOffs: noOneOffsHere(),
        directory: async () => ({
          dir: {
            company: account,
            version: 1,
            seats: [
              {
                seat: '4e'.repeat(32),
                person: USERS.ada,
                signingKey: founder.publicKey,
                wrappingKey: 'ab'.repeat(32),
                committeeKey: committee,
                role: 'admin',
                retired: null
              }
            ]
          },
          holders,
          another: new Set(),
          at: () => null,
          leafOf: () => null,
          retiredOnChain: () => null,
          records: await heldEntering(account)
        }),
        people: async () => ({
          people: people.map((person) => ({ person, version: 1, handedOver: true })),
          notBelieved: [],
          notPayable: []
        }),
        state: async (id) => (id === '0' ? state : null),
        runs: async () => runsFiledBy(await company.read((reads) => reads.listRuns()), account, founder.secret),
        proposals: () => company.read((reads) => reads.listProposals()),
        /* Where each proposal stands, as the person's own wallet reads this file's chain. */
        roundsOnChain: roundsOnATestChain(
          async () => (await ledger.status(account))?.openProposals ?? [],
          /* One the ledger no longer holds was closed by the call this file's chain took for it - never by the service's record. */
          (chainId) => {
            const c = closedWith.get(chainId);
            return c === undefined ? [] : [c];
          }
        ),
        registry,
        roundIdentity: pureCircuits,
        /* The person's own wallet over this file's chain: the pay-record key the service holds, nobody paid, the rounds it holds open. */
        payments: {
          payKeyCircuits: pureCircuits,
          paidOnceOf: pureCircuits.paidOnceOf,
          paidMovementOf: pureCircuits.paidMovementOf,
          read: async () => ({
            payKeyCommitments: [toHex(pureCircuits.payKeyCommitmentOf(fromHex(here.payKey)))],
            payKeyLinks: ['00'.repeat(32)],
            payKeyWraps: [],
            held: [],
            heldBefore: [],
            openRounds: ((await ledger.status(account))?.openProposals ?? []).map((p) => p.id.toLowerCase()).sort(),
            entries: 0
          })
        },
        policy: async () => opened.policy,
        /* Stand-in: the wallet's read of the account's map of roles holds nothing, so no policy marker; this file's chain keeps no such map. */
        spendingPolicies: {
          versions: async () => [],
          file: async () => {
            throw new Error('no spending policy is set in this file');
          },
          me: { signerId: '4e'.repeat(32), wrappingSecret: '00'.repeat(32) },
          keys: async (input) => spendingPolicyKeysOf({ accountPure: pureCircuits }, input),
          grantReaders: async () => [],
          onChain: chainReadThroughTheWallet(async (asked) => ({ roles: asked.map((key) => ({ key, value: null })) }))
        }
        /* Founded on the chain by that seat, its first anchor holding the first state. */
      },
      account,
      [founder.secret],
      { seat: '4e'.repeat(32), signingSecret: founder.secret, records: [state], committee: [committee] }
    );
    return {
      account,
      scope: created.scope,
      viewingKey,
      runId,
      proposalId,
      onChain,
      ada: created.secrets[0]!,
      blake: created.secrets[1]!,
      cleo: created.secrets[2]!,
      records
    };
  };
  const result = {
    raisedTwice: await aCompany('Raisedtwice', 2, false),
    twoSigners: await aCompany('Twosigners', 3, true),
    twoTabs: await aCompany('Twotabs', 3, true),
    withdrawn: await aCompany('Withdrawn', 3, true)
  };
  return result;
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
const tokens: Record<keyof typeof USERS, string> = { ada: '', blake: '', cy: '', cleo: '' };

type Res = { status: number; body: unknown };
const call = async (method: string, path: string, opts: { token?: string; body?: unknown } = {}): Promise<Res> => {
  const r = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {})
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

beforeAll(async () => {
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const a = server.address();
  if (!a || typeof a === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${a.port}`;
  for (const who of ['ada', 'blake', 'cy', 'cleo'] as const) {
    const signedIn = await signInWithAWallet(call, { slot: SLOTS[who], origin: ORIGIN, network: NETWORK });
    expect(signedIn.userId).toBe(USERS[who]);
    tokens[who] = signedIn.token;
  }
  /* Ada's device sends each leg the chain is to hold, as written down: the raise its signers then approve or withdraw. */
  for (const c of Object.values(seeded).filter((x) => x.onChain)) {
    const order = await raiseOrderHere(c.records, c.account, c.runId, c.viewingKey as Hex);
    const tx = Buffer.from(JSON.stringify({ signer: c.ada.signerId, order: order.order })).toString('base64');
    const r = await call('POST', `/api/accounts/${c.account}/proposals/${c.proposalId}/send`, {
      token: tokens.ada,
      body: { tx, version: DEVICE_RAISE_VERSION, filer: signingPublicKeyOf(c.ada.signingSecret as Hex) }
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  sent.length = 0;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

/* ── the page's side, as one device of one signed-in person ─────────────── */

/** The page's own request function, over this person's sign-in: a refusal is thrown with the service's sentence. */
const apiAs = (who: keyof typeof USERS) => async (path: string, init?: RequestInit) => {
  const r = await fetch(base + path, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[who]}` }
  });
  const body: unknown = await r.json().catch(() => ({}));
  if (!r.ok) {
    const said = bodyField(body, 'error');
    /* As the page's transport does: the service's own mark that nothing was sent is kept, never read from words. */
    throw Object.assign(
      new Error(typeof said === 'string' ? said : `request failed: ${r.status}`),
      bodyField(body, 'nothingWasSent') === true ? { nothingWasSent: true } : {}
    );
  }
  return body;
};

/** A signer's device: `signingSecret` is its seat's filing secret, whose public key it sends with every relay. */
const aDevice = (
  who: keyof typeof USERS,
  company: { account: string; records: CompanyRecordsHere },
  signer: string,
  signingSecret: string
) => {
  const stages: string[] = [];
  const doors: RaiseDoors = {
    service: {
      ...governedCallServiceThrough(viewOver(apiAs(who), company.account)),
      callState: async () => ({ account: 'ac'.repeat(32), blockHash: 'b', accountState: 'AS', parameters: 'PP' })
    },
    builder: {
      governedCall: async ({ order, opened }) => {
        /* The worker's own check, with the contract's own pure circuits: every value is the one the device opened. */
        const { refuseWhatThisDeviceDidNotOpen } = await import('vaults-web-shared/governed-call-builder.js');
        refuseWhatThisDeviceDidNotOpen({ accountPure: pureCircuits }, order, opened);
        return {
          tx: Buffer.from(JSON.stringify({ signer, order })).toString('base64')
        };
      }
    },
    material: { signingSecret, blinding: '22'.repeat(32), scope: '33'.repeat(32) },
    /* The device's read of the vault is a stand-in too: every send asks it first, and here it can pay. */
    holdings: aVaultHolding(),
    assets: registryWithTestPrivateForms(),
    accountId: company.account,
    /* This seat's wallet also reads its own approval markers on this chain, and, while it holds a proposal, whether this seat raised it. */
    records: {
      ...company.records,
      roundsOnChain: async (ids: readonly string[]) =>
        Object.fromEntries(
          Object.entries(await company.records.roundsOnChain!(ids)).map(([id, r]) => [
            id,
            {
              ...r,
              approvedHere: approvedOnChain.has(`${id.toLowerCase()} ${signer}`),
              ...(r.held === 'open' ? { raisedHere: raisedOnChain.has(`${id.toLowerCase()} ${signer}`) } : {})
            }
          ])
        )
    },
    progress: (s) => stages.push(s),
    sleep: async () => undefined,
    waitMs: 40,
    everyMs: 1
  };
  return { doors, stages };
};

/** Where a proposal stands, as the page's own service reads it over this person's sign-in. */
const standing = async (who: keyof typeof USERS, c: { account: string; proposalId: string }): Promise<RoundOnThePage> =>
  governedCallServiceThrough(viewOver(apiAs(who), c.account)).standing(c.proposalId);

const until = async (what: string, test: () => boolean) => {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const never = new Promise<never>((_, reject) => {
    deadline = setTimeout(() => reject(new Error(`${what} never happened`)), 20_000);
  });
  try {
    while (!test()) {
      await Promise.race([
        new Promise<void>((resolve) => {
          waiters.add(function w() {
            waiters.delete(w);
            resolve();
          });
        }),
        never
      ]);
    }
  } finally {
    clearTimeout(deadline);
  }
};
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const settle = <T>(p: Promise<T>) => {
  const s: { done: boolean; value?: T; error?: unknown } = { done: false };
  p.then(
    (v) => {
      s.done = true;
      s.value = v;
      stir();
    },
    (e) => {
      s.done = true;
      s.error = e;
      stir();
    }
  );
  return s;
};

describe('TWO DEVICES, ONE PROPOSAL, THE SERVED ROUTES', () => {
  /* Each case starts from an empty record of sends and a door that lands at once, whatever the last case left. */
  beforeEach(() => {
    sent.length = 0;
    door = (_c, land) => land();
  });

  it('ONE PROPOSAL SENT FROM TWO TABS AT ONCE IS HANDED OVER ONCE, AND THE OTHER TAB IS TOLD NOTHING WAS SENT', async () => {
    const c = seeded.raisedTwice;
    const gate = aGate();
    door = async (_c, land) => {
      await gate.shut;
      return land();
    };
    const one = aDevice('ada', c, c.ada.signerId, c.ada.signingSecret);
    const two = aDevice('ada', c, c.ada.signerId, c.ada.signingSecret);
    const first = settle(
      device.sendRaiseFromDevice(one.doors, { runId: c.runId, viewingKey: c.viewingKey, asset: TEST_TOKEN })
    );
    const second = settle(
      device.sendRaiseFromDevice(two.doors, { runId: c.runId, viewingKey: c.viewingKey, asset: TEST_TOKEN })
    );
    await until(
      'the second request being answered while the first holds the lock',
      () => sent.length >= 2 || (sent.length === 1 && (first.done || second.done))
    );
    gate.open();
    await until('both requests being answered', () => first.done && second.done);
    const [won, lost] = first.error === undefined ? [first, second] : [second, first];
    /* RED WHEN: both tabs pass the service's check before either is written - both are handed to the chain. */
    expect(sent.filter((s) => s.circuit === 'propose')).toHaveLength(1);
    expect(won.error).toBeUndefined();
    expect(won.value!.raisedAt).toBeDefined();
    /* RED WHEN: the refusal loses the sentence the page reads to say nothing was sent. */
    expect(messageOf(lost.error)).toMatch(/is being sent from another request right now/u);
    expect(device.nothingWasSentBy(lost.error)).toBe(true);
    expect((await standing('ada', c)).raisedAt).toBeDefined();
  });

  it("TWO SIGNERS APPROVING FROM THEIR OWN DEVICES AT ONCE: BOTH ARE COUNTED, AND THE COUNT IS THE CHAIN'S", async () => {
    const c = seeded.twoSigners;
    const round = await standing('ada', c);
    const gate = aGate();
    door = async (_c, land) => {
      const r = await land();
      await gate.shut;
      return r;
    };
    const blake = aDevice('blake', c, c.blake.signerId, c.blake.signingSecret);
    const cleo = aDevice('cleo', c, c.cleo.signerId, c.cleo.signingSecret);
    const both = Promise.all([
      device.approveOnDevice(blake.doors, { round, viewingKey: c.viewingKey }),
      device.approveOnDevice(cleo.doors, { round, viewingKey: c.viewingKey })
    ]);
    await until('both approvals reaching the chain', () => sent.length === 2);
    gate.open();
    const [a, b] = await both;
    /* RED WHEN: an approval relay writes back the count it read before its send, or a lower count after a higher one - one approval is dropped. */
    const after = await standing('blake', c);
    expect(after.approvalCount).toBe(3);
    expect(Math.max(a.approvalCount ?? 0, b.approvalCount ?? 0)).toBe(3);
    /* RED WHEN: the service writes "approved" itself: whether a proposal is approved is judged on a device, where the vault is opened. */
    expect(after.status).toBe('open');
  });

  it('ONE PERSON APPROVING FROM TWO TABS AT ONCE: ONE TRANSACTION, AND THE OTHER TAB IS TOLD NOTHING WAS SENT', async () => {
    const c = seeded.twoTabs;
    const round = await standing('ada', c);
    const gate = aGate();
    door = async (_c, land) => {
      await gate.shut;
      return land();
    };
    const first = settle(
      device.approveOnDevice(aDevice('blake', c, c.blake.signerId, c.blake.signingSecret).doors, {
        round,
        viewingKey: c.viewingKey
      })
    );
    const second = settle(
      device.approveOnDevice(aDevice('blake', c, c.blake.signerId, c.blake.signingSecret).doors, {
        round,
        viewingKey: c.viewingKey
      })
    );
    await until(
      'the second request being answered while the first holds the lock',
      () => sent.length >= 2 || (sent.length === 1 && (first.done || second.done))
    );
    gate.open();
    await until('both requests being answered', () => first.done && second.done);
    const [won, lost] = first.error === undefined ? [first, second] : [second, first];
    /* RED WHEN: both tabs' approvals pass the check before either is sent, and both are handed to the chain. */
    expect(sent.filter((s) => s.circuit === 'approve')).toHaveLength(1);
    expect(won.error).toBeUndefined();
    expect(messageOf(lost.error)).toMatch(/is being sent from another request right now/u);
    expect(device.nothingWasSentBy(lost.error)).toBe(true);
    expect((await standing('ada', c)).approvalCount).toBe(2);
  });

  it('A WITHDRAWAL FROM ANOTHER DEVICE WHILE AN APPROVAL IS BEING SENT STAYS A WITHDRAWAL, AND THE APPROVING DEVICE IS NOT TOLD NOTHING WAS SENT', async () => {
    const c = seeded.withdrawn;
    const round = await standing('ada', c);
    const gate = aGate();
    door = async (circuit, land) => {
      const r = await land();
      if (circuit === 'approve') await gate.shut;
      return r;
    };
    const approving = settle(
      device.approveOnDevice(aDevice('blake', c, c.blake.signerId, c.blake.signingSecret).doors, {
        round,
        viewingKey: c.viewingKey
      })
    );
    await until('the approval reaching the chain', () => sent.length === 1);
    /* Ada raised it; the chain lets the signer who raised a proposal withdraw it, from any device of theirs. */
    const withdrawn = await device.withdrawOnDevice(aDevice('ada', c, c.ada.signerId, c.ada.signingSecret).doors, {
      round,
      viewingKey: c.viewingKey
    });
    expect(withdrawn.status).toBe('cancelled');
    /* RED WHEN: a device reads where a proposal stands from the service's record, or this file's chain names a close the chain did not take. */
    const kept = (await store.at(c.scope).read((reads) => reads.listProposals())).find((p) => p.id === round.id)!;
    const executed = await store
      .at(c.scope)
      .write((ops) => ops.putProposal({ ...kept, status: 'executed' }, versionOf(kept)));
    expect(
      (
        await standingOnChainHere(c.records, await c.records.proposals!()).then((all) =>
          all.filter((p) => p.id === round.id)
        )
      )[0]!.status
    ).toBe('cancelled');
    await store.at(c.scope).write((ops) => ops.putProposal(kept, executed));
    gate.open();
    await until('the approval being answered', () => approving.done);
    /* RED WHEN: the approval relay's write puts back the open record it read before the withdrawal. */
    const after = await standing('ada', c);
    expect(after.status).toBe('cancelled');
    /* RED WHEN: a send that reached the chain is reported to the page as nothing sent, or as sent and not yet seen. */
    expect(approving.error).toHaveProperty('name', 'WithdrawnWhileSent');
    expect(messageOf(approving.error)).toMatch(/withdrawn while this approval was being sent/u);
    expect(device.nothingWasSentBy(approving.error)).toBe(false);
    expect(sent.map((x) => x.circuit)).toEqual(['approve', 'cancel']);
  });

  it('AN APPROVAL CARRYING A SIGNING SECRET IS REFUSED BY NAME ON THE SERVED ROUTE, AND NOTHING IS SENT', async () => {
    const c = seeded.twoSigners;
    const r = await call('POST', `/api/accounts/${c.account}/proposals/${c.proposalId}/approve`, {
      token: tokens.ada,
      body: { tx: Buffer.from('{}').toString('base64'), signingSecret: c.ada.signingSecret }
    });
    /* RED WHEN: the served approval route stops refusing a signing secret by name - a key sent by an old page is then dropped silently, and nobody is told to replace it. */
    expect(r.status).toBe(400);
    expect(bodyField(r.body, 'code')).toBe('signing-secret-refused');
    expect(bodyField(r.body, 'error')).toMatch(/does not accept a signing secret.*replace it\./su);
    expect(sent).toEqual([]);
  });

  it('EVERY RELAY OF A PROPOSAL, AND THE RUN ROUTES THAT RAISE ONE, ANSWER ONLY A MEMBER OF ITS COMPANY: ANYONE ELSE IS TOLD IT IS NOT FOUND', async () => {
    const c = seeded.raisedTwice;
    /* A body no route takes: a member gets past the gate and is refused for the body; nothing is written or sent. */
    const body = { nothing: 'this route takes' };
    const before = await standing('ada', c);
    const routes = [
      ...['approve', 'standing', 'cancel', 'send', 'carry'].map(
        (r) => `/api/accounts/${c.account}/proposals/${c.proposalId}/${r}`
      ),
      `/api/accounts/${c.account}/proposals`
    ];
    for (const path of routes) {
      const stranger = await call('POST', path, { token: tokens.cy, body });
      /* RED WHEN: the route's gate (the company check, or the proposal's or run's own) is taken off, or stops asking whose company it is. */
      expect(stranger.status, `${path} ${JSON.stringify(stranger.body)}`).toBe(404);
      const member = await call('POST', path, { token: tokens.ada, body });
      /* RED WHEN: the gate refuses a member of the company too. */
      expect(member.status, `${path} ${JSON.stringify(member.body)}`).toBe(400);
    }
    expect(sent).toEqual([]);
    expect(await standing('ada', c)).toEqual(before);
  });
});
