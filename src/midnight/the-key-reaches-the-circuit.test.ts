/**
 * The service's governed call driven into the compiled contract, with the private state the circuit received watched from inside.
 * The private-state store here is a fixture standing in for a signer's device, never an argument for one on the server.
 */
import { join } from 'node:path';

import type { ProvableCircuitId } from '@midnight-ntwrk/compact-js/effect/Contract';
import { describe, expect, it } from 'vitest';

import type { Contract as AccountContract } from '../../contracts/managed/contract/index.js';
import { ACCOUNT_KEYS, keysOnDisk } from '../../contracts/test/keys-on-disk.js';
import { TEST_TOKEN } from '../testing/assets.js';
import { freshStore } from '../testing/fresh-store.js';
import { perContract, servedBytes, V9_HEAD } from '../testing/served-state.js';
/** The compiled artefacts: the generated contract, the keys and the ABI. */
const MANAGED = join(process.cwd(), 'contracts', 'managed');

/** The private-state base, not the key: two accounts are made below so a key that stops naming the account is seen. */
const PRIVATE_STATE_BASE = 'the-key-reaches-the-circuit';

/** The proof server, refusing, as its own class so reaching it is asserted rather than inferred from a message. */
class TheProofServerWasReached extends Error {
  constructor() {
    super('the proof server was reached, and this test has none');
  }
}

/** The chain, refusing, as a different class, so a change that submitted without proving cannot pass. */
class TheChainWasReached extends Error {
  constructor() {
    super('a submission was reached, and this test has no chain');
  }
}

/** Deterministic 32 bytes, so a failure fails the same way twice. */
const bytes32 = (seed: number): Uint8Array => {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = (seed * 31 + i * 7) % 256;
  return out;
};

