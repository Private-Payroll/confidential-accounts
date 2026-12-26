/** A public deposit is proved for real on the device, through the worker the page starts, on one thread and on two; the
 * served keys are checked against this build's digests and nothing is sent anywhere. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { Worker as ThreadWorker } from 'node:worker_threads';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import * as contracts from '@midnightntwrk/midnight-js-contracts';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import * as midnightTypes from '@midnightntwrk/midnight-js-types';
import { createLedger9ProofProvider, LedgerTransaction } from '@midnightntwrk/midnight-js-types';
import express from 'express';
import { IDBFactory } from 'fake-indexeddb';
import { keysOnDisk, provingKeysHere } from 'vaults-contracts/test/keys-on-disk';
import * as vaultModule from 'vaults-contracts/vault';
import { contractCallsOf } from 'vaults-core/midnight/contract-call-built.js';
import { accountModuleFor } from 'vaults-core/midnight/contract-modules.js';
import { transactionSettingsFor } from 'vaults-core/midnight/providers.js';
import { fileKeyMaterialSource, wasmProofProvider } from 'vaults-core/midnight/wasm-proving.js';
import { aVaultStartedAs } from 'vaults-core/testing/a-vault-started-here.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { publishedByMidnight } from '../../../src/server/proving-parameters.js';
import { vaultArtefactPlaces, vaultArtefactRoutes } from '../../../src/server/vault-artefacts.js';
import { whyNotTheDepositBuilt } from './deposit-as-built.js';
import {
  buildPublicDeposit,
  readTransaction,
  type VaultBuilderDeps,
  whyNotOnlyThisPublicDeposit
} from './vault-builder.js';
import { buildVaultBornHeld } from './vault-creation-built.js';
import { type ProofWorkerLike, provingOnWorkers } from './vault-proof-workers.js';
import type { VaultAsk } from './vault-worker-client.js';
import { startVaultWorker } from './vault-worker-entry.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const PLACES = vaultArtefactPlaces(ROOT);
const CIRCUIT = 'depositUnshielded';
const PARAMETERS = 'bls_midnight_2p9';
const NET = 'undeployed';
const TOKEN = 'ab'.repeat(32);
const AMOUNT = 40n;
const ACCOUNT = 'c0'.repeat(32);

const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const placeOf = (file: string): string => join(PLACES.compiled, file);
const FILES = {
  prover: `keys/${CIRCUIT}.prover`,
  verifier: `keys/${CIRCUIT}.verifier`,
  ir: `zkir/${CIRCUIT}.bzkir`
} as const;

const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK)
  console.log(`  NOT CHECKED HERE: a public deposit was not proved on the device, because ${keysOnDisk().why}`);

/** What a keyed run lacks to prove for real, or null: the files the one circuit needs and its parameters as published. */
const missingHere = (): string | null => {
  for (const file of Object.values(FILES)) if (!existsSync(placeOf(file))) return `${placeOf(file)} is missing`;
  const params = join(PLACES.params, PARAMETERS);
  if (!existsSync(params)) return `${params} is missing`;
  if (sha256(readFileSync(params)) !== publishedByMidnight(PARAMETERS))
    return `${params} is not the file Midnight publishes`;
  return null;
};

/** What a proof thread tells the page, as the page's own proving code hears it. */
type ToldByAThread = ProofWorkerLike['addEventListener'] extends {
  (type: 'message', listener: infer Heard): void;
  (type: 'error', listener: never): void;
}
  ? Heard
  : never;

