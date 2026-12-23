/**
 * A company's account, created from its founding signer's browser, as this service reads, records, sends and finishes it:
 * device-built and wallet-signed transactions, applied to an empty in-memory ledger with every signature checked.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import express from 'express';
import { identityFromWords } from 'midnight-identity';
import { committeeKeyFor, committeeSigningKeyFor } from 'midnight-identity/profile/committee-key';
import { buildCreationInsert, operationVersionOfKeyFile } from 'midnight-identity/profile/contract-keys';
import * as accountModule from 'vaults-contracts/account';
import { accountBuilderDeps, anAccountBornHeld } from 'vaults-contracts/test/an-account-born-held';
import { provingKeysHere } from 'vaults-contracts/test/keys-on-disk';
import { FIRST_PAY_KEY_COMMITMENT, PAY_RECORD_KEY } from 'vaults-contracts/test/simulator';
import * as vaultModule from 'vaults-contracts/vault';
import { ANOTHER_REQUEST_HOLDS_IT } from 'vaults-core/core/another-request-holds-it.js';
import { toHex } from 'vaults-core/core/crypto.js';
import { NothingWasSent } from 'vaults-core/core/jobs.js';
import { storedSignerLeaf } from 'vaults-core/core/signer-leaf.js';
import { accountDeployDigest } from 'vaults-core/core/stored-keys.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { readAccountDeploy } from 'vaults-core/midnight/account-deploy.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { CREATION_STEPS, DEPLOYED_CIRCUITS, FIRST_STEP_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { NO_KEY_FILES } from 'vaults-core/midnight/no-key-files.test-support.js';
import { sealingKeyPairOf, sealPayKeyTo } from 'vaults-core/midnight/on-chain-seal.js';
import { FeeNotPaid } from 'vaults-core/midnight/sponsor.js';
import { circuitsRefusal } from 'vaults-core/midnight/vault-circuits.js';
import { callsIn, type Unproven } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { readProvenTransaction } from 'vaults-core/wiring/proven-submission.js';
import { buildSealToSeatCall } from 'vaults-web-shared/governed-call-builder.js';
import { buildAccountDeploy, finishedCreation } from 'vaults-web-shared/vault-builder.js';
import { creationCarriedAgain } from 'vaults-web-shared/vault-builder.js';
import type { WorkerDeps } from 'vaults-web-shared/vault-worker-entry.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompanyWritesAt } from '../db/company-at.js';
import { PostgresStore, versionOf } from '../db/postgres-store.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { keptNowIn } from '../testing/kept-now.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { accountCreationRoutes } from './account-creation.js';
import { serverCreationRefusal } from './company-made-on-the-device.js';
import { companyCheck } from './readers-route.js';
import { accountCreationExpectationsIn } from './vault-chain.js';

const ROOT = join(import.meta.dirname, '..', '..');
const KEYS = join(ROOT, 'contracts', 'managed', 'keys');
const ON_DISK = provingKeysHere();
/* The proving worker below reads the vault's keys too. */
const BOTH_ON_DISK = provingKeysHere();
const NET = 'undeployed';
const LABEL = companyLabelFrom(`co_${'3d'.repeat(32)}`);
/** The proving worker as a device runs it, with every proof mocked: the chain here does not check contract proofs. */
const workerDeps = async (): Promise<WorkerDeps> => ({
  ...accountBuilderDeps(NET),
  accountZkConfig: new NodeZkConfigProvider(join(ROOT, 'contracts', 'managed')),
  /* A creation builds no vault: its contract is not compiled here, and its keys are read only when asked for. */
  compiled: undefined,
  zkConfig: NO_KEY_FILES,
  vault: vaultModule,
  vaultKeys: new NodeZkConfigProvider(join(ROOT, 'contracts', 'managed-vault')),
  provingWarmed: async () => undefined,
  accountPure: accountModule.pureCircuits,
  accountLedger: (data: unknown) => {
    if (!(data instanceof runtime.StateValue) && !(data instanceof runtime.ChargedState)) {
      throw new Error("not an account contract's state");
    }
    return accountModule.ledger(data);
  },
  prove: async (unproven) => unproven
});

/* The founding signer's seat, from key material held for the test as a device holds it. */
const MATERIAL = {
  signingSecret: '1c'.repeat(32),
  blinding: '2d'.repeat(32),
  scope: MidnightCommitments.allVaults().toLowerCase()
};
const LEAF = storedSignerLeaf(MATERIAL, MidnightCommitments).toLowerCase();
const founder = identityFromWords(TEST_MNEMONIC);
const foundingKey = committeeKeyFor(founder, LABEL);
const START = { payKeyCommitment: toHex(FIRST_PAY_KEY_COMMITMENT) };
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const keyFile = (c: string) => new Uint8Array(readFileSync(join(KEYS, `${c}.verifier`)));
/** The operation version a circuit's key file names in its own header, as the product inserts it. */
const versionOfKey = (c: string): 'v3' | 'v4' => {
  const version = operationVersionOfKeyFile(keyFile(c));
  if (version === null) throw new Error(`${c}.verifier carries no verifier-key header the runtime knows`);
  return version;
};

/** What the founding signer's device and wallet produce together: the deploy and the signed later steps (`insert` the first). */
const createdOnTheDevice = async (
  over: { leaf?: string; key?: { tag: string; value: string }; signWith?: 'founder' | 'stranger' } = {}
) => {
  if (over.signWith !== 'stranger' && over.key === undefined) {
    const made = await anAccountBornHeld({ network: NET, founder, label: LABEL, foundingLeaf: over.leaf ?? LEAF });
    const inserts = made.inserts.map((i) => b64(i.proven));
    return { address: made.deploy.address, deploy: b64(made.deploy.proven), insert: inserts[0]!, inserts };
  }
  /* A deploy held by another key, or later steps signed by one: the device's builder, with a stranger's signature. */
  const deploy = await buildAccountDeploy(accountBuilderDeps(NET), {
    foundingLeaf: over.leaf ?? LEAF,
    label: LABEL,
    ...START,
    foundingKey: over.key ?? foundingKey
  });
  const signature = L.signData(L.sampleSigningKey(), new Uint8Array([1]));
  const inserts: string[] = [];
  for (let step = 1; step < CREATION_STEPS.length; step++) {
    const keys = new Map(CREATION_STEPS[step]!.map((c) => [c, keyFile(c)] as [string, Uint8Array]));
    const built = await finishedCreation(accountBuilderDeps(NET), { account: deploy.address, step, keys, signature });
    inserts.push(b64(built.proven));
  }
  return { address: deploy.address, deploy: b64(deploy.proven), insert: inserts[0]!, inserts };
};

/** The chain: an empty ledger in memory, every transaction applied with its signatures checked. */
/** A transaction as this test's chain reads it: deploys and second steps proven; circuit calls left unproven, as this chain checks no proofs. */
const deviceCallOrProven = (bytes: Uint8Array) => {
  try {
    return L.Transaction.deserialize<L.SignatureEnabled, L.Proof, L.PreBinding>(
      'signature',
      'proof',
      'pre-binding',
      bytes
    );
  } catch {
    return L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
      'signature',
      'pre-proof',
      'pre-binding',
      bytes
    );
  }
};

/** The time the chain and this service go by. A test moves it to watch a transaction run out. */
let clock = (): Date => new Date();