/** Everything this file builds, made once per test so no test depends on the one before it. */
async function aSignersDevice(opts: { fileTheDeviceRecord?: boolean } = {}) {
  const fileTheDeviceRecord = opts.fileTheDeviceRecord ?? true;

  /* The network id is set before any coin public key is sampled or parsed: the SDK puts it in every address. */

  const ledgerApi = await import('@midnight-ntwrk/midnight-js-protocol/v9');
  const witnessModule = await import('../../contracts/src/witnesses.js');
  const CompiledContract = await import('@midnight-ntwrk/compact-js/effect/CompiledContract');
  const generated = await import('../../contracts/managed/contract/index.js');
  const { NodeZkConfigProvider } = await import('@midnight-ntwrk/midnight-js-node-zk-config-provider');
  const { createUnprovenDeployTx } = await import('@midnight-ntwrk/midnight-js-contracts');

  const { AccountService } = await import('../core/account.js');
  const { SimulatedLedger } = await import('../core/ledger.js');
  const { MidnightCommitments } = await import('./commitments.js');
  const { MidnightLedger, privateStateKey } = await import('./ledger.js');
  const { fromHex, toHex, commit, newProposalSalt } = await import('../core/crypto.js');
  const { batchDigestOf, raiseByOf } = await import('../core/proposal-filing.js');

  /* The real witnesses, the secret-key witness recording the private state it was handed, inside the contract rather than beside it. */
  const { witnesses } = witnessModule;
  const seen: { witness: string; privateState: unknown }[] = [];
  const recording: typeof witnesses = {
    ...witnesses,
    localSecretKey: (ctx) => {
      seen.push({ witness: 'localSecretKey', privateState: ctx.privateState });
      return witnesses.localSecretKey(ctx);
    }
  };
  const compiled = CompiledContract.make('ConfidentialAccount', generated.Contract).pipe(
    CompiledContract.withWitnesses(recording),
    CompiledContract.withCompiledFileAssets(MANAGED)
  );

  /* Two accounts made by the service, so the signer's material is the service's own; the second shows which record was read. */
  const maker = new AccountService(await freshStore(), new SimulatedLedger(MidnightCommitments), MidnightCommitments);
  const created = await maker.create('Northwind Ltd', [{ name: 'Ada', role: 'admin' }], 1);
  const other = await maker.create('Southwind Ltd', [{ name: 'Bruno', role: 'admin' }], 1);
  const accountId = created.account.id;
  const ada = created.secrets[0]!;
  const bruno = other.secrets[0]!;
  const foundingLeaf = created.account.signers[0]!.leafCommitment!;

  /* The account's half is immaterial here; the device's half (`secretKey`, `blinding`, `scope`) is what this fixture stands in for. */
  const recordFor = (secrets: { signingSecret: string; blinding: string; scope: string }) => ({
    secretKey: fromHex(secrets.signingSecret),
    blinding: fromHex(secrets.blinding),
    scope: fromHex(secrets.scope),
    assetBlinding: bytes32(11),
    assetId: bytes32(0),
    proposalSalt: bytes32(13),
    changeAmount: 0n,
    changeBatchDigest: bytes32(17),
    pinnedPath: null
  });
  const deviceRecord = recordFor(ada);

  /* Each account's record is filed under `privateStateKey(base, its own id)` alone. */
  const key = privateStateKey(PRIVATE_STATE_BASE, accountId);
  const otherKey = privateStateKey(PRIVATE_STATE_BASE, other.account.id);
  const filed = new Map<string, unknown>();
  if (fileTheDeviceRecord) filed.set(key, deviceRecord);
  /* The other account's record is filed second, so a key that stops naming the account hands the circuit Bruno's secret. */
  filed.set(otherKey, recordFor(bruno));

  const askedFor: string[] = [];
  /* Writes are watched as well as reads: staging a change writes to the record the SDK later reads. */
  const wrote: string[] = [];
  const signerStore = {
    get: async (k: string) => {
      askedFor.push(k);
      return filed.get(k) ?? null;
    },
    set: async (k: string, v: unknown) => {
      wrote.push(k);
      filed.set(k, v);
    },
    setContractAddress: () => undefined,
    setSigningKey: async () => undefined
  };

  const walletProvider = {
    supportedEras: ['v9'] as const,
    getCoinPublicKey: () => ledgerApi.sampleCoinPublicKey(),
    getEncryptionPublicKey: () => ledgerApi.sampleEncryptionPublicKey(),
    balanceTx: async () => {
      throw new Error('a wallet was asked to balance and this test has none');
    }
  };
  const zkConfigProvider = new NodeZkConfigProvider<ProvableCircuitId<AccountContract>>(MANAGED);
  const { transactionSettingsFor } = await import('./providers.js');
  const config = transactionSettingsFor('undeployed');

  /* A real deployed state from the SDK's unproven deploy, with every compiled verifier key; nothing submitted or proved. */
  const unprovenDeploy = await createUnprovenDeployTx(
    { zkConfigProvider, walletProvider, config },
    {
      compiledContract: compiled,
      args: [fromHex(foundingLeaf), new Uint8Array(32).fill(0x4c)],
      signingKey: ledgerApi.sampleSigningKey(),
      initialPrivateState: deviceRecord
    }
  );
  const deployedBytes: Uint8Array = unprovenDeploy.public.initialContractState.serialize();
  const address = String(ledgerApi.sampleContractAddress());
  /* The constructor's own pass is not what this file watches. */
  seen.length = 0;
  askedFor.length = 0;

  const providers = {
    config,
    zkConfigProvider,
    privateStateProvider: perContract(signerStore),
    walletProvider,
    proofProvider: {
      supportedEras: ['v9'] as const,
      proveTx: async () => {
        throw new TheProofServerWasReached();
      }
    },
    midnightProvider: {
      supportedEras: ['v9'] as const,
      submitTx: async () => {
        throw new TheChainWasReached();
      }
    },
    publicDataProvider: {
      queryLatestProtocolVersion: async () => V9_HEAD,
      queryContractState: async () => servedBytes(deployedBytes),
      queryZSwapAndContractState: async () => servedBytes(deployedBytes),
      queryBlock: async () => ({ hash: '00'.repeat(32) })
    }
  };

  const midnight = new MidnightLedger(
    {
      indexerUrl: 'http://indexer.invalid',
      indexerWsUrl: 'ws://indexer.invalid',
      proverUrl: 'http://prover.invalid',
      nodeUrl: 'http://node.invalid',
      zkConfigPath: MANAGED,
      networkId: 'undeployed',
      privateStateId: PRIVATE_STATE_BASE
    },
    /* A sponsor that refuses every spending door by name, so a door made reachable says which. */
    {
      addFeeAndFinalise: () => {
        throw new Error('a fee payer was reached and this test has none');
      },
      submit: () => {
        throw new Error('a submission was reached and this test has none');
      },
      release: () => {
        throw new Error('a release was reached and this test has none');
      },
      payingFor: () => undefined,
      capacity: async () => ({ dust: 0n, night: 0n })
    },
    { put: async () => undefined, get: async () => null },
    async () => address,
    async () => providers,
    compiled
  );

  /** Raises a round through the ledger's own door, as a seated signer's device does. */
  const entries = [
    {
      id: 'e1',
      kind: 'transfer' as const,
      asset: TEST_TOKEN,
      amount: 10_00n,
      counterparty: 'a supplier',
      memo: '',
      at: ''
    }
  ];
  const raiseARound = () =>
    midnight.propose(
      accountId,
      commit('one salary', ''),
      { asset: TEST_TOKEN, amount: 10_00n, batchDigest: batchDigestOf(entries), salt: newProposalSalt() },
      { signerId: ada.signerId, leaf: foundingLeaf },
      MidnightCommitments.noVault(),
      BigInt(raiseByOf(new Date().toISOString()))
    );

  /** Sweeps a run whose window has closed. The permissionless one. */
  const sweepAnExpiredRun = () =>
    midnight.closeExpiredRun(accountId, '11'.repeat(32), { signerId: ada.signerId, leaf: foundingLeaf });

  return {
    accountId,
    ada,
    bruno,
    key,
    otherKey,
    seen,
    askedFor,
    wrote,
    midnight,
    raiseARound,
    sweepAnExpiredRun,
    toHex,
    address
  };
}

