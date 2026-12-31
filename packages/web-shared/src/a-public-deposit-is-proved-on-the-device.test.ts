/** A public deposit built as the wallet builds one is proved for real in this process with this build's keys, and only the
 * prover checks a proof: nothing is sent anywhere. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import * as contracts from '@midnightntwrk/midnight-js-contracts';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import * as midnightTypes from '@midnightntwrk/midnight-js-types';
import { LedgerTransaction } from '@midnightntwrk/midnight-js-types';
import { keysOnDisk, provingKeysHere } from 'vaults-contracts/test/keys-on-disk';
import * as vaultModule from 'vaults-contracts/vault';
import { contractCallsOf } from 'vaults-core/midnight/contract-call-built.js';
import { accountModuleFor } from 'vaults-core/midnight/contract-modules.js';
import { transactionSettingsFor } from 'vaults-core/midnight/providers.js';
import { aVaultStartedAs } from 'vaults-core/testing/a-vault-started-here.js';
import { fileKeyMaterialSource, wasmProofProvider } from 'vaults-core/testing/proving-from-files.js';
import { KEYS_DIR } from 'vaults-wallet/scripts/vendor-places.mjs';
import { beforeAll, describe, expect, it } from 'vitest';

import { whyNotTheDepositBuilt } from './deposit-as-built.js';
import {
  buildPublicDeposit,
  readTransaction,
  type VaultBuilderDeps,
  whyNotOnlyThisPublicDeposit
} from './vault-builder.js';
import { buildVaultBornHeld } from './vault-creation-built.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const COMPILED = join(ROOT, 'contracts', 'managed-vault');
const CIRCUIT = 'depositUnshielded';
const PARAMETERS = 'bls_midnight_2p9';
const NET = 'undeployed';
const TOKEN = 'ab'.repeat(32);
const AMOUNT = 40n;
const ACCOUNT = 'c0'.repeat(32);

const placeOf = (file: string): string => join(COMPILED, file);
const FILES = [`keys/${CIRCUIT}.prover`, `keys/${CIRCUIT}.verifier`, `zkir/${CIRCUIT}.bzkir`];

const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK)
  console.log(`  NOT CHECKED HERE: a public deposit was not proved on the device, because ${keysOnDisk().why}`);

/** What a keyed run lacks to prove for real, or null: the files the one circuit needs and its parameters. */
const missingHere = (): string | null => {
  for (const file of FILES) if (!existsSync(placeOf(file))) return `${placeOf(file)} is missing`;
  const params = join(KEYS_DIR, PARAMETERS);
  return existsSync(params) ? null : `${params} is missing`;
};

describe.skipIf(!KEYS_ON_DISK)(
  'A PUBLIC DEPOSIT PROVED FOR REAL [needs contracts/managed-vault/keys and the bls_midnight_2p9 public parameter file; `npm run compact` then `npm run compact:vault -- --full` build the keys, `npm run vendor-keys` fetches the file]',
  () => {
    beforeAll(() => {
      const missing = missingHere();
      if (missing !== null) throw new Error(`a public deposit cannot be proved on the device: ${missing}`);
    });
    const zk = new NodeZkConfigProvider(COMPILED);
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
    }, 60_000);

    type Proved = L.Transaction<L.SignatureEnabled, L.Proof, L.PreBinding>;
    const provedFrom = (bytes: Uint8Array): Proved =>
      L.Transaction.deserialize<L.SignatureEnabled, L.Proof, L.PreBinding>('signature', 'proof', 'pre-binding', bytes);
    const proven = (b64: string): Proved => provedFrom(Buffer.from(b64, 'base64'));
    const actionsOf = (tx: Proved) => [...(tx.intents?.values() ?? [])].flatMap((i) => i.actions);
    const firstCallOf = (tx: Proved): L.ContractCall<L.Proof> => {
      const call = actionsOf(tx)[0];
      if (!(call instanceof L.ContractCall)) throw new Error('the transaction opens with no contract call');
      return call;
    };
    const proofBytesOf = (tx: Proved): Uint8Array => firstCallOf(tx).proof.serialize();

    /** What a proved public deposit must be: one call to the vault's public deposit, a real proof, no offer, the token and amount asked. */
    const expectAPublicDeposit = (b64: string) => {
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
        expect(intent.dustActions, 'the deposit carries no fee proof of its own').toBeUndefined();
        expect(intent.guaranteedUnshieldedOffer, 'the deposit moves no public money of its own').toBeUndefined();
      }
      expect(proofBytesOf(tx).length, 'a proof is there').toBeGreaterThan(1000);
      expect(whyNotOnlyThisPublicDeposit(tx.eraseProofs(), { vault, token: TOKEN, amount: AMOUNT })).toBeNull();
      /* RED WHEN: the reader of a proved deposit, or its check of what the wallet hands back, refuses the real deposit it built. */
      const read = readTransaction({ ledger: L }, Buffer.from(b64, 'base64'));
      expect(read?.publicTakes, 'the real deposit takes in the token and amount').toEqual([
        { address: vault, entryPoint: CIRCUIT, colour: TOKEN.toLowerCase(), amount: AMOUNT.toString() }
      ]);
      expect(whyNotTheDepositBuilt(read, read, { vault, token: TOKEN, amount: AMOUNT })).toBeNull();
      expect(whyNotTheDepositBuilt(read, read, { vault, token: TOKEN, amount: AMOUNT + 1n })).toMatch(
        /exactly this token and amount/
      );
      return tx;
    };

    /** The one deposit, unproven, as bytes, so each prover is handed its own copy of the same transaction. */
    const unprovenDeposit = async (): Promise<Uint8Array> => {
      let bytes: Uint8Array | undefined;
      await buildPublicDeposit(
        {
          ...baseDeps(),
          prove: async (tx) => {
            bytes = tx.serialize();
            return { serialize: () => new Uint8Array(1) };
          }
        },
        { vault, token: TOKEN, amount: AMOUNT, state: startedState, parameters }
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
    const material = () => fileKeyMaterialSource(COMPILED, KEYS_DIR);

    /** The deposit proved for real, as the bytes a wallet sends on. */
    const provedDeposit = async (): Promise<string> =>
      Buffer.from(
        opened(await (await wasmProofProvider(await material())).proveTx(sealed(await unprovenDeposit()))).serialize()
      ).toString('base64');

    it('is one call to the vault, with a real proof, for the token and the amount asked and nothing else', async () => {
      expectAPublicDeposit(await provedDeposit());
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
      const deposit = await provedDeposit();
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
      const bytes = Buffer.from(deposit, 'base64');
      const checks = (b: Uint8Array) => provedFrom(b).wellFormed(ledger, strictness, new Date());
      expect(() => checks(bytes), 'the honest deposit is well formed against its deployed vault').not.toThrow();
      const proof = proofBytesOf(proven(deposit));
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
  }
);