class Chain {
  state: L.LedgerState = L.LedgerState.blank(NET);
  apply(bytes: Uint8Array): void {
    const now = clock();
    const t = BigInt(Math.floor(now.getTime() / 1000));
    const s = new L.WellFormedStrictness();
    s.enforceBalancing = false;
    s.verifyNativeProofs = false;
    s.verifyContractProofs = false;
    s.enforceLimits = true;
    s.verifySignatures = true;
    const tx = deviceCallOrProven(bytes).bind();
    const [next, r] = this.state.apply(
      tx.wellFormed(this.state, s, now),
      new L.TransactionContext(this.state, {
        secondsSinceEpoch: t,
        secondsSinceEpochErr: 30,
        parentBlockHash: '00'.repeat(32),
        lastBlockTime: t - 6n
      })
    );
    if (r.type !== 'success') throw new Error(`the chain refused it: ${String(r.error ?? r.type)}`);
    this.state = next;
  }
  contract(address: string): L.ContractState | null {
    try {
      return this.state.index(address) ?? null;
    } catch {
      return null;
    }
  }
  /** The contract at `address` as the chain serializes it. */
  contractBytes(address: string): Uint8Array {
    const held = this.contract(address);
    if (held === null) throw new Error(`the chain holds no contract at ${address}`);
    return held.serialize();
  }
  /** The company's account contract's ledger as the chain holds it now. */
  accountLedger(address: string): ReturnType<typeof accountModule.ledger> {
    return accountModule.ledger(runtime.ContractState.deserialize(this.contractBytes(address)).data);
  }
}

let store: PostgresStore;
/** A company as the service keeps one before its account is created on the chain. */
const anAccount = (id: string, over: Partial<SealedAccount> = {}): SealedAccount => ({
  id,
  createdAt: '2026-11-01T00:00:00.000Z',
  keyEpoch: 0,
  signerCount: 1,
  memberUserIds: ['ada'],
  pendingSigners: [],
  wrappedKeys: [],
  inboxPublicKey: 'aa',
  sealedPolicy: { iv: '00', tag: '11', body: '22' },
  companyLabel: LABEL,
  contractAddress: null,
  addressSource: null,
  ...over
});
/** Each company made here, read and written in the scope its making handed back, as `company(id)`. */
const keptNow = keptNowIn(() => store);
const company = keptNow.at;
/** What the company `id` keeps of its deploy, its proposals and its account. */
const deployOf = (id: string) => company(id).read((reads) => reads.getAccountDeploy());
const proposalsOf = (id: string) => company(id).read((reads) => reads.listProposals());
const accountOf = (id: string) => company(id).read((reads) => reads.getAccount());
/** A company its founding signer's browser opened: its account, and what the account is read against. */
const openedHere = async (id: string, over: Partial<SealedAccount> = {}): Promise<void> => {
  await keptNow.account(anAccount(id, over));
  await keptNow
    .at(id)
    .write((ops) =>
      ops.recordAccountOpening({ accountId: id, foundingKey, foundingLeaf: LEAF, companyLabel: LABEL, ...START })
    );
};
let chain: Chain;
let sent: string[];
let registered: [string, string][];
let landing: boolean;
/** While set, a send that has passed its reading waits on it: a send held in flight. */
let holding: Promise<void> | null;
/** A state the chain is read as holding for an account in place of its own, for a test of what is read from it. */
let readAs: unknown | undefined;
/** While set, the fee payer's lane throws this instead of sending. */
let refuseWith: Error | null;
let server: ReturnType<express.Express['listen']>;
let base: string;
/** The company's proposals this service held at each send, in the order sent. */
let heldAtSend: string[][];

beforeEach(async () => {
  const { sql } = await freshDatabase();
  store = await PostgresStore.open(sql);
  await openedHere('acc_1');
  chain = new Chain();
  sent = [];
  registered = [];
  landing = true;
  holding = null;
  clock = () => new Date();
  readAs = undefined;
  refuseWith = null;
  heldAtSend = [];
  const app = express();
  app.use(
    accountCreationRoutes({
      signedIn: signedInByTheTestHeader(() => sql),
      member: companyCheck,
      store,
      ledger: {
        wiring: 'simulated',
        sendVault: async (_a, what, _arrival, bytes, check, read, sending) => {
          /* As the fee lane does: the write is told it starts before its bytes are read. */
          await sending?.started?.();
          const refused = await check(await read(bytes));
          if (refused !== null) throw new NothingWasSent(String(refused));
          if (refuseWith !== null) throw refuseWith;
          if (holding !== null) await holding;
          sent.push(what);
          heldAtSend.push((await proposalsOf('acc_1')).map((p) => p.id));
          if (landing) chain.apply(bytes);
          return { ref: 'r', at: 'now', transactionHash: 'h' };
        }
      },
      contractState: async (a) => (readAs !== undefined ? readAs : chain.contract(a)),
      register: async (id, a) => {
        registered.push([id, a]);
      },
      readers: {
        proven: async (bytes: Uint8Array) => {
          try {
            return await readProvenTransaction(bytes);
          } catch {
            return deviceCallOrProven(bytes);
          }
        }
      },
      expected: accountCreationExpectationsIn(ROOT),
      now: () => clock()
    })
  );
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const at = server.address();
  if (at === null || typeof at === 'string') throw new Error('the test server is not listening on a port');
  base = `http://127.0.0.1:${at.port}`;
});
afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

const call = async (path: string, method = 'GET', body?: unknown) => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-test-person': 'ada' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return { status: r.status, retryAfter: r.headers.get('retry-after'), body: await r.json().catch(() => ({})) };
};
const create = (b: { deploy: string; inserts: readonly string[] }) =>
  call('/api/accounts/acc_1/creation', 'POST', { deploy: b.deploy, inserts: b.inserts });

describe("THE SERVICE CREATES NO COMPANY'S ACCOUNT ON A CHAIN", () => {
  it("REFUSES BY NAME A CREATION THAT DOES NOT NAME THE FOUNDING SIGNER'S KEY, AND LEAVES THE SIMULATED LEDGER ITS OWN", () => {
    /* RED WHEN the old creation, which deployed under a key this service held, still runs on a chain. */
    expect(serverCreationRefusal('midnight', undefined)).toMatchObject({
      code: 'created-from-the-founding-signers-browser'
    });
    expect(serverCreationRefusal('midnight', { tag: 'schnorr', value: 'ab'.repeat(32) })).toBeNull();
    expect(serverCreationRefusal('simulated', undefined)).toBeNull();
  });
});