/** The field a named witness read, as hex, or a sentence saying it was never reached, reached with nothing, or with another. */
const fieldSeenBy = (
  seen: { witness: string; privateState: unknown }[],
  witness: string,
  field: 'secretKey' | 'blinding' | 'scope',
  toHex: (b: Uint8Array) => string
): string => {
  const entry = seen.find((s) => s.witness === witness);
  if (!entry) return `the witness ${witness} was never reached`;
  if (entry.privateState == null) return 'the circuit was handed no private state';
  const state = entry.privateState;
  const value: unknown = typeof state === 'object' ? Reflect.get(state, field) : undefined;
  if (!(value instanceof Uint8Array)) return `the private state carried no ${field}`;
  return toHex(value);
};

/** What the circuit runtime says, unwrapped enough to read. */
const because = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
    return 'it did not fail at all';
  } catch (e) {
    return String(typeof e === 'object' && e !== null && 'message' in e ? (e.message ?? e) : e);
  }
};

/*
 * These tests need verifier keys an ordinary compile does not build; `artifact-freshness.test.ts` lists this file as gated.
 * `keysOnDisk` finds them from its own location, not the working directory, so a run started elsewhere cannot skip silently.
 */
const KEYS = keysOnDisk([ACCOUNT_KEYS]);
const KEYS_ON_DISK = KEYS.ok;
if (!KEYS_ON_DISK) {
  console.log(
    '  NOT CHECKED HERE: the verifier keys a governed call is built against are not on disk as this build' +
      ' compiled them, so the assertions that drive one into the compiled contract did not run: ' +
      KEYS.why
  );
}

describe.skipIf(!KEYS_ON_DISK)(
  'a governed call carries the private state key the product computed for it [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    /** RED WHEN: `connect`, `buildCall` or `prepare` drops the private-state key, or `privateStateKey` stops suffixing the account. */
    it('hands the compiled contract the secret key the service minted for that signer', async () => {
      const d = await aSignersDevice();
      await d.raiseARound().catch(() => undefined);

      expect(fieldSeenBy(d.seen, 'localSecretKey', 'secretKey', d.toHex)).toBe(d.ada.signingSecret);
    }, 300_000);

    /** RED WHEN: the private-state key is removed at either site, and execution stops inside `localSecretKey`. */
    it('runs the whole circuit and stops at the proof server', async () => {
      const d = await aSignersDevice();
      await expect(d.raiseARound()).rejects.toMatchObject({
        method: 'proveTx',
        cause: { message: expect.stringMatching(/the proof server was reached/) }
      });
    }, 300_000);

    /** RED WHEN: `prepare` files under the bare base, the key is not passed, or the key stops naming the account. */
    it('is asked for by the SDK under the account-suffixed key, not the bare base', async () => {
      const d = await aSignersDevice();
      await d.raiseARound().catch(() => undefined);

      expect(d.wrote).toEqual([d.key]);
      expect(d.askedFor).toEqual([d.key, d.key]);
      expect(d.key.endsWith(`:${d.accountId}`)).toBe(true);
    }, 300_000);

    /** RED WHEN: `connect` stops passing the key on, and the refusal names no private state id. */
    it('refuses by naming the private state id when the device holds no record', async () => {
      const d = await aSignersDevice({ fileTheDeviceRecord: false });
      await expect(d.midnight['buildCall'](d.address, 'approve', [new Uint8Array(32)], d.key)).rejects.toThrow(
        new RegExp(`No private state found at private state ID '${d.key}'`)
      );
    }, 300_000);
  }
);

describe.skipIf(!KEYS_ON_DISK)(
  'the sweep of an expired run is not given a private state it does not read [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    /** RED WHEN: `prepare` gives `closeExpiredRun` a private-state key, and the SDK refuses before the contract is reached. */
    it('reaches the contract from a device that holds no record at all', async () => {
      const d = await aSignersDevice({ fileTheDeviceRecord: false });

      expect(await because(() => d.sweepAnExpiredRun())).toMatch(/there is no open proposal with that id/);
    }, 300_000);

    /** RED WHEN: `prepare` gives `closeExpiredRun` a key, and the store is asked for a record the circuit never reads. */
    it('does not ask the store for a record even where one is filed', async () => {
      const d = await aSignersDevice();

      await d.sweepAnExpiredRun().catch(() => undefined);
      expect(d.askedFor).toEqual([]);
    }, 300_000);
  }
);
