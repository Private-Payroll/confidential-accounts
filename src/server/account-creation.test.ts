/**
 * A company's account, created from its founding signer's browser, as this service reads and records it, sending nothing:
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
import { buildCreationInsert } from 'midnight-identity/profile/contract-keys';
import * as accountModule from 'vaults-contracts/account';
import { accountBuilderDeps, anAccountBornHeld } from 'vaults-contracts/test/an-account-born-held';
import { provingKeysHere } from 'vaults-contracts/test/keys-on-disk';
import { FIRST_PAY_KEY_COMMITMENT, PAY_RECORD_KEY } from 'vaults-contracts/test/simulator';
import * as vaultModule from 'vaults-contracts/vault';
import { toHex } from 'vaults-core/core/crypto.js';
import { storedSignerLeaf } from 'vaults-core/core/signer-leaf.js';
import { accountDeployDigest } from 'vaults-core/core/stored-keys.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { readAccountDeploy } from 'vaults-core/midnight/account-deploy.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { CREATION_STEPS, DEPLOYED_CIRCUITS, FIRST_STEP_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { NO_KEY_FILES } from 'vaults-core/midnight/no-key-files.test-support.js';
import { sealingKeyPairOf, sealPayKeyTo } from 'vaults-core/midnight/on-chain-seal.js';
import { circuitsRefusal } from 'vaults-core/midnight/vault-circuits.js';
import { callsIn, type Unproven } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { readProvenTransaction } from 'vaults-core/wiring/proven-submission.js';
import { buildSealToSeatCall } from 'vaults-web-shared/governed-call-builder.js';
import { buildAccountDeploy, finishedCreation } from 'vaults-web-shared/vault-builder.js';
import { creationCarriedAgain } from 'vaults-web-shared/vault-builder.js';
import type { WorkerDeps } from 'vaults-web-shared/vault-worker-entry.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PostgresStore } from '../db/postgres-store.js';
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
/** What the company `id` keeps of its deploy and its account. */
const deployOf = (id: string) => company(id).read((reads) => reads.getAccountDeploy());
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
let registered: [string, string][];
/** While set, the chain does not answer. */
let unread: boolean;
/** A state the chain is read as holding for an account in place of its own, for a test of what is read from it. */
let readAs: unknown | undefined;
let server: ReturnType<express.Express['listen']>;
let base: string;
beforeEach(async () => {
  const { sql } = await freshDatabase();
  store = await PostgresStore.open(sql);
  await openedHere('acc_1');
  chain = new Chain();
  registered = [];
  unread = false;
  clock = () => new Date();
  readAs = undefined;
  const app = express();
  app.use(
    accountCreationRoutes({
      signedIn: signedInByTheTestHeader(() => sql),
      member: companyCheck,
      store,
      contractState: async (a) => {
        if (unread) throw new Error('the indexer did not answer');
        return readAs !== undefined ? readAs : chain.contract(a);
      },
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
const standing = () => call('/api/accounts/acc_1/creation');
/** The founding signer's wallet puts the first `steps` of a creation on the chain, every one unless told. */
const lands = (made: { deploy: string; inserts: readonly string[] }, steps: number = CREATION_STEPS.length): void => {
  for (const tx of [made.deploy, ...made.inserts].slice(0, steps))
    chain.apply(new Uint8Array(Buffer.from(tx, 'base64')));
};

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

describe.skipIf(!ON_DISK)(
  "A COMPANY'S ACCOUNT FROM ITS FOUNDING SIGNER'S BROWSER [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    it("IS READ AND RECORDED, THE ADDRESS THE COMPANY'S FROM THEN ON, AND FOLLOWED ON THE CHAIN AS ITS WALLET SENDS IT", async () => {
      const made = await createdOnTheDevice();
      expect((await standing()).body).toEqual({ state: 'not-created', account: null });
      expect(await create(made)).toMatchObject({ status: 201, body: { account: made.address, state: 'deploy-sent' } });
      expect(await deployOf('acc_1')).toMatchObject({
        address: made.address,
        deploy: made.deploy,
        inserts: made.inserts,
        foundingKey
      });
      expect(await accountOf('acc_1')).toMatchObject({ contractAddress: made.address, addressSource: 'chain' });
      expect(registered).toEqual([['acc_1', made.address]]);
      /* RED WHEN: this service still puts a creation on the chain itself. */
      expect(chain.contract(made.address)).toBeNull();
      /* RED WHEN: the account reads finished once only some of its steps have landed, or before its founding seal. */
      const seen: unknown[] = [];
      for (const tx of [made.deploy, ...made.inserts]) {
        chain.apply(new Uint8Array(Buffer.from(tx, 'base64')));
        seen.push((await standing()).body);
      }
      expect(seen).toEqual(
        ['finish-owed', 'finish-owed', 'pay-key-owed'].map((state) => ({ state, account: made.address }))
      );
    });

    it('THE ROUTES THAT SENT A CREATION ARE GONE', async () => {
      /* RED WHEN: a page can still have this service send a step of a creation. */
      for (const route of ['again', 'finish', 'pay-key'])
        expect((await call(`/api/accounts/acc_1/creation/${route}`, 'POST', {})).status, route).toBe(404);
    });

    it("TAKES NO MONEY UNTIL ITS LATER STEPS HAVE LANDED: UNTIL THEN IT DOES NOT RUN THIS BUILD'S CIRCUITS", async () => {
      const made = await createdOnTheDevice();
      lands(made, 1);
      const all = new Map(DEPLOYED_CIRCUITS.map((c) => [c, keyFile(c)] as [string, Uint8Array]));
      /* RED WHEN an account carrying only its first step's circuits is read as this build's, so money could go in before it is finished. */
      expect(
        circuitsRefusal(chain.contract(made.address), all, 'no money goes in', DEPLOYED_CIRCUITS, "the account's")
      ).toBe("no money goes in: it has circuits other than the account's own. Nothing was sent.");
      for (const tx of made.inserts) chain.apply(new Uint8Array(Buffer.from(tx, 'base64')));
      expect(
        circuitsRefusal(chain.contract(made.address), all, 'no money goes in', DEPLOYED_CIRCUITS, "the account's")
      ).toBeNull();
    });

    it('NEVER A SECOND ACCOUNT: THE SAME DEPLOY MAY BE RECORDED AGAIN, ANOTHER IS REFUSED', async () => {
      const made = await createdOnTheDevice();
      expect((await create(made)).status).toBe(201);
      expect(await create(made)).toMatchObject({ status: 200, body: { account: made.address, state: 'deploy-sent' } });
      /* RED WHEN: a request cut off after the record leaves the address untold to this service's own reads for good. */
      expect(registered).toEqual([
        ['acc_1', made.address],
        ['acc_1', made.address]
      ]);
      /* RED WHEN a rebuilt deploy, which is a second account, is taken for a company that has one. */
      expect(await create(await createdOnTheDevice())).toMatchObject({
        status: 409,
        body: { nothingWasSent: true, account: made.address }
      });
      expect((await deployOf('acc_1'))!.address).toBe(made.address);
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
    });

    it('NEVER RECORDS ONE ACCOUNT FOR TWO COMPANIES: A DEPLOY ALREADY RECORDED FOR ANOTHER IS REFUSED', async () => {
      const made = await createdOnTheDevice();
      await create(made);
      await openedHere('acc_2', { companyLabel: null });
      /* RED WHEN: a second company records the deploy of an account already recorded for the first. */
      expect(
        await call('/api/accounts/acc_2/creation', 'POST', { deploy: made.deploy, inserts: made.inserts })
      ).toMatchObject({
        status: 409,
        body: { nothingWasSent: true, error: expect.stringMatching(/already recorded for a company/) }
      });
      expect(await deployOf('acc_2')).toBeNull();
      expect((await accountOf('acc_2'))!.contractAddress).toBeNull();
    });

    it("REFUSES A COMPANY NOT CREATED FROM ITS FOUNDING SIGNER'S BROWSER, WHICH HAS NOTHING TO BE READ AGAINST", async () => {
      await keptNow.account(anAccount('acc_2', { companyLabel: null }));
      const made = await createdOnTheDevice();
      const r = await call('/api/accounts/acc_2/creation', 'POST', { deploy: made.deploy, inserts: made.inserts });
      expect(r).toMatchObject({ status: 409, body: { nothingWasSent: true } });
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

    it('ONE BUILT AGAIN IS RECORDED IN ITS PLACE, FOR THE SAME ACCOUNT, AND AN OLDER COPY NEVER HIDES A NEWER', async () => {
      const made = await createdOnTheDevice();
      await create(made);
      later(20);
      const again = await carriedAgain(made);
      expect(again.address).toBe(made.address);
      expect(await create(again)).toMatchObject({ status: 200, body: { account: made.address, state: 'deploy-sent' } });
      expect(await deployOf('acc_1')).toMatchObject({ deploy: again.deploy, inserts: again.inserts });
      /* RED WHEN: a copy that ends sooner takes the place of one that can still land, and the company reads as run out. */
      expect((await create(made)).status).toBe(200);
      expect((await deployOf('acc_1'))!.deploy).toBe(again.deploy);
      later(20 + 34);
      expect((await standing()).body).toMatchObject({ state: 'deploy-sent' });
      later(20 + 36);
      /* RED WHEN: a deploy no block can take any more goes on being said to be on its way. */
      expect((await standing()).body).toMatchObject({ state: 'deploy-expired' });
    });

    it('A LATER STEP THAT RAN OUT READS SO, AND A CHAIN NOT READ SAYS NOTHING', async () => {
      const made = await createdOnTheDevice();
      await create(made);
      lands(made, 1);
      later(36);
      expect((await standing()).body).toMatchObject({ state: 'finish-expired' });
      const again = await carriedAgain(made);
      await create(again);
      expect((await standing()).body).toMatchObject({ state: 'finish-owed' });
      unread = true;
      /* RED WHEN: a chain that did not answer is read as one that holds no account. */
      expect((await standing()).body).toMatchObject({ state: 'unknown' });
    });

    it("FINISHED IS JUDGED BY THE KEYS THE CHAIN HOLDS AND THE FOUNDING SEAL, NEVER BY THE CIRCUITS' NAMES", async () => {
      const made = await createdOnTheDevice();
      await create(made);
      lands(made);
      const real = chain.contract(made.address);
      if (real === null) throw new Error('the chain holds no account');
      readAs = {
        data: real.data,
        operations: () => real.operations(),
        operation: (n: string) => (n === 'sealToSeat' ? { verifierKey: keyFile('approve') } : real.operation(n))
      };
      /* RED WHEN: an account whose every circuit carries the right name, one of them with another key, reads as complete. */
      expect((await standing()).body.state).toBe('finish-owed');
      readAs = undefined;
      expect((await standing()).body.state).toBe('pay-key-owed');
    });

    it("THE FOUNDING SEAT'S SEAL, BUILT ON THE DEVICE, FINISHES THE COMPANY, AND ONLY DIGESTS ARE KEPT OF IT AFTER", async () => {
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
      lands(made);
      /* RED WHEN: a company whose every step landed reads finished before its founding seat's seal is on the chain. */
      expect((await standing()).body.state).toBe('pay-key-owed');
      chain.apply(new Uint8Array(Buffer.from(await sealing(), 'base64')));
      const fields = chain.accountLedger(made.address);
      expect([
        fields.sealingKeys.member(Buffer.from(LEAF, 'hex')),
        fields.seatWraps.member(Buffer.from(LEAF, 'hex'))
      ]).toEqual([true, true]);
      expect((await standing()).body.state).toBe('finished');
      /* RED WHEN: a finished account's deploy and later steps are still kept as bytes. */
      expect(await deployOf('acc_1')).toMatchObject({
        deploy: '',
        inserts: [],
        deployDigest: accountDeployDigest(made.deploy),
        insertDigests: made.inserts.map((i) => accountDeployDigest(i))
      });
      /* RED WHEN: a resuming device's repeat of the same finished creation is refused once only the digests are kept. */
      expect(await create(made)).toMatchObject({ status: 200, body: { account: made.address, state: 'finished' } });
      readAs = null;
      /* RED WHEN: a finished company the chain shows nothing for reads as one whose deploy is on its way. */
      expect((await standing()).body.state).toBe('unknown');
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