describe("A COMPANY'S CREATION, ONE SEND AT A TIME", () => {
  it('A STEP ANOTHER REQUEST HAS CLAIMED, ON ANY INSTANCE OF THE SERVICE, IS NOT SENT, AND IS SENT ONCE THAT CLAIM IS RELEASED', async () => {
    const held = await company('acc_1').write((ops) => ops.takeClaim('creation', 3_600_000));
    // RED WHEN the claim is held in this process only, so a request on another instance sends the same step again.
    expect(await create({ deploy: 'AA==', inserts: ['AA==', 'AA=='] })).toMatchObject({
      status: 409,
      body: { nothingWasSent: true, state: 'not-created' }
    });
    /* RED WHEN: the held creation is not the one busy answer, with its code and when to ask again. */
    expect(await create({ deploy: 'AA==', inserts: ['AA==', 'AA=='] })).toMatchObject({
      retryAfter: String(ANOTHER_REQUEST_HOLDS_IT.retryAfterSeconds),
      body: ANOTHER_REQUEST_HOLDS_IT
    });
    await company('acc_1').releaseClaim('creation', held ?? 0);
    expect((await create({ deploy: 'AA==', inserts: ['AA==', 'AA=='] })).body.error).not.toMatch(
      /another request is sending/
    );
    expect(sent).toEqual([]);
  });

  it('A REFUSED STEP RELEASES ITS CLAIM BEFORE IT IS ANSWERED, SO A REQUEST RIGHT AFTER IT IS NOT TOLD ANOTHER HOLDS IT', async () => {
    const release = CompanyWritesAt.prototype.releaseClaim;
    /* A release slower than an answer: one written before its claim is released reaches the caller while it is held. */
    const slow = vi.spyOn(CompanyWritesAt.prototype, 'releaseClaim').mockImplementation(async function (
      this: CompanyWritesAt,
      key,
      position
    ) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await release.call(this, key, position);
    });
    try {
      const first = await create({ deploy: 'AA==', inserts: ['AA==', 'AA=='] });
      // RED WHEN the claim is released after the answer has gone, so the next request is told another holds it.
      const next = await create({ deploy: 'AA==', inserts: ['AA==', 'AA=='] });
      expect([first.status, next.status]).toEqual([422, 422]);
      expect(slow).toHaveBeenCalledTimes(2);
    } finally {
      slow.mockRestore();
    }
  });

  it('A STEP SENT AGAIN FROM ITS RECORD RENEWS ITS CLAIM AS ITS WRITE STARTS, SO WAITING IN THE LANE DOES NOT LAPSE IT', async () => {
    await company('acc_1').write((ops) =>
      ops.recordAccountDeploy({
        accountId: 'acc_1',
        address: 'ab'.repeat(32),
        foundingKey,
        deploy: 'AA==',
        inserts: ['AA==', 'AA=='],
        recordedAt: new Date().toISOString()
      })
    );
    const renewed = vi.spyOn(CompanyWritesAt.prototype, 'renewClaim');
    try {
      await create({ deploy: 'AA==', inserts: ['AA==', 'AA=='] });
      // RED WHEN the creation's send is not handed its claim's renewal.
      expect(renewed).toHaveBeenCalledWith('creation', expect.any(Number));
      expect(sent).toEqual([]);
    } finally {
      renewed.mockRestore();
    }
  });
});