/** The same thread the page spawns, run as a node thread. It counts what it was built for and what it was told. */
const threads: { readonly told: { op?: string }[] }[] = [];
class ThreadOnNode implements ProofWorkerLike {
  private readonly worker: ThreadWorker;
  readonly told: { op?: string }[] = [];
  constructor(_url: unknown, _options?: unknown) {
    threads.push(this);
    const entry = JSON.stringify(`file://${join(ROOT, 'packages/web-shared/src/vault-proof-worker-entry.ts')}`);
    // A worker scope over the thread's own global, `crypto` set on it because the prover reads randomness there; the
    // entry is TypeScript, so the thread registers the repository's TypeScript loader before importing it.
    this.worker = new ThreadWorker(
      `const { parentPort } = require('node:worker_threads');
require(require.resolve('tsx/esm/api', { paths: [${JSON.stringify(ROOT)}] })).register();
globalThis.self = Object.create(globalThis, { crypto: { value: globalThis.crypto },
  postMessage: { value: (m) => parentPort.postMessage(m) },
  addEventListener: { value: (type, l) => { parentPort.on('message', (data) => l({ data })); } } });
import(${entry});`,
      { eval: true }
    );
  }
  postMessage(message: { op?: string }): void {
    this.told.push(message);
    this.worker.postMessage(message);
  }
  addEventListener(
    ...[type, listener]: ['message', ToldByAThread] | ['error', (event: { message?: string }) => void]
  ): void {
    if (type === 'message')
      this.worker.on('message', (data: Parameters<ToldByAThread>[0]['data']) => listener({ data }));
    else this.worker.on('error', (e: Error) => listener({ message: e.message }));
  }
  terminate(): void {
    void this.worker.terminate();
  }
}

type Posted = {
  id?: number;
  ok?: boolean;
  kind?: string;
  state?: string;
  tx?: string;
  error?: string;
  name?: string;
  ask?: string;
};

