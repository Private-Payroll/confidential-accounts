/**
 * The signer's own secret, taken from a keyring and driven into the compiled contract, with what reached the device's store read back.
 * The record is composed when the circuit asks, from material held only in memory and an account half a store keeps.
 */
import { join } from 'node:path';

import { canonicalContractAddress } from '@midnight-ntwrk/compact-runtime';
import type { ProvableCircuitId } from '@midnightntwrk/compact-js/effect/Contract';
import {
  type AccountHalfStore,
  derivedPrivateState,
  SignerMaterialHeldInMemory,
  type StorableHalf
} from 'vaults-web-shared/private-state.js';
import { describe, expect, it } from 'vitest';

import type { Contract as AccountContract } from '../../contracts/managed/contract/index.js';
import { ACCOUNT_KEYS, keysOnDisk } from '../../contracts/test/keys-on-disk.js';
import { TEST_TOKEN } from '../testing/assets.js';
import { freshStore } from '../testing/fresh-store.js';
import { servedBytes, V9_HEAD } from '../testing/served-state.js';
import { neverPersistedFieldsIn } from './what-a-device-may-persist.js';
/** The compiled artefacts: the generated contract, the keys and the ABI. */
const MANAGED = join(process.cwd(), 'contracts', 'managed');

const PRIVATE_STATE_BASE = 'the-secret-comes-from-the-keyring';

class TheProofServerWasReached extends Error {
  constructor() {
    super('the proof server was reached, and this test has none');
  }
}
class TheChainWasReached extends Error {
  constructor() {
    super('a submission was reached, and this test has no chain');
  }
}

const bytes32 = (seed: number): Uint8Array => {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = (seed * 31 + i * 7) % 256;
  return out;
};