describe.skipIf(!ON_DISK)(
  "A COMPANY'S ACCOUNT FROM ITS FOUNDING SIGNER'S BROWSER [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    it('IS READ, RECORDED BEFORE IT IS SENT, SENT, AND FINISHED BY ITS LATER STEPS IN ORDER, THE SAME BYTES AS RECORDED', async () => {
      const made = await createdOnTheDevice();
      expect((await call('/api/accounts/acc_1/creation')).body).toMatchObject({ state: 'not-created', account: null });
      const r = await create(made);
      expect(r).toMatchObject({ status: 201, body: { account: made.address, state: 'deploy-sent' } });
      /* RED WHEN the attempt is not recorded before it is sent, or the address is not the company's from then on. */
      expect(await deployOf('acc_1')).toMatchObject({
        address: made.address,
        deploy: made.deploy,
        inserts: made.inserts,
        foundingKey
      });
      expect(await accountOf('acc_1')).toMatchObject({ contractAddress: made.address, addressSource: 'chain' });
      expect(registered).toEqual([['acc_1', made.address]]);
      expect((await call('/api/accounts/acc_1/creation')).body).toMatchObject({
        state: 'finish-owed',
        account: made.address
      });
      const done = await call('/api/accounts/acc_1/creation/finish', 'POST');
      expect(done).toMatchObject({ status: 200, body: { state: 'finish-sent' } });
      /* RED WHEN: the account reads finished, or its third step is not owed, once only the second has landed. */
      expect((await call('/api/accounts/acc_1/creation')).body).toMatchObject({ state: 'finish-owed' });
      const third = await call('/api/accounts/acc_1/creation/finish', 'POST');
      expect(third).toMatchObject({ status: 200, body: { state: 'finish-sent' } });
      /* RED WHEN: the account reads finished before it is committed to the company's pay-record key. */
      expect((await call('/api/accounts/acc_1/creation')).body).toMatchObject({
        state: 'pay-key-owed',
        account: made.address
      });
      expect(sent).toEqual([
        "creating the company's account",
        "finishing the company's account",
        "finishing the company's account"
      ]);
      /* Finishing again sends nothing. */
      expect((await call('/api/accounts/acc_1/creation/finish', 'POST')).body).toMatchObject({ state: 'pay-key-owed' });
      expect(sent).toHaveLength(3);
    });

    /* RED WHEN: a fee that was not paid reaches the page without its code, or a send whose outcome is not known carries a code a
     * page would read as nothing lost. */
    it('A FEE THAT WAS NOT PAID SAYS SO WITH ITS CODE, AND ONLY WHEN NOTHING WAS SENT', async () => {
      const made = await createdOnTheDevice();
      refuseWith = new FeeNotPaid('the fee payer did not pay this fee. Nothing was sent.');
      expect(await create(made)).toMatchObject({ status: 422, body: { nothingWasSent: true, code: 'fee-not-paid' } });
      refuseWith = Object.assign(new Error('the node did not answer'), { code: 'fee-not-paid' });
      const unknown = await create(made);
      expect(unknown.status).toBe(502);
      expect(unknown.body.nothingWasSent).toBe(false);
      expect(unknown.body.code).toBeUndefined();
    });

    it("TAKES NO MONEY UNTIL ITS LATER STEPS HAVE LANDED: UNTIL THEN IT DOES NOT RUN THIS BUILD'S CIRCUITS", async () => {
      const made = await createdOnTheDevice();
      await create(made);
      const all = new Map(DEPLOYED_CIRCUITS.map((c) => [c, keyFile(c)] as [string, Uint8Array]));
      /* RED WHEN an account carrying only its first step's circuits is read as this build's, so money could go in before it is finished. */
      expect(
        circuitsRefusal(chain.contract(made.address), all, 'no money goes in', DEPLOYED_CIRCUITS, "the account's")
      ).toBe("no money goes in: it has circuits other than the account's own. Nothing was sent.");
      for (let step = 1; step < CREATION_STEPS.length; step++)
        await call('/api/accounts/acc_1/creation/finish', 'POST');
      expect(
        circuitsRefusal(chain.contract(made.address), all, 'no money goes in', DEPLOYED_CIRCUITS, "the account's")
      ).toBeNull();
    });

    it('NEVER A SECOND ACCOUNT: A RETRY SENDS THE RECORDED BYTES, OTHER BYTES ARE REFUSED, AND NO ADDRESS IS RECORDED TWICE', async () => {
      const made = await createdOnTheDevice();
      landing = false;
      expect((await create(made)).status).toBe(201);
      /* The deploy did not land: the same bytes again are sent again, unchanged. */
      expect(await create(made)).toMatchObject({ status: 200, body: { state: 'deploy-sent' } });
      expect(sent).toEqual(["creating the company's account", "creating the company's account, again"]);
      /* RED WHEN a rebuilt deploy, which is a second account, is taken for a company that has one. */
      const rebuilt = await createdOnTheDevice();
      const other = await create(rebuilt);
      expect(other).toMatchObject({ status: 409, body: { nothingWasSent: true, account: made.address } });
      expect((await deployOf('acc_1'))!.address).toBe(made.address);
      /* The second step is not sent before the chain shows the deploy. */
      expect(await call('/api/accounts/acc_1/creation/finish', 'POST')).toMatchObject({
        status: 409,
        body: { state: 'deploy-sent' }
      });
      expect(sent).toHaveLength(2);
    });

    it('REFUSES, BEFORE ANYTHING IS RECORDED OR PAID FOR, A DEPLOY HELD BY ANOTHER KEY, ONE STARTING FROM ANOTHER STATE, AND AN INSERT NOT SIGNED BY THE FOUNDING SIGNER', async () => {
      const theirs = await createdOnTheDevice({ key: L.signatureVerifyingKey(L.sampleSigningKey()) });
      /* RED WHEN the deploy's own authority is believed rather than the key recorded when the company was made. */
      expect((await create(theirs)).body.error).toMatch(/held by its founding signer's own key alone/);
      /* RED WHEN the starting state is not compared with the constructor's own run over what was recorded. */
      const anotherSeat = await createdOnTheDevice({ leaf: '5f'.repeat(32) });
      expect((await create(anotherSeat)).body.error).toMatch(
        /starts from a state other than the one the account's constructor makes/
      );
      /* RED WHEN a second step signed by any key but the founding signer's is paid for. */
      const made = await createdOnTheDevice();
      const forged = await createdOnTheDevice({ signWith: 'stranger' });
      expect((await create({ deploy: forged.deploy, inserts: forged.inserts })).body.error).toMatch(
        /not signed once by the founding signer's own key/
      );
      /* RED WHEN a second step finishing another account is paid for with this one. */
      expect((await create({ deploy: made.deploy, inserts: forged.inserts })).body.error).toMatch(
        /changes a different contract/
      );
      expect(await deployOf('acc_1')).toBeNull();
      expect(sent).toEqual([]);
      expect((await accountOf('acc_1'))!.contractAddress).toBeNull();
    });

    it('REFUSES A LATER STEP THE FOUNDING SIGNER DID SIGN, WHEN IT IS NOT THE ONE THIS SERVICE BUILDS: ANOTHER COUNTER, OR OTHER KEYS', async () => {
      const made = await createdOnTheDevice();
      /* The founding signer's own key signs each of these, so only what the step carries can refuse it. */
      const signedByTheFounder = async (step: number, swap: boolean) => {
        const keys = new Map(
          CREATION_STEPS[step]!.map(
            (c) => [c, keyFile(swap && c === 'recordPaymentFromVault' ? 'approve' : c)] as [string, Uint8Array]
          )
        );
        const { update } = buildCreationInsert(L, {
          address: made.address,
          step,
          onChain: CREATION_STEPS.slice(0, step).flat(),
          keys,
          steps: CREATION_STEPS
        });
        const key = committeeSigningKeyFor(founder, LABEL);
        if (!(update instanceof L.MaintenanceUpdate)) throw new Error('not a maintenance update');
        const signed = update.addSignature(0n, L.signData(key, update.dataToSign));
        const tx = L.Transaction.fromParts(
          NET,
          undefined,
          undefined,
          L.Intent.new(new Date(Date.now() + 30 * 60_000)).addMaintenanceUpdate(signed)
        );
        return b64((await accountBuilderDeps(NET).prove(tx)).serialize());
      };
      /* RED WHEN the step's counter is not read: the third step put first would be recorded and could never land. */
      const third = await signedByTheFounder(2, false);
      expect((await create({ deploy: made.deploy, inserts: [third, third] })).body.error).toMatch(
        /step 2 of this company's account's creation: it is built against a counter other than that step's/
      );
      /* RED WHEN what the founding signer signed is not compared with the step this service builds: a key that is not this build's would be inserted. */
      const swapped = await signedByTheFounder(1, true);
      expect((await create({ deploy: made.deploy, inserts: [swapped, made.inserts[1]!] })).body.error).toMatch(
        /inserts something other than exactly this build's circuits for that step/
      );
      expect(await deployOf('acc_1')).toBeNull();
      expect(sent).toEqual([]);
    });

    it('DOES NOT SEND A RECORDED LATER STEP TO AN ACCOUNT CHANGED BEFORE IT LANDED, WHICH IT COULD NEVER LAND ON', async () => {
      const made = await createdOnTheDevice();
      await create(made);
      /* The founding signer's key changes the account first, at its first counter, with something that is not the second step. */
      const one = CREATION_STEPS[1][0]!;
      const update = new L.MaintenanceUpdate(
        made.address,
        [new L.VerifierKeyInsert(one, new L.ContractOperationVersionedVerifierKey(versionOfKey(one), keyFile(one)))],
        0n
      );
      if (!(update instanceof L.MaintenanceUpdate)) throw new Error('not a maintenance update');
      const signed = update.addSignature(0n, L.signData(committeeSigningKeyFor(founder, LABEL), update.dataToSign));
      chain.apply(
        (
          await accountBuilderDeps(NET).prove(
            L.Transaction.fromParts(
              NET,
              undefined,
              undefined,
              L.Intent.new(new Date(Date.now() + 30 * 60_000)).addMaintenanceUpdate(signed)
            )
          )
        ).serialize()
      );
      const r = await call('/api/accounts/acc_1/creation/finish', 'POST');
      /* RED WHEN the account's counter is not read before the recorded step is sent: it would be paid for and could never land. */
      expect(r).toMatchObject({ status: 409, body: { nothingWasSent: true } });
      expect(r.body.error).toMatch(/changed before its creation was finished/);
      expect(sent).toEqual(["creating the company's account"]);
    });

    it('NEVER RECORDS ONE ACCOUNT FOR TWO COMPANIES: A DEPLOY ALREADY RECORDED FOR ANOTHER IS REFUSED, AND NOTHING IS SENT', async () => {
      const made = await createdOnTheDevice();
      await create(made);
      await openedHere('acc_2', { companyLabel: null });
      /* RED WHEN: a second company records, and pays to send, the deploy of an account already recorded for the first. */
      expect(
        await call('/api/accounts/acc_2/creation', 'POST', { deploy: made.deploy, inserts: made.inserts })
      ).toMatchObject({
        status: 409,
        body: { nothingWasSent: true, error: expect.stringMatching(/already recorded for a company/) }
      });
      expect(await deployOf('acc_2')).toBeNull();
      expect((await accountOf('acc_2'))!.contractAddress).toBeNull();
      expect(sent).toEqual(["creating the company's account"]);
    });

    it("REFUSES A COMPANY NOT CREATED FROM ITS FOUNDING SIGNER'S BROWSER, WHICH HAS NOTHING TO BE READ AGAINST", async () => {
      await keptNow.account(anAccount('acc_2', { companyLabel: null }));
      const made = await createdOnTheDevice();
      const r = await call('/api/accounts/acc_2/creation', 'POST', { deploy: made.deploy, inserts: made.inserts });
      expect(r).toMatchObject({ status: 409, body: { nothingWasSent: true } });
      expect(sent).toEqual([]);
    });
  }
);