describe.skipIf(!KEYS_ON_DISK)(
  'A PUBLIC DEPOSIT IS PROVED FOR REAL ON THE DEVICE [needs contracts/managed-vault/keys and the bls_midnight_2p9 public parameter file; `npm run compact` then `npm run compact:vault -- --full` build the keys, `npm run fetch:parameters` fetches the file]',
  () => {
    beforeAll(() => {
      const missing = missingHere();
      if (missing !== null) throw new Error(`a public deposit cannot be proved on the device: ${missing}`);
    });
    const zk = new NodeZkConfigProvider(PLACES.compiled);
    const compiled = CompiledContract.make('Vault', vaultModule.Contract).pipe(
      CompiledContract.withWitnesses({
        noteToSpend: () => {
          throw new Error('a deposit spends no note');
        },
        nonceSecret: () => {
          throw new Error('a deposit spends no note');
        }
      })
    );
    const baseDeps = () =>
      ({
        ledger: L,
        runtimeState: runtime.ContractState,
        compiled,
        zkConfig: zk,
        network: NET,
        contracts: contractCallsOf({
          contracts,
          types: midnightTypes,
          ledger: L,
          ContractState: runtime.ContractState,
          settingsFor: transactionSettingsFor,
          accountModuleFor
        })
      }) satisfies Omit<VaultBuilderDeps, 'prove'>;
    const parameters = L.LedgerParameters.initialParameters().serialize();

    let vault: string;
    let deployTx: L.Transaction<L.SignatureEnabled, L.PreProof, L.PreBinding>;
    let startedState: Uint8Array;
    let server: Server;
    let port: number;
    let served: string[] = [];
    let tamper: ((path: string) => Uint8Array | null) | null = null;

    beforeAll(async () => {
      const HOLDERS = { committee: [L.signatureVerifyingKey(L.sampleSigningKey('schnorr'))], threshold: 1 };
      const built = await buildVaultBornHeld(
        { ...baseDeps(), prove: async (tx) => tx },
        { account: ACCOUNT, holders: HOLDERS }
      );
      vault = built.address;
      deployTx = L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', built.proven);
      const held = vaultModule.pureCircuits.secretCommitmentOf(
        Buffer.from(vault, 'hex'),
        Buffer.from('51'.repeat(31) + '00', 'hex')
      );
      const deploy = [...(deployTx.intents?.values() ?? [])][0]?.actions[0];
      if (!(deploy instanceof L.ContractDeploy)) throw new Error('the vault deploy carries no deploy');
      startedState = await aVaultStartedAs(deploy.initialState.serialize(), held);

      const app = express();
      app.use((req, res, nxt) => {
        served.push(req.path);
        const altered = tamper?.(req.path) ?? null;
        if (altered === null) {
          nxt();
          return;
        }
        res.type('application/octet-stream').send(Buffer.from(altered));
      });
      app.use(vaultArtefactRoutes(PLACES));
      server = await new Promise<Server>((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      const address = server.address();
      if (address === null || typeof address === 'string') throw new Error('the artefact server listens on no port');
      port = address.port;
    }, 60_000);
    afterAll(async () => {
      await new Promise((r) => server.close(r));
    });

    const flipped =
      (file: string, at: number) =>
      (path: string): Uint8Array | null => {
        if (path !== `/artefacts/vault/${file}`) return null;
        const bytes = Uint8Array.from(readFileSync(placeOf(file)));
        bytes[at] = bytes[at]! ^ 1;
        return bytes;
      };

    /** One public-deposit ask to the worker's own entry, on this device's scope. Resolves with everything the page was sent. */
    const ask = async (how: { threads: boolean; state?: Uint8Array }) => {
      const posted: Posted[] = [];
      const idb = new IDBFactory();
      let listener: ((e: { readonly data: VaultAsk }) => void) | undefined;
      const scope = {
        indexedDB: idb,
        crypto: globalThis.crypto,
        console,
        navigator: { hardwareConcurrency: 2 },
        fetch: (url: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${url}`, init),
        postMessage: (m: Posted) => {
          posted.push(m);
        },
        addEventListener: (_type: 'message', l: (e: { readonly data: VaultAsk }) => void) => {
          listener = l;
        },
        ...(how.threads ? { Worker: ThreadOnNode } : {})
      };
      threads.length = 0;
      served = [];
      if (how.threads) vi.stubGlobal('Worker', ThreadOnNode);
      try {
        startVaultWorker(scope);
        listener!({
          data: {
            id: 1,
            network: NET,
            ask: 'public-deposit',
            vault,
            token: TOKEN,
            amount: String(AMOUNT),
            state: Buffer.from(how.state ?? startedState).toString('base64'),
            parameters: Buffer.from(parameters).toString('base64')
          }
        });
        const deadline = Date.now() + 90_000;
        while (!posted.some((p) => p.id === 1 && p.ok !== undefined) && Date.now() < deadline)
          await new Promise((r) => setTimeout(r, 25));
      } finally {
        vi.unstubAllGlobals();
      }
      const answer = posted.find((p) => p.id === 1 && p.ok !== undefined);
      return { posted, answer, served: [...new Set(served)].sort(), idb, threads: [...threads] };
    };

    const filedIn = (idb: IDBFactory): Promise<string[]> =>
      new Promise((resolve, reject) => {
        const open = idb.open('confidential-accounts-artefacts', 1);
        open.onupgradeneeded = () => {
          if (!open.result.objectStoreNames.contains('artefacts')) open.result.createObjectStore('artefacts');
        };
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const keys = db.transaction('artefacts', 'readonly').objectStore('artefacts').getAllKeys();
          keys.onsuccess = () => {
            db.close();
            resolve(keys.result.map(String).sort());
          };
          keys.onerror = () => reject(keys.error);
        };
      });

    type Proved = L.Transaction<L.SignatureEnabled, L.Proof, L.PreBinding>;
    const provedFrom = (bytes: Uint8Array): Proved =>
      L.Transaction.deserialize<L.SignatureEnabled, L.Proof, L.PreBinding>('signature', 'proof', 'pre-binding', bytes);
    const proven = (b64: string | undefined): Proved => provedFrom(Buffer.from(b64!, 'base64'));
    const actionsOf = (tx: Proved) => [...(tx.intents?.values() ?? [])].flatMap((i) => i.actions);
    const firstCallOf = (tx: Proved): L.ContractCall<L.Proof> => {
      const call = actionsOf(tx)[0];
      if (!(call instanceof L.ContractCall)) throw new Error('the transaction opens with no contract call');
      return call;
    };
    const proofBytesOf = (tx: Proved): Uint8Array => firstCallOf(tx).proof.serialize();

    /** What a proved public deposit must be: one call to the vault's public deposit, a real proof, no offer, the token and amount asked. */
    const expectAPublicDeposit = (b64: string | undefined) => {
      const tx = proven(b64);
      const calls = actionsOf(tx);
      expect(tx.intents?.size, 'one intent').toBe(1);
      expect(calls, 'one call').toHaveLength(1);
      const call = firstCallOf(tx);
      const entry = call.entryPoint;
      expect(entry instanceof Uint8Array ? new TextDecoder().decode(entry) : entry).toBe(CIRCUIT);
      expect(call.address.toLowerCase()).toBe(vault);
      expect(tx.guaranteedOffer, 'no private money moves').toBeUndefined();
      expect(tx.fallibleOffer, 'no private money moves').toBeUndefined();
      for (const intent of tx.intents?.values() ?? []) {
        expect(intent.dustActions, "the page's deposit carries no fee proof of its own").toBeUndefined();
        expect(intent.guaranteedUnshieldedOffer, "the page's deposit moves no public money of its own").toBeUndefined();
      }
      expect(proofBytesOf(tx).length, 'a proof is there').toBeGreaterThan(1000);
      expect(whyNotOnlyThisPublicDeposit(tx.eraseProofs(), { vault, token: TOKEN, amount: AMOUNT })).toBeNull();
      /* RED WHEN: the page's reader of a proved deposit, or its check of what the wallet hands back, refuses the real deposit it built. */
      const read = readTransaction({ ledger: L }, Buffer.from(b64!, 'base64'));
      expect(read?.publicTakes, 'the real deposit takes in the token and amount').toEqual([
        { address: vault, entryPoint: CIRCUIT, colour: TOKEN.toLowerCase(), amount: AMOUNT.toString() }
      ]);
      expect(whyNotTheDepositBuilt(read, read, { vault, token: TOKEN, amount: AMOUNT })).toBeNull();
      expect(whyNotTheDepositBuilt(read, read, { vault, token: TOKEN, amount: AMOUNT + 1n })).toMatch(
        /exactly this token and amount/
      );
      return tx;
    };

    const SERVED_FOR_THE_DEPOSIT = [
      `/artefacts/vault/${FILES.ir}`,
      `/artefacts/vault/${FILES.prover}`,
      `/artefacts/vault/${FILES.verifier}`,
      `/artefacts/vault/params/${PARAMETERS}`
    ].sort();

    /** The deposit's three files and its parameters, each kept under the digest this build knows it by. */
    const expectKeptUnderThisBuildsDigests = async (idb: IDBFactory) => {
      const vk = vaultModule.expectedVk[CIRCUIT];
      if (vk === undefined) throw new Error(`this build carries no digest for ${CIRCUIT}`);
      const kept = await filedIn(idb);
      expect(
        kept,
        "RED WHEN: the device keeps a file under a name that does not bind it to this build's digest"
      ).toEqual(
        [
          `artefact:ir:${CIRCUIT}?vk=${vk}&sha256=${sha256(readFileSync(placeOf(FILES.ir)))}`,
          `artefact:params:${PARAMETERS}?sha256=${publishedByMidnight(PARAMETERS)}`,
          `artefact:prover:${CIRCUIT}?vk=${vk}&sha256=${sha256(readFileSync(placeOf(FILES.prover)))}`,
          `artefact:verifier:${CIRCUIT}?vk=${vk}&sha256=${sha256(readFileSync(placeOf(FILES.verifier)))}`
        ].sort()
      );
    };

    const wordsAround = (posted: Posted[]) => {
      const start = posted.findIndex((p) => p.kind === 'vault-proof' && p.state === 'started');
      const end = posted.findIndex((p) => p.kind === 'vault-proof' && p.state === 'ended');
      return {
        start,
        end,
        busyWithin: posted.filter((p, i) => p.kind === 'vault-worker-busy' && i > start && i < end).length
      };
    };

    it("a public deposit is proved for real on this device's own thread, from the files the service serves", async () => {
      const run = await ask({ threads: false });
      expect(run.answer?.ok, run.answer?.error).toBe(true);
      expectAPublicDeposit(run.answer?.tx);
      expect(run.served, 'RED WHEN: the deposit starts needing a key or circuit other than its own').toEqual(
        SERVED_FOR_THE_DEPOSIT
      );
      await expectKeptUnderThisBuildsDigests(run.idb);
      const { start, end } = wordsAround(run.posted);
      const answered = run.posted.findIndex((p) => p.id === 1 && p.ok !== undefined);
      expect(start, 'RED WHEN: the page is not told a proof began').toBeGreaterThanOrEqual(0);
      expect(end, 'RED WHEN: the page is not told a proof ended').toBeGreaterThan(start);
      expect(answered).toBeGreaterThan(end);
      expect(run.threads, 'one thread means no worker thread was made').toHaveLength(0);
    }, 120_000);

    it('a public deposit is proved for real on a second thread, whose key fetches the page is told of', async () => {
      const run = await ask({ threads: true });
      expect(run.answer?.ok, run.answer?.error).toBe(true);
      expectAPublicDeposit(run.answer?.tx);
      expect(run.served, 'RED WHEN: the deposit starts needing a key or circuit other than its own').toEqual(
        SERVED_FOR_THE_DEPOSIT
      );
      await expectKeptUnderThisBuildsDigests(run.idb);
      expect(run.threads, "RED WHEN: the proof falls back to the page's own thread without saying so").toHaveLength(1);
      expect(
        run.threads[0]!.told.map((m) => m.op),
        'the thread was told to prove'
      ).toContain('prove');
      expect(
        wordsAround(run.posted).busyWithin,
        "RED WHEN: the thread's key and parameter fetches are not told to the page while it proves"
      ).toBeGreaterThanOrEqual(2);
    }, 120_000);

    /** The one deposit, unproven, as bytes, so each prover is handed its own copy of the same transaction. */
    const unprovenDeposit = async (state: Uint8Array = startedState): Promise<Uint8Array> => {
      let bytes: Uint8Array | undefined;
      await buildPublicDeposit(
        {
          ...baseDeps(),
          prove: async (tx) => {
            bytes = tx.serialize();
            return { serialize: () => new Uint8Array(1) };
          }
        },
        { vault, token: TOKEN, amount: AMOUNT, state, parameters }
      );
      return bytes!;
    };
    const fresh = (bytes: Uint8Array) =>
      L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
        'signature',
        'pre-proof',
        'pre-binding',
        bytes
      );
    /* A proof provider takes the sealed handle of an unproven transaction and answers the sealed handle of the proven one. */
    const sealed = (bytes: Uint8Array) => LedgerTransaction.seal('v9', 'Unproven', fresh(bytes));
    const opened = (handle: LedgerTransaction<'Unbound'>) => handle.deserialize({ v9: L.Transaction });
    const material = () => fileKeyMaterialSource(PLACES.compiled, PLACES.params);
    const spawnNodeThread = (): ProofWorkerLike => new ThreadOnNode(undefined);

    it('the same unproven deposit proves to the same transaction on one thread and on two', async () => {
      const unproven = await unprovenDeposit();
      const erased = Buffer.from(fresh(unproven).eraseProofs().serialize());
      const source = await material();
      const oneThread = opened(await (await wasmProofProvider(source)).proveTx(sealed(unproven)));
      const provider = provingOnWorkers(source, spawnNodeThread);
      const twoThreads = opened(await createLedger9ProofProvider(provider).proveTx(sealed(unproven)));
      provider.stop();
      for (const [how, tx] of [
        ['one thread', oneThread],
        ['two threads', twoThreads]
      ] as const) {
        const again = provedFrom(tx.serialize());
        expect(
          Buffer.from(again.eraseProofs().serialize()).equals(erased),
          `RED WHEN: ${how} proves a different transaction from the one it was handed`
        ).toBe(true);
      }
      const [a, b] = [proofBytesOf(oneThread), proofBytesOf(twoThreads)];
      expect(a.length, 'RED WHEN: the two paths make proofs of different shapes').toBe(b.length);
      expect(
        Buffer.from(a).equals(Buffer.from(b)),
        'RED WHEN: the second thread hands back a proof it did not make'
      ).toBe(false);
    }, 120_000);

    it("the prover refuses a proof made against another circuit's verifier key, or a verifier key altered at its byte 600", async () => {
      const unproven = await unprovenDeposit();
      const real = await material();
      const withVerifier = async (bytes: (honest: Uint8Array) => Uint8Array) => {
        const provider = await wasmProofProvider({
          getParams: (k) => real.getParams(k),
          lookupKey: async (location) => {
            const m = (await real.lookupKey(location))!;
            return { ...m, verifierKey: bytes(m.verifierKey) };
          }
        });
        return opened(await provider.proveTx(sealed(unproven)));
      };
      const other = (circuit: string) => Uint8Array.from(readFileSync(placeOf(`keys/${circuit}.verifier`)));
      const honest = await withVerifier((v) => v);
      expect(proofBytesOf(honest).length, "the honest key proves, so a refusal below is the key's").toBeGreaterThan(
        1000
      );
      /* `retire` is proved at the deposit's own size (k=9), so the one parameter file this test fetches serves both
       * and what refuses is the proof against the key, not a missing file. */
      await expect(
        withVerifier(() => other('retire')),
        'RED WHEN: the prover stops checking its proof against the verifier key it is handed'
      ).rejects.toThrow(/Invalid proof/);
      await expect(
        withVerifier((v) => {
          const c = Uint8Array.from(v);
          c[600] = c[600]! ^ 1;
          return c;
        }),
        'RED WHEN: a verifier key altered by one byte is used'
      ).rejects.toThrow(/problem reading the verifier key/);
    }, 120_000);

    it("the ledger's well-formedness check accepts a deposit whose proof was altered, so it is no check of the proof", async () => {
      const run = await ask({ threads: false });
      expect(run.answer?.ok, run.answer?.error).toBe(true);
      const strictness = new L.WellFormedStrictness();
      strictness.enforceBalancing = false;
      strictness.verifyContractProofs = true;
      strictness.verifyNativeProofs = true;
      strictness.verifySignatures = false;
      const ledger0 = new L.LedgerState(NET, new L.ZswapChainState());
      const [ledger] = ledger0.apply(
        deployTx.wellFormed(ledger0, strictness, new Date()),
        new L.TransactionContext(ledger0, {
          secondsSinceEpoch: BigInt(Math.floor(Date.now() / 1000)),
          secondsSinceEpochErr: 0,
          parentBlockHash: '00'.repeat(32),
          lastBlockTime: 0n
        })
      );
      const bytes = Buffer.from(run.answer!.tx!, 'base64');
      const checks = (b: Uint8Array) => provedFrom(b).wellFormed(ledger, strictness, new Date());
      expect(() => checks(bytes), 'the honest deposit is well formed against its deployed vault').not.toThrow();
      const proof = proofBytesOf(proven(run.answer!.tx));
      const piece = (from: number) => bytes.indexOf(Buffer.from(proof.subarray(from, from + 32)));
      const places = [
        Math.floor(proof.length / 4),
        Math.floor(proof.length / 2),
        Math.floor((proof.length * 3) / 4)
      ].map((from) => piece(from) + 8);
      expect(
        places.every((at) => at >= 8),
        "the proof is inside the transaction's bytes"
      ).toBe(true);
      for (const at of places) {
        const altered = Uint8Array.from(bytes);
        altered[at] = altered[at]! ^ 1;
        expect(
          () => checks(altered),
          'RED WHEN: the installed ledger starts verifying contract proofs, so the claims made of it here must be read again'
        ).not.toThrow();
      }
    }, 120_000);

    describe('a key the service alters by one byte is refused by name, on both threads, and nothing of it is kept', () => {
      const kinds = [
        ['prover', FILES.prover, 70_000],
        ['verifier', FILES.verifier, 600],
        ['ir', FILES.ir, 250]
      ] as const;
      for (const onThreads of [false, true]) {
        for (const [kind, file, at] of kinds) {
          it(`${onThreads ? 'a second thread' : "the page's thread"} refuses a ${kind} the service altered, for the public deposit`, async () => {
            tamper = flipped(file, at);
            try {
              const run = await ask({ threads: onThreads });
              expect(run.answer?.ok, 'RED WHEN: the device proves with a file the service altered').toBe(false);
              expect(
                run.answer?.error,
                "RED WHEN: the refusal does not say the service sent a file that is not this app's"
              ).toMatch(
                /The service sent an? (proving key|verifying key|circuit) for the depositUnshielded circuit of the vault that is not this app's, so it was neither used nor kept, and no proof was made/
              );
              expect(
                { name: run.answer?.name, kind: run.answer?.kind },
                "RED WHEN: the page is not told by name that the service sent a file that is not this app's"
              ).toEqual({ name: 'ProvingMaterialRefused', kind: 'other-bytes-served' });
              const kept = await filedIn(run.idb);
              expect(
                kept.filter((k) => k.startsWith(`artefact:${kind}:${CIRCUIT}`)),
                'RED WHEN: a file the service altered is kept for the next proof'
              ).toEqual([]);
              expect(run.posted.some((p) => p.id === 1 && p.ok === true)).toBe(false);
              if (onThreads && kind !== 'verifier') {
                expect(run.threads, 'the refusal came from a proof on the second thread').toHaveLength(1);
              }
            } finally {
              tamper = null;
            }
          }, 120_000);
        }
      }
    });

    describe("a vault whose deposit circuit is not this build's is refused before anything is fetched for the proof", () => {
      const otherCircuit = async () => {
        const state = L.ContractState.deserialize(startedState);
        const operation = new L.ContractOperation();
        operation.verifierKey = Uint8Array.from(readFileSync(placeOf('keys/payoutUnshielded.verifier')));
        state.setOperation(CIRCUIT, operation);
        return state.serialize();
      };
      for (const onThreads of [false, true]) {
        it(`${onThreads ? 'a second thread' : "the page's thread"} refuses a vault whose deposit circuit is not this build's`, async () => {
          const run = await ask({ threads: onThreads, state: await otherCircuit() });
          expect(run.answer?.ok, "RED WHEN: a deposit is proved for a vault whose circuit is not this build's").toBe(
            false
          );
          expect(
            run.answer?.error,
            "RED WHEN: the refusal does not say the vault's circuit is not the one this app proves"
          ).toMatch(
            /The depositUnshielded circuit this proof was asked for, for the vault, is not the one this app proves, so no proof was made/
          );
          expect(
            { name: run.answer?.name, kind: run.answer?.kind },
            "RED WHEN: the page is not told by name that the vault holds a circuit that is not this build's"
          ).toEqual({ name: 'ProvingMaterialRefused', kind: 'not-this-builds-circuit' });
          expect(run.served, "RED WHEN: anything is fetched for a vault whose circuit is not this build's").toEqual([]);
          expect(run.threads.flatMap((t) => t.told.map((m) => m.op))).not.toContain('prove');
        }, 120_000);
      }
    });
  }
);
