/** A run a helper raises under a grant is proved here at its full size against this build's keys, and the ledger takes
 * its reads and effects on the account as the chain holds it; the prover, not the ledger, checks the proof. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import * as contracts from '@midnightntwrk/midnight-js-contracts';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import * as midnightTypes from '@midnightntwrk/midnight-js-types';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { contractCallsOf } from 'vaults-core/midnight/contract-call-built.js';
import { SPENDS_NO_COIN } from 'vaults-core/midnight/contract-calls.js';
import { accountModuleFor } from 'vaults-core/midnight/contract-modules.js';
import { transactionSettingsFor } from 'vaults-core/midnight/providers.js';
import { fileKeyMaterialSource, wasmProofProvider, ZKIR_ENGINES } from 'vaults-core/midnight/wasm-proving.js';
import { theCompiledAccount } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { publishedByMidnight } from '../../src/server/proving-parameters.js';
import { vaultArtefactPlaces } from '../../src/server/vault-artefacts.js';
import { ledger, pureCircuits } from '../managed/contract/index.js';
import { Chain } from './a-chain-of-one-transaction-a-block.js';
import { A, ANA, BO, grant, grantRunOf, H, HELPER, live, NOW, POLICY } from './a-grant-for-a-helper.js';
import { ACCOUNT_KEYS, keysOnDisk, provingKeysHere } from './keys-on-disk.js';
import { AccountSimulator } from './simulator.js';

const ROOT = join(import.meta.dirname, '..', '..');
const MANAGED = join(ROOT, 'contracts', 'managed');
const PARAMS = vaultArtefactPlaces(ROOT).params;
const CIRCUIT = 'raiseRunByGrant';
const SIZE = 18;
const PARAMETERS = `bls_midnight_2p${SIZE}`;
const NET = 'undeployed';
const IR = join(MANAGED, 'zkir', `${CIRCUIT}.bzkir`);

const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK)
  console.log(
    `  NOT CHECKED HERE: a run raised under a grant was not proved at full size, because ${keysOnDisk().why}`
  );

/** What a keyed run lacks to prove for real, or null: this circuit's files, and its parameters as published. */
const missingHere = (): string | null => {
  for (const file of [`keys/${CIRCUIT}.prover`, `keys/${CIRCUIT}.verifier`, `zkir/${CIRCUIT}.bzkir`]) {
    if (!existsSync(join(MANAGED, file))) return `contracts/managed/${file} is missing`;
  }
  const params = join(PARAMS, PARAMETERS);
  if (!existsSync(params)) return `${params} is missing`;
  if (sha256(readFileSync(params)) !== publishedByMidnight(PARAMETERS))
    return `${params} is not the file Midnight publishes`;
  return null;
};

describe('THE ACCOUNT RUNS AT THE ADDRESS IT IS PLACED AT', () => {
  const ADDRESS = 'a5'.repeat(32);

  it("reads that address as its own, and keeps a grant under that address's key", async () => {
    const sim = await live(ADDRESS);
    /* RED WHEN: the simulator ignores the address it is given, so a call proved for the chain names another account. */
    expect(toHex(sim.selfBytes())).toBe(ADDRESS);
    await (
      await grant(sim, 801)
    )();
    expect(sim.grantEntry(pureCircuits.grantKeyOf(fromHex(ADDRESS), HELPER))).toBeDefined();
  });
});

describe.skipIf(!KEYS_ON_DISK)(
  'raiseRunByGrant IS OF SIZE 18 [needs contracts/managed/zkir; `npm run compact` builds it]',
  () => {
    it(`proves ${CIRCUIT} at size ${SIZE}, so ${PARAMETERS} is the parameter file it needs`, async () => {
      if (!existsSync(IR))
        throw new Error(`contracts/managed/zkir/${CIRCUIT}.bzkir is missing: \`npm run compact\` writes it`);
      const engine = await ZKIR_ENGINES.contract();
      /* RED WHEN: the circuit moves off size 18, so the parameters named here and in the key build are the wrong ones. */
      expect(engine.Zkir.deserialize(new Uint8Array(readFileSync(IR))).getK()).toBe(SIZE);
    });
  }
);