describe.skipIf(!BOTH_ON_DISK)(
  'A CREATION CARRIED ON PAST WHAT RUNS OUT, JUDGED BY ITS KEYS, AND FINISHED BY ITS PAY-RECORD KEY [needs contracts/managed/keys and contracts/managed-vault/keys; `npm run compact` then `npm run compact:vault -- --full` build them]',
  () => {
    /** Moves this service's and the chain's time on by `minutes`. */
    const later = (minutes: number) => {
      const at = Date.now() + minutes * 60_000;
      clock = () => new Date(at);
    };
    const standing = async () => (await call('/api/accounts/acc_1/creation')).body;

    /* RED WHEN: a creation kept as digests compares only one of its two steps, refuses a resuming device's same bytes, or reads an
     * empty chain as a deploy sent and sends the empty deploy that is all that is kept. */
    it('WHAT IS KEPT OF A CREATION ONCE FINISHED IS ITS DIGESTS: THE SAME BYTES ARE ANSWERED, OTHER BYTES REFUSED, AND NOTHING IS SENT FROM AN EMPTY READ', async () => {
      const made = await createdOnTheDevice();
      await create(made);
      for (let step = 1; step < CREATION_STEPS.length; step++)
        await call('/api/accounts/acc_1/creation/finish', 'POST');
      const filed = (await deployOf('acc_1'))!;
      expect(await company('acc_1').write((ops) => ops.keepOnlyAccountDeployDigests(versionOf(filed)))).toBe(true);
      expect(await deployOf('acc_1')).toMatchObject({
        deploy: '',
        inserts: [],
        deployDigest: accountDeployDigest(made.deploy),
        insertDigests: made.inserts.map((i) => accountDeployDigest(i))
      });
      expect(await create(made)).toMatchObject({ status: 200, body: { account: made.address, state: 'pay-key-owed' } });
      expect(await create({ deploy: made.deploy, inserts: [made.inserts[0]!, `${made.inserts[1]!}AA`] })).toMatchObject(
        {
          status: 409,
          body: { nothingWasSent: true, account: made.address }
        }
      );
      expect(await create({ deploy: `${made.deploy}AA`, inserts: made.inserts })).toMatchObject({
        status: 409,
        body: { nothingWasSent: true, account: made.address }
      });
      readAs = null;
      const sentBefore = sent.length;
      expect((await standing()).state).toBe('unknown');
      expect((await create(made)).body.state).toBe('unknown');
      expect(sent).toHaveLength(sentBefore);
    });
    /** The same deploy and the same signed later steps, carried in fresh transactions, as the founding signer's device carries them. */
    const carriedAgain = async (made: { deploy: string; inserts: readonly string[] }) => {
      const again = await creationCarriedAgain(
        { ...accountBuilderDeps(NET), now: () => clock().getTime() },
        {
          deploy: new Uint8Array(Buffer.from(made.deploy, 'base64')),
          inserts: made.inserts.map((i) => new Uint8Array(Buffer.from(i, 'base64')))
        }
      );
      const inserts = again.inserts.map((i) => b64(i));
      return { address: again.account, deploy: b64(again.deploy), insert: inserts[0]!, inserts };
    };

    it('A DEPLOY THAT RAN OUT BEFORE IT LANDED IS CARRIED AGAIN: THE SAME ACCOUNT, RECORDED IN ITS PLACE, AND NEVER A SECOND', async () => {
      const made = await createdOnTheDevice();
      landing = false;
      await create(made);
      /* RED WHEN: a deploy that can still land is replaced. */
      const early = await carriedAgain(made);
      expect(
        await call('/api/accounts/acc_1/creation/again', 'POST', { deploy: early.deploy, inserts: early.inserts })
      ).toMatchObject({ status: 409, body: { nothingWasSent: true, state: 'deploy-sent' } });
      later(36);
      /* RED WHEN: a deploy past its time to live, with nothing at its address, is still read as on its way. */
      expect(await standing()).toMatchObject({ state: 'deploy-expired', account: made.address });
      /* The control: the deploy that ran out can never land. */
      expect(() => chain.apply(new Uint8Array(Buffer.from(made.deploy, 'base64')))).toThrow();
      /* RED WHEN: another deploy, which is another account, takes the place of the one the wallet signed for. */
      const other = await carriedAgain(await createdOnTheDevice());
      const refused = await call('/api/accounts/acc_1/creation/again', 'POST', {
        deploy: other.deploy,
        inserts: other.inserts
      });
      expect(refused).toMatchObject({ status: 422, body: { nothingWasSent: true } });
      expect(refused.body.error).toMatch(/creates another account than the one recorded/);
      const again = await carriedAgain(made);
      expect(again.address).toBe(made.address);
      landing = true;
      expect(
        await call('/api/accounts/acc_1/creation/again', 'POST', { deploy: again.deploy, inserts: again.inserts })
      ).toMatchObject({ status: 200, body: { account: made.address, state: 'deploy-sent' } });
      /* RED WHEN: what was carried again is not recorded in the place of what ran out, so a retry would send what can never land. */
      expect(await deployOf('acc_1')).toMatchObject({
        address: made.address,
        deploy: again.deploy,
        inserts: again.inserts
      });
      /* RED WHEN: a record is replaced by one for another account or another key. */
      const kept = (await deployOf('acc_1'))!;
      const replace = (row: typeof kept) =>
        company('acc_1').write((ops) => ops.replaceAccountDeploy(row, versionOf(kept)));
      expect(await replace({ ...kept, address: other.address })).toBe(false);
      expect(await replace({ ...kept, foundingKey: { tag: 'schnorr', value: 'ab'.repeat(32) } })).toBe(false);
      await expect(replace({ ...kept, accountId: 'acc_9' })).rejects.toThrow(
        /names company acc_9 and is written in company acc_1's scope/u
      );
      expect(await deployOf('acc_1')).toEqual(kept);
      expect(await standing()).toMatchObject({ state: 'finish-owed', account: made.address });
      expect((await call('/api/accounts/acc_1/creation/finish', 'POST')).body).toMatchObject({ state: 'finish-sent' });
      expect((await call('/api/accounts/acc_1/creation/finish', 'POST')).body).toMatchObject({ state: 'finish-sent' });
      expect((await standing()).state).toBe('pay-key-owed');
    });

    it('A SECOND STEP THAT RAN OUT BEFORE IT WAS SENT IS CARRIED AGAIN WITH THE SAME SIGNATURE, AND NOTHING ELSE TAKES ITS PLACE', async () => {
      const made = await createdOnTheDevice();
      await create(made);
      later(36);
      /* RED WHEN: a second step past its time to live is read as one that can still be sent. */
      expect(await standing()).toMatchObject({ state: 'finish-expired', account: made.address });
      /* RED WHEN: the recorded step that ran out is sent: it would be paid for and never land. */
      expect(await call('/api/accounts/acc_1/creation/finish', 'POST')).toMatchObject({
        status: 409,
        body: { nothingWasSent: true, state: 'finish-expired' }
      });
      expect(sent).toEqual(["creating the company's account"]);
      /* RED WHEN: a step signed by anybody but the founding signer, for another account, takes its place. */
      const stranger = await carriedAgain(await createdOnTheDevice({ signWith: 'stranger' }));
      expect(await call('/api/accounts/acc_1/creation/finish', 'POST', { insert: stranger.insert })).toMatchObject({
        status: 422,
        body: { nothingWasSent: true }
      });
      const again = await carriedAgain(made);
      expect(await call('/api/accounts/acc_1/creation/finish', 'POST', { insert: again.insert })).toMatchObject({
        status: 200,
        body: { state: 'finish-sent' }
      });
      /* RED WHEN: a step carried again replaces anything but the step owed; the third ran out too and waits its own carry. */
      expect(await deployOf('acc_1')).toMatchObject({ deploy: made.deploy, inserts: [again.insert, made.inserts[1]] });
      expect((await standing()).state).toBe('finish-expired');
    });

    it('WHAT WAS CARRIED AGAIN AND HAS ITSELF RUN OUT IS NOT RECORDED, AND A SECOND STEP THAT CAN STILL LAND IS NOT REPLACED', async () => {
      const made = await createdOnTheDevice();
      landing = false;
      await create(made);
      later(36);
      const stale = await carriedAgain(made);
      later(72);
      const before = await deployOf('acc_1');
      /* RED WHEN: a deploy carried again that has itself run out is recorded in the place of the first, so a retry sends what can never land. */
      const deploy = await call('/api/accounts/acc_1/creation/again', 'POST', {
        deploy: stale.deploy,
        inserts: stale.inserts
      });
      expect(deploy).toMatchObject({
        status: 422,
        body: { nothingWasSent: true, error: expect.stringMatching(/run out already/) }
      });
      expect(await deployOf('acc_1')).toEqual(before);
      /* The control: the same deploy, carried now, is recorded. */
      landing = true;
      const now = await carriedAgain(made);
      expect(
        (await call('/api/accounts/acc_1/creation/again', 'POST', { deploy: now.deploy, inserts: now.inserts })).status
      ).toBe(200);
      expect((await standing()).state).toBe('finish-owed');
      const fresh = await carriedAgain(made);
      /* RED WHEN: a second step that can still land is replaced, so two signed steps for one account are on their way. */
      expect(await call('/api/accounts/acc_1/creation/finish', 'POST', { insert: fresh.insert })).toMatchObject({
        status: 409,
        body: { nothingWasSent: true, error: expect.stringMatching(/can still land, so it is not replaced/) }
      });
      expect((await deployOf('acc_1'))!.inserts[0]).toBe(now.insert);
      later(110);
      expect((await standing()).state).toBe('finish-expired');
      later(150);
      /* RED WHEN: a second step carried again that has itself run out is recorded in the place of the first. */
      expect(await call('/api/accounts/acc_1/creation/finish', 'POST', { insert: fresh.insert })).toMatchObject({
        status: 422,
        body: { nothingWasSent: true, error: expect.stringMatching(/run out already/) }
      });
      expect((await deployOf('acc_1'))!.inserts[0]).toBe(now.insert);
      expect(sent.filter((w) => w.startsWith('finishing'))).toEqual([]);
    });

    it('A CREATION BUILT LONG BEFORE IT IS SENT IS NEITHER RECORDED NOR SENT: THE NODE WOULD ANSWER "CUSTOM ERROR: 228" AND THE COMPANY WOULD NEVER FINISH', async () => {
      const made = await createdOnTheDevice();
      later(120);
      /* The control, with the ledger's own checks: a real deploy past its time to live is refused by the chain this test applies it to. */
      expect(() => chain.apply(new Uint8Array(Buffer.from(made.deploy, 'base64')))).toThrow(
        /ttl|time to live|expired/i
      );
      /* RED WHEN: the service records and sends a deploy or a second step that has run out, and answers 502 for what the node refuses. */
      const r = await create(made);
      expect(r).toMatchObject({
        status: 422,
        body: { nothingWasSent: true, error: expect.stringMatching(/run out already, or is about to/) }
      });
      expect(await deployOf('acc_1')).toBeNull();
      expect(await accountOf('acc_1')).toMatchObject({ contractAddress: null });
      expect(registered).toEqual([]);
      expect(sent).toEqual([]);
      /* The same creation, built again now, is recorded and sent. */
      const again = await carriedAgain(made);
      expect(await create(again)).toMatchObject({ status: 201, body: { account: made.address, state: 'deploy-sent' } });
      expect(sent).toEqual(["creating the company's account"]);
    });

    it('A CREATION WITH LESS THAN HALF ITS LIFE LEFT IS NOT RECORDED OR SENT EITHER, WHICHEVER OF THE TWO STEPS IT IS', async () => {
      const made = await createdOnTheDevice();
      later(20);
      /* RED WHEN: a deploy that will run out in ten minutes is sent: the service may wait that long for the fee payer. */
      expect(await create(made)).toMatchObject({ status: 422, body: { nothingWasSent: true } });
      /* A fresh deploy with a second step that is about to run out: also refused, before either is recorded. */
      const fresh = await carriedAgain(made);
      const old = await createdOnTheDevice();
      later(22);
      const rebuilt = await carriedAgain(old);
      const mixed = { deploy: rebuilt.deploy, inserts: old.inserts };
      expect(await create(mixed)).toMatchObject({
        status: 422,
        body: {
          nothingWasSent: true,
          error: expect.stringMatching(/^step 2 has run out already, or is about to/)
        }
      });
      /* RED WHEN: a second step with life left carries a deploy that is about to run out through. */
      const other = { deploy: old.deploy, inserts: rebuilt.inserts };
      expect(await create(other)).toMatchObject({
        status: 422,
        body: { nothingWasSent: true, error: expect.stringMatching(/^this deploy has run out already, or is about to/) }
      });
      expect(fresh.address).toBe(made.address);
      expect(await deployOf('acc_1')).toBeNull();
      expect(sent).toEqual([]);
    });

    it('A RECORDED DEPLOY THAT IS ABOUT TO RUN OUT IS NOT SENT AGAIN, AND IS CARRIED AGAIN BEFORE IT HAS', async () => {
      const made = await createdOnTheDevice();
      landing = false;
      await create(made);
      later(20);
      /* The standing still says it may land, because it was sent with time to spare. */
      expect(await standing()).toMatchObject({ state: 'deploy-sent', account: made.address });
      /* RED WHEN: a retry sends the recorded deploy with ten minutes of life left, or answers that it was sent. */
      expect(await create(made)).toMatchObject({
        status: 409,
        body: { nothingWasSent: true, state: 'deploy-expired' }
      });
      expect(sent).toEqual(["creating the company's account"]);
      /* RED WHEN: it cannot be replaced until it has run out for good, so the company waits for it. */
      const again = await carriedAgain(made);
      /* RED WHEN: a deploy built again is recorded with the second step it was recorded with, which is about to run out. */
      expect(
        await call('/api/accounts/acc_1/creation/again', 'POST', { deploy: again.deploy, inserts: made.inserts })
      ).toMatchObject({
        status: 422,
        body: { nothingWasSent: true, error: expect.stringMatching(/step 2 has run out already, or is about to/) }
      });
      /* RED WHEN: the deploy recorded, about to run out, is handed back in as its own replacement. */
      expect(
        await call('/api/accounts/acc_1/creation/again', 'POST', { deploy: made.deploy, inserts: again.inserts })
      ).toMatchObject({
        status: 422,
        body: { nothingWasSent: true, error: expect.stringMatching(/^this deploy has run out already, or is about to/) }
      });
      landing = true;
      expect(
        await call('/api/accounts/acc_1/creation/again', 'POST', { deploy: again.deploy, inserts: again.inserts })
      ).toMatchObject({ status: 200, body: { account: made.address, state: 'deploy-sent' } });
      expect(await deployOf('acc_1')).toMatchObject({ deploy: again.deploy, inserts: again.inserts });
      expect((await standing()).state).toBe('finish-owed');
    });

    it('A RECORDED SECOND STEP THAT IS ABOUT TO RUN OUT IS NOT SENT, AND IS CARRIED AGAIN WITH THE SAME SIGNATURE', async () => {
      const made = await createdOnTheDevice();
      await create(made);
      later(5);
      const soon = await carriedAgain(made);
      later(21);
      expect(await standing()).toMatchObject({ state: 'finish-owed', account: made.address });
      /* RED WHEN: the recorded second step is sent with nine minutes of life left. */
      expect(await call('/api/accounts/acc_1/creation/finish', 'POST')).toMatchObject({
        status: 409,
        body: { nothingWasSent: true, state: 'finish-expired' }
      });
      expect(sent).toEqual(["creating the company's account"]);
      /* RED WHEN: a second step built again that has fourteen minutes left, which will not be sent, is recorded in the place of the one that ran short. */
      expect(await call('/api/accounts/acc_1/creation/finish', 'POST', { insert: soon.insert })).toMatchObject({
        status: 422,
        body: { nothingWasSent: true, error: expect.stringMatching(/step 2 has run out already, or is about to/) }
      });
      expect((await deployOf('acc_1'))!.inserts[0]).toBe(made.insert);
      const again = await carriedAgain(made);
      expect(await call('/api/accounts/acc_1/creation/finish', 'POST', { insert: again.insert })).toMatchObject({
        status: 200,
        body: { state: 'finish-sent' }
      });
      /* RED WHEN: a step carried again replaces anything but the step owed. */
      expect(await deployOf('acc_1')).toMatchObject({ deploy: made.deploy, inserts: [again.insert, made.inserts[1]] });
      expect((await standing()).state).toBe('finish-owed');
    });

    it("THE STANDING SAYS WHAT THE RECORDED STEP'S OWN TIME TO LIVE ALLOWS, AND WHAT THE TIME IS HERE, FOR A DEVICE WHOSE CLOCK IS WRONG", async () => {
      const made = await createdOnTheDevice();
      landing = false;
      later(0);
      /* Before anything is recorded there is nothing to replace. */
      expect(await standing()).toMatchObject({ state: 'not-created', replaceable: false, now: clock().toISOString() });
      await create(made);
      /* RED WHEN: a deploy with thirty minutes left is offered for replacement, so a device builds another beside it. */
      expect(await standing()).toMatchObject({ state: 'deploy-sent', replaceable: false });
      later(10);
      expect(await standing()).toMatchObject({ state: 'deploy-sent', replaceable: false, now: clock().toISOString() });
      later(12);
      /* RED WHEN: the recorded deploy is judged by when the device built it and not by its own time to live: eighteen minutes left may be replaced. */
      expect(await standing()).toMatchObject({ state: 'deploy-sent', replaceable: true, now: clock().toISOString() });
      later(36);
      expect(await standing()).toMatchObject({ state: 'deploy-expired', replaceable: true });
      landing = true;
      const again = await carriedAgain(made);
      await call('/api/accounts/acc_1/creation/again', 'POST', { deploy: again.deploy, inserts: again.inserts });
      /* The second step is judged on its own: owed, with the life it was built with. */
      expect(await standing()).toMatchObject({ state: 'finish-owed', replaceable: false });
      later(36 + 12);
      expect(await standing()).toMatchObject({ state: 'finish-owed', replaceable: true });
    });

    it("A REFUSAL FOR A STEP'S TIME LEFT SAYS SO, AND WHAT THE TIME IS HERE; A REFUSAL FOR ANYTHING ELSE DOES NOT", async () => {
      const made = await createdOnTheDevice();
      /* A device whose clock is twenty minutes slow builds a deploy with ten minutes of life, by this service's clock. */
      const slow = await carriedAgain(made);
      later(20);
      const refused = await create(slow);
      /* RED WHEN: the refusal does not name its cause, so the device cannot tell a slow clock from any other refusal. */
      expect(refused).toMatchObject({
        status: 422,
        body: { nothingWasSent: true, runsOutSoon: true, now: clock().toISOString() }
      });
      expect(await create({ deploy: 'AAAA', inserts: ['AAAA', 'AAAA'] })).toMatchObject({ status: 422 });
      expect((await create({ deploy: 'AAAA', inserts: ['AAAA', 'AAAA'] })).body.runsOutSoon).toBeUndefined();
    });

    /** The first request held in flight at the node while the second arrives: both answered once the first is let go. */
    const twoAtOnce = async <T>(first: () => Promise<T>, second: () => Promise<T>): Promise<T[]> => {
      let release!: () => void;
      holding = new Promise<void>((resolve) => {
        release = resolve;
      });
      const a = first();
      await new Promise((r) => setTimeout(r, 250));
      const b = second();
      await new Promise((r) => setTimeout(r, 250));
      release();
      return Promise.all([a, b]);
    };

    it('TWO REQUESTS AT ONCE FOR ONE COMPANY SEND ONE STEP, AND THE OTHER IS TOLD WHERE THE COMPANY STANDS', async () => {
      const made = await createdOnTheDevice();
      landing = false;
      await create(made);
      later(36);
      const one = await carriedAgain(made);
      const other = await carriedAgain(made);
      landing = true;
      /* The step-2 carry and the wallet press, both asking to carry the deploy again at the same moment. */
      const both = await twoAtOnce(
        () => call('/api/accounts/acc_1/creation/again', 'POST', { deploy: one.deploy, inserts: one.inserts }),
        () => call('/api/accounts/acc_1/creation/again', 'POST', { deploy: other.deploy, inserts: other.inserts })
      );
      /* RED WHEN: both are sent, and the second one's fee is spent on a deploy the chain already holds. */
      expect(sent.filter((w) => w === "creating the company's account, carried again")).toHaveLength(1);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      const refused = both.find((r) => r.status === 409)!;
      expect(refused.body).toMatchObject({ nothingWasSent: true, account: made.address });
      expect(refused.body.state).toEqual(expect.any(String));
      /* Released with the answer: a request after both is answered on its own merits, not as one at once. */
      expect(await call('/api/accounts/acc_1/creation/finish', 'POST')).toMatchObject({
        status: 200,
        body: { state: 'finish-sent' }
      });
    });

    it('TWO FINISHING SENDS AT ONCE SEND THE SECOND STEP ONCE, AND A SEND THAT HAS ENDED LEAVES THE NEXT FREE', async () => {
      const made = await createdOnTheDevice();
      await create(made);
      const both = await twoAtOnce(
        () => call('/api/accounts/acc_1/creation/finish', 'POST'),
        () => call('/api/accounts/acc_1/creation/finish', 'POST')
      );
      /* RED WHEN: the second step is sent twice, the second landing nowhere and costing a fee. */
      expect(sent.filter((w) => w === "finishing the company's account")).toHaveLength(1);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      /* RED WHEN: a send that failed leaves the company locked, so that nothing can ever be sent for it again. */
      expect((await call('/api/accounts/acc_1/creation/finish', 'POST')).status).toBe(200);
    });

    it('THE MARGINS: A RECORDED DEPLOY IS SENT AGAIN WITH SEVENTEEN MINUTES LEFT AND NOT WITH FOURTEEN, AND IS REPLACED ONLY FROM EIGHTEEN', async () => {
      const made = await createdOnTheDevice();
      landing = false;
      await create(made);
      later(10);
      /* RED WHEN: a deploy with twenty minutes left is replaced, so two are on their way. */
      const early = await carriedAgain(made);
      expect(
        await call('/api/accounts/acc_1/creation/again', 'POST', { deploy: early.deploy, inserts: early.inserts })
      ).toMatchObject({ status: 409, body: { nothingWasSent: true, state: 'deploy-sent' } });
      later(13);
      /* RED WHEN: a deploy with seventeen minutes left is refused: the device and the service would not agree on when to build it again. */
      expect(await create(made)).toMatchObject({ status: 200, body: { state: 'deploy-sent' } });
      expect(sent).toHaveLength(2);
      later(16);
      /* RED WHEN: a deploy with fourteen minutes left is sent. */
      expect(await create(made)).toMatchObject({
        status: 409,
        body: { nothingWasSent: true, state: 'deploy-expired' }
      });
      expect(sent).toHaveLength(2);
      /* The device builds it again below seventeen, and the service lets it be replaced from eighteen. */
      later(12);
      const again = await carriedAgain(made);
      expect(
        await call('/api/accounts/acc_1/creation/again', 'POST', { deploy: again.deploy, inserts: again.inserts })
      ).toMatchObject({ status: 200 });
    });

    it('THE MARGINS FOR THE SECOND STEP: IT IS REPLACED ONLY FROM EIGHTEEN MINUTES LEFT, AND SENT AS RECORDED TO THE LAST', async () => {
      const made = await createdOnTheDevice();
      await create(made);
      later(10);
      /* RED WHEN: a second step with twenty minutes left is replaced, so two signed steps for one account are on their way. */
      const early = await carriedAgain(made);
      expect(await call('/api/accounts/acc_1/creation/finish', 'POST', { insert: early.insert })).toMatchObject({
        status: 409,
        body: { nothingWasSent: true, error: expect.stringMatching(/can still land, so it is not replaced/) }
      });
      later(12);
      /* RED WHEN: a second step with eighteen minutes left, which the device builds again, is refused when it is handed in. */
      const again = await carriedAgain(made);
      expect(await call('/api/accounts/acc_1/creation/finish', 'POST', { insert: again.insert })).toMatchObject({
        status: 200,
        body: { state: 'finish-sent' }
      });
      expect((await deployOf('acc_1'))!.inserts[0]).toBe(again.insert);
    });

    it("FINISHED IS JUDGED BY THE KEYS THE CHAIN HOLDS AND THE FOUNDING SEAL, NEVER BY THE CIRCUITS' NAMES", async () => {
      const made = await createdOnTheDevice();
      await create(made);
      await call('/api/accounts/acc_1/creation/finish', 'POST');
      await call('/api/accounts/acc_1/creation/finish', 'POST');
      const real = chain.contract(made.address);
      if (real === null) throw new Error('the chain holds no account');
      readAs = {
        data: real.data,
        operations: () => real.operations(),
        operation: (n: string) => (n === 'sealToSeat' ? { verifierKey: keyFile('approve') } : real.operation(n))
      };
      /* RED WHEN: an account whose every circuit carries the right name, one of them with another key, reads as complete. */
      expect((await standing()).state).toBe('finish-owed');
      readAs = undefined;
      expect((await standing()).state).toBe('pay-key-owed');
    });

    it("THE FOUNDING SEAT'S SEAL, BUILT ON THE DEVICE, IS SENT ONCE AND FINISHES THE COMPANY, AND NOTHING IS SENT AFTER IT", async () => {
      const made = await createdOnTheDevice();
      await create(made);
      const own = sealingKeyPairOf(new Uint8Array(32).fill(0x5c));
      const key = toHex(PAY_RECORD_KEY);
      const sealing = async () =>
        b64(
          (
            await buildSealToSeatCall(
              { ...(await workerDeps()), network: NET },
              {
                account: made.address,
                material: MATERIAL,
                sealingKey: toHex(own.publicKey),
                wrap: {
                  recipient: LEAF,
                  sealed: toHex(
                    sealPayKeyTo({ account: made.address.toLowerCase(), seat: LEAF, key, sealingKey: own.publicKey })
                  ),
                  payKey: key
                },
                chain: {
                  accountState: chain.contractBytes(made.address),
                  parameters: L.LedgerParameters.initialParameters().serialize()
                }
              }
            )
          ).proven
        );
      /* RED WHEN: a seal is sent before every later step has landed: the step that brings sealToSeat is on, the last is not. */
      await call('/api/accounts/acc_1/creation/finish', 'POST');
      expect(
        await call('/api/accounts/acc_1/creation/pay-key', 'POST', { call: 'sealToSeat', tx: await sealing() })
      ).toMatchObject({ status: 409, body: { nothingWasSent: true } });
      await call('/api/accounts/acc_1/creation/finish', 'POST');
      /* RED WHEN: a company whose every step landed reads finished before its founding seat's seal is on the chain. */
      expect((await standing()).state).toBe('pay-key-owed');
      const tx = await sealing();
      expect(await call('/api/accounts/acc_1/creation/pay-key', 'POST', { call: 'sealToSeat', tx })).toMatchObject({
        status: 200
      });
      const fields = chain.accountLedger(made.address);
      expect([
        fields.sealingKeys.member(Buffer.from(LEAF, 'hex')),
        fields.seatWraps.member(Buffer.from(LEAF, 'hex'))
      ]).toEqual([true, true]);
      expect((await standing()).state).toBe('finished');
      /* RED WHEN: a finished account's deploy and later steps are still kept as bytes. */
      expect(await deployOf('acc_1')).toMatchObject({
        deploy: '',
        inserts: [],
        deployDigest: accountDeployDigest(made.deploy),
        insertDigests: made.inserts.map((i) => accountDeployDigest(i))
      });
      /* RED WHEN: a resuming device's repeat of the same finished creation is refused once only the digests are kept. */
      expect(await create(made)).toMatchObject({ status: 200, body: { account: made.address, state: 'finished' } });
      /* RED WHEN: a seal is sent again for a company already finished. */
      expect(await call('/api/accounts/acc_1/creation/pay-key', 'POST', { call: 'sealToSeat', tx })).toMatchObject({
        status: 409,
        body: { state: 'finished' }
      });
    });

    it("AN ACCOUNT'S DEPLOY THAT WOULD START HOLDING MONEY IS REFUSED, WHATEVER ELSE IT GETS RIGHT", async () => {
      const made = await createdOnTheDevice();
      const tx = deviceCallOrProven(new Uint8Array(Buffer.from(made.deploy, 'base64')));
      const d = [...(tx.intents?.values() ?? [])][0]?.actions[0];
      if (!(d instanceof L.ContractDeploy)) throw new Error('the deploy carries no contract deploy');
      const state = d.initialState;
      const expectations = accountCreationExpectationsIn(ROOT);
      const expect_ = {
        foundingKey,
        verifierKeys: await expectations.firstKeys(),
        circuits: FIRST_STEP_CIRCUITS,
        expectedState: await expectations.stateOf({
          accountId: 'acc_1',
          foundingKey,
          foundingLeaf: LEAF,
          companyLabel: LABEL,
          ...START
        })
      };
      /* The control: the deploy as the device built it is this company's account. */
      expect(readAccountDeploy(tx, expect_)).toEqual({ vault: made.address });
      const rich = L.ContractState.deserialize(state.serialize());
      rich.balance = new Map([[{ tag: 'shielded', raw: L.shieldedToken().raw }, 1n]]);
      /* RED WHEN: the account deploy's own check of its starting balance is removed. */
      expect(readAccountDeploy(callsIn([], { deploys: [rich] }), expect_)).toMatchObject({
        refusal: expect.stringMatching(/start holding money/)
      });
    });
  }
);