/** Everything this file builds, once per case; without `stageTheAccountHalf` the device holds only its keyring material. */
async function aDeviceWithAKeyring(opts: { stageTheAccountHalf?: boolean } = {}) {
  const stageTheAccountHalf = opts.stageTheAccountHalf ?? true;

  const ledgerApi = await import('@midnightntwrk/midnight-js-protocol/v9');
  const witnessModule = await import('../../contracts/src/witnesses.js');
  const CompiledContract = await import('@midnightntwrk/compact-js/effect/CompiledContract');
  const generated = await import('../../contracts/managed/contract/index.js');
  const { NodeZkConfigProvider } = await import('@midnightntwrk/midnight-js-node-zk-config-provider');
  const { createUnprovenDeployTx } = await import('@midnightntwrk/midnight-js-contracts');

  const { AccountService } = await import('../core/account.js');
  const { SimulatedLedger } = await import('../core/ledger.js');
  const { MidnightCommitments } = await import('./commitments.js');
  const { MidnightLedger, privateStateKey } = await import('./ledger.js');
  const { fromHex, toHex, commit, newProposalSalt } = await import('../core/crypto.js');
  const { batchDigestOf, raiseByOf } = await import('../core/proposal-filing.js');

  /* The real witnesses, the secret-key witness recording the record it was handed, inside the contract rather than above it. */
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

  const maker = new AccountService(await freshStore(), new SimulatedLedger(MidnightCommitments), MidnightCommitments);
  const created = await maker.create('Northwind Ltd', [{ name: 'Ada', role: 'admin' }], 1);
  const accountId = created.account.id;
  /* The keyring entry the service minted for Ada, not a fixture: inventing any of the three would assert against itself. */
  const ada = created.secrets[0]!;
  const keyringEntry = {
    signingSecret: ada.signingSecret,
    blinding: ada.blinding,
    scope: ada.scope
  };
  const foundingLeaf = created.account.signers[0]!.leafCommitment!;

  const key = privateStateKey(PRIVATE_STATE_BASE, accountId);

  const held = new SignerMaterialHeldInMemory();
  held.hold(key, keyringEntry);

  /** The account's half, a store that keeps exactly what it is handed: one that filtered would do the work under test. */
  const written: StorableHalf[] = [];
  const filed = new Map<string, StorableHalf>();
  const accountHalf: AccountHalfStore = {
    get: async (address, id) => filed.get(`${address}:${id}`),
    set: async (address, id, half) => {
      written.push(half);
      filed.set(`${address}:${id}`, half);
    },
    remove: async (address, id) => {
      filed.delete(`${address}:${id}`);
    },
    clear: async () => {
      filed.clear();
    }
  };

  const provider = derivedPrivateState({
    signerMaterial: (id) => held.for(id),
    accountHalf,
    canonicalAddress: canonicalContractAddress
  });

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

  /* The deploy is the server's, not the device's: it is handed no private state and no store, and nothing is sent. */
  const unprovenDeploy = await createUnprovenDeployTx(
    { zkConfigProvider, walletProvider, config },
    {
      compiledContract: compiled,
      args: [fromHex(foundingLeaf), new Uint8Array(32).fill(0x4c)],
      signingKey: ledgerApi.sampleSigningKey()
    }
  );
  const deployedBytes: Uint8Array = unprovenDeploy.public.initialContractState.serialize();
  const address = String(ledgerApi.sampleContractAddress());

  /* What opening the company on this device wrote; the values are immaterial, their presence separates the two cases below. */
  if (stageTheAccountHalf) {
    filed.set(`${address}:${key}`, {
      assetBlinding: bytes32(11),
      assetId: bytes32(0),
      proposalSalt: bytes32(13),
      changeAmount: 0n,
      changeBatchDigest: bytes32(17)
    });
  }

  seen.length = 0;
  written.length = 0;

  const providers = {
    config,
    zkConfigProvider,
    privateStateProvider: provider,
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

  /** What a second signer's device does: approve, holding only its keyring. */
  const approveSomebodyElsesRound = () => midnight['buildCall'](address, 'approve', [new Uint8Array(32)], key);

  return {
    accountId,
    keyringEntry,
    key,
    seen,
    written,
    held,
    midnight,
    address,
    raiseARound,
    approveSomebodyElsesRound,
    toHex
  };
}

/** What a named witness actually read, as hex, or a sentence saying what went wrong. */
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

const because = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
    return 'it did not fail at all';
  } catch (e) {
    return String(typeof e === 'object' && e !== null && 'message' in e ? (e.message ?? e) : e);
  }
};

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
  'a governed call is built from the keyring and not from a stored record [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    /** RED WHEN: the composition takes the signer's three from the store instead of from memory. */
    it("hands the compiled contract the signing key held in this device's keyring", async () => {
      const d = await aDeviceWithAKeyring();
      await d.raiseARound().catch(() => undefined);

      expect(fieldSeenBy(d.seen, 'localSecretKey', 'secretKey', d.toHex)).toBe(d.keyringEntry.signingSecret);
    }, 300_000);

    /** RED WHEN: the scope is filled in rather than refused, or the blinding comes from anywhere but the keyring. */
    it("proves the signer's membership from that material and stops at the proof server", async () => {
      const d = await aDeviceWithAKeyring();
      await expect(d.raiseARound()).rejects.toMatchObject({
        method: 'proveTx',
        cause: { message: expect.stringMatching(/the proof server was reached/) }
      });
    }, 300_000);

    /** RED WHEN: the write stops dropping what must not be stored; a name taken off the list blinds this case, so the next compares bytes. */
    it("writes nothing to the device's store that must never have a second copy", async () => {
      const d = await aDeviceWithAKeyring();
      await d.raiseARound().catch(() => undefined);

      expect(
        d.written.length,
        'the proposal was never staged, so nothing was written and this case ' + 'asserted about nothing'
      ).toBeGreaterThan(0);
      expect(d.written.flatMap((half) => neverPersistedFieldsIn(half))).toEqual([]);
    }, 300_000);

    /** RED WHEN: a field the list allows is made to carry the signer's own key. */
    it('writes nothing the keyring minted, under any name at all', async () => {
      const d = await aDeviceWithAKeyring();
      await d.raiseARound().catch(() => undefined);

      const minted = new Set([d.keyringEntry.signingSecret, d.keyringEntry.blinding, d.keyringEntry.scope]);
      expect(
        d.written.length,
        'the proposal was never staged, so nothing was written and this case ' + 'asserted about nothing'
      ).toBeGreaterThan(0);
      expect(
        d.written.flatMap((half) =>
          Object.entries(half)
            .filter(([, value]) => value instanceof Uint8Array && minted.has(d.toHex(value)))
            .map(([name]) => name)
        )
      ).toEqual([]);
    }, 300_000);

    /** RED WHEN: the write drops the account's half, and with it the salt the proposal is recognised by. */
    it('does write the salt and the change the proposal is recognised by', async () => {
      const d = await aDeviceWithAKeyring();
      await d.raiseARound().catch(() => undefined);

      expect(Object.keys(d.written[0]!).sort()).toEqual([
        'assetBlinding',
        'assetId',
        'changeAmount',
        'changeBatchDigest',
        'proposalSalt'
      ]);
    }, 300_000);
  }
);

describe.skipIf(!KEYS_ON_DISK)(
  'approving from a device that has staged nothing [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    /** RED WHEN: the composition refuses, or answers with nothing, when the account's half is absent. */
    it('completes the signer check with no account material on the device', async () => {
      const d = await aDeviceWithAKeyring({ stageTheAccountHalf: false });

      expect(await because(() => d.approveSomebodyElsesRound())).toMatch(/there is no open proposal with that id/);
    }, 300_000);

    /** RED WHEN: a device holding no material composes a record anyway. */
    it('refuses by naming the record when this device holds no keyring material', async () => {
      const d = await aDeviceWithAKeyring({ stageTheAccountHalf: false });
      d.held.releaseAll();

      expect(await because(() => d.approveSomebodyElsesRound())).toMatch(
        new RegExp(`No private state found at private state ID '${d.key}'`)
      );
    }, 300_000);
  }
);