describe.skipIf(!KEYS_ON_DISK)(
  'A RUN RAISED UNDER A GRANT IS PROVED AT FULL SIZE AND THE LEDGER TAKES IT [needs contracts/managed/keys and the bls_midnight_2p18 public parameter file; `npm run compact` builds the keys, `npm run fetch:parameters` fetches the file]',
  () => {
    let chain: Chain;
    let address: string;
    let sim: AccountSimulator;

    /** A state the chain holds: this build's verifier key on every circuit of the account, as with the plug-ins inserted. */
    const keyed = (state: runtime.ContractState): L.ContractState => {
      const held = L.ContractState.deserialize(state.serialize());
      for (const circuit of ACCOUNT_KEYS.circuits) {
        const op = new L.ContractOperation();
        op.verifierKey = new Uint8Array(readFileSync(join(ACCOUNT_KEYS.dir, `${circuit}.verifier`)));
        held.setOperation(circuit, op);
      }
      return held;
    };

    beforeAll(async () => {
      const missing = missingHere();
      if (missing !== null) throw new Error(`a run raised under a grant cannot be proved at full size: ${missing}`);
      /* The chain's clock at the simulator's, so the grant's windows read the same in the build and on the ledger. */
      vi.useFakeTimers({ now: NOW * 1000, toFake: ['Date'] });
      chain = new Chain(NET);
      const deploy = new L.ContractDeploy(keyed((await AccountSimulator.create(A)).contractStateForCall));
      const placed = chain.apply(
        L.Transaction.fromParts(
          NET,
          undefined,
          undefined,
          L.Intent.new(new Date(Date.now() + 600_000)).addDeploy(deploy)
        ),
        false
      );
      if (!placed.ok) throw new Error(`the account was not placed: ${placed.error}`);
      address = String(deploy.address).toLowerCase();
      /* The company set up and the grant carried at that address, then its state written into the chain's account. */
      sim = await live(address);
      await (
        await grant(sim, 801)
      )();
      const held = chain.contract(address);
      chain.state = chain.state.updateIndex(
        address,
        L.ContractState.deserialize(sim.contractStateForCall.serialize()).data,
        held.balance
      );
    }, 120_000);
    afterAll(() => {
      vi.useRealTimers();
    });

    it(`the helper's ${CIRCUIT} is proved here with ${PARAMETERS} against this build's keys, and the ledger takes its reads and effects and opens the run`, async () => {
      const { args, run } = grantRunOf(
        sim,
        [
          { payee: ANA, amount: 400n, seed: 64 },
          { payee: BO, amount: 300n, seed: 65 }
        ],
        64
      );
      const calls = contractCallsOf({
        contracts,
        types: midnightTypes,
        ledger: L,
        ContractState: runtime.ContractState,
        settingsFor: transactionSettingsFor,
        accountModuleFor
      });
      const built = await calls.buildCall(
        new NodeZkConfigProvider(MANAGED),
        {
          compiledContract: await theCompiledAccount(),
          circuitId: CIRCUIT,
          contractAddress: address,
          coinPublicKey: L.sampleCoinPublicKey(),
          args,
          initialPrivateState: { ...H, policy: POLICY },
          network: NET,
          read: {
            contract: chain.contract(address).serialize(),
            zswap: SPENDS_NO_COIN,
            parameters: L.LedgerParameters.initialParameters().serialize()
          }
        },
        L.sampleEncryptionPublicKey()
      );
      const source = await fileKeyMaterialSource(MANAGED, PARAMS);
      const sizes: number[] = [];
      const prover = await wasmProofProvider({
        lookupKey: (location) => source.lookupKey(location),
        getParams: (k) => {
          sizes.push(k);
          return source.getParams(k);
        }
      });
      const tx = (await prover.proveTx(built.private.unprovenTx)).deserialize({ v9: L.Transaction });
      /* RED WHEN: the circuit is proved with parameters of another size, or with none. */
      expect([...new Set(sizes)]).toEqual([SIZE]);
      const actions = [...(tx.intents?.values() ?? [])].flatMap((i) => i.actions);
      const call = actions[0];
      if (!(call instanceof L.ContractCall)) throw new Error('the proved transaction opens with no contract call');
      expect(actions).toHaveLength(1);
      /* RED WHEN: the prover hands back no proof, so nothing was checked against the keys in contracts/managed/keys. */
      expect(call.proof.serialize().length, 'a proof is there').toBeGreaterThan(1000);
      /* RED WHEN: the ledger refuses the call's reads or effects on the account as the chain holds it; it checks no proof. */
      expect(chain.apply(tx, true)).toEqual({ ok: true, error: '' });
      /* RED WHEN: the run the helper raised is not open on the account. */
      expect(
        ledger(runtime.ContractState.deserialize(chain.contract(address).serialize()).data).proposals.member(run.id)
      ).toBe(true);
    }, 1_200_000);
  }
);