/* These refuse before any verifying key or compiled state is looked at, so they run on a checkout with no keys. */
describe("AN ACCOUNT'S DEPLOY IS REFUSED UNLESS ITS AUTHORITY IS THE FOUNDING SIGNER'S KEY ALONE, NEVER CHANGED", () => {
  const KEY = { tag: 'schnorr' as const, value: '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798' };
  const expect_: Parameters<typeof readAccountDeploy>[1] = {
    foundingKey: KEY,
    verifierKeys: new Map<string, Uint8Array>(),
    circuits: [],
    expectedState: new Uint8Array()
  };
  const refusedAsAuthority = /held by its founding signer's own key alone/;
  const deployHeldBy = (committee: L.SignatureVerifyingKey[], counter = 0n, threshold = 1) => {
    const state = new L.ContractState();
    state.maintenanceAuthority = new L.ContractMaintenanceAuthority(committee, threshold, counter);
    return callsIn([], { deploys: [state] });
  };
  const refusal = (tx: Unproven): string => {
    const r = readAccountDeploy(tx, expect_);
    return 'refusal' in r ? r.refusal : '';
  };

  it('refuses a counter other than zero and a threshold other than one', () => {
    /* RED WHEN: a counter other than zero is taken for an account never changed. */
    expect(refusal(deployHeldBy([KEY], 1n))).toMatch(refusedAsAuthority);
    /* RED WHEN: a threshold other than one is taken for the founding key alone. */
    expect(refusal(deployHeldBy([KEY], 0n, 2))).toMatch(refusedAsAuthority);
  });

  it('does not refuse the founding key alone as another authority', () => {
    /* RED WHEN: the founding key alone, at one, never changed, is taken for another authority. */
    expect(refusal(deployHeldBy([KEY]))).not.toMatch(refusedAsAuthority);
  });
});
