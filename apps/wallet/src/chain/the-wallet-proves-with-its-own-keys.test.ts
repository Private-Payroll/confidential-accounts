import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createConstructorContext } from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import * as registry from 'vaults-contracts/registry';
import { keysOnDisk, provingKeysHere, walletKeysProblems } from 'vaults-contracts/test/keys-on-disk';
import * as vaultModule from 'vaults-contracts/vault';
import { aDustChain } from 'vaults-core/testing/a-dust-chain.test-support.js';
import { aVaultStartedAs } from 'vaults-core/testing/a-vault-started-here.js';
import { buildPublicDeposit } from 'vaults-web-shared/vault-builder.js';
import { buildVaultBornHeld } from 'vaults-web-shared/vault-creation-built.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { KEYS_DIR } from '../../scripts/vendor-places.mjs';
import { ProverThread } from './a-proving-thread-for-the-wallets-tests.test-support.js';
import { accountBuilderDeps, answerAccountAsk } from './account-builder.js';
import { walletKeyMaterial } from './key-material.js';
import { keptProvers, makeBrowserProvingService } from './proving.js';
import { KEYS_AT, servedKeys } from './the-wallets-own-keys-served.test-support.js';
import { vaultBuilderDeps } from './vault-builder.js';

/* A real proof with each kind of key the wallet serves: the network's own, the registry's and the vault's. */

const V9 = DefaultForkSchedule.v9;
const NET = 'undeployed' as const;
const KEYS_HERE = provingKeysHere();
if (!KEYS_HERE)
  console.log(`  NOT CHECKED HERE: the wallet proved nothing with its own keys, because ${keysOnDisk().why}`);

/** How often the ledger asks for a circuit's key over one proof: to check it, to look it up, and to prove. */
const ASKS_A_PROOF = 3;

const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');
const threeOf = (at: string, circuit: string): string[] => [
  `${at}/keys/${circuit}.prover`,
  `${at}/keys/${circuit}.verifier`,
  `${at}/zkir/${circuit}.bzkir`
];

describe.skipIf(!KEYS_HERE)(
  'THE WALLET PROVES WITH ITS OWN KEYS [needs every contract compiled with keys, and the keys and the network parameters in the wallet: `npm run compact`, `npm run compact:vault -- --full`, `npm run vendor-keys`, then `npm run vendor-keys:account`]',
  () => {
    beforeAll(() => expect(walletKeysProblems(), 'the wallet serves keys this build did not compile').toEqual([]));
    const provers = keptProvers(() => new ProverThread());
    let served = servedKeys();
    beforeEach(() => {
      served = servedKeys();
      vi.stubGlobal('fetch', served.serve);
    });
    afterAll(() => {
      provers.stop();
      vi.unstubAllGlobals();
    });
    /** Each of these files was read from the wallet's own address, and none more often than one proof asks for it. */
    const readForOneProof = (files: readonly string[]): void => {
      for (const file of files) {
        const times = served.asked.filter((f) => f === file).length;
        expect(times, `${file} was never read`).toBeGreaterThan(0);
        // RED WHEN: one ask of the ledger's downloads a key of up to 180 MB more than once
        expect(times, `${file} was read ${times} times`).toBeLessThanOrEqual(ASKS_A_PROOF);
      }
    };
    const parameters = L.LedgerParameters.initialParameters().serialize();
    const proving = () => makeBrowserProvingService(walletKeyMaterial(KEYS_AT), { provers });

    it("a private payment is proved with the network's own spend and output keys", async () => {
      const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(7));
      const token = L.shieldedToken().raw;
      const offerOf = (value: bigint) =>
        L.ZswapOffer.fromOutput(
          L.ZswapOutput.new(L.createShieldedCoinInfo(token, value), 0, keys.coinPublicKey, keys.encryptionPublicKey),
          token,
          value
        );
      const held = new L.ZswapLocalState().apply(keys, offerOf(5n));
      const [coin] = [...held.coins];
      if (coin === undefined) throw new Error('the wallet holds no coin to pay with');
      const [, input] = held.spend(keys, coin, 0);
      const paid = L.Transaction.fromParts(NET, L.ZswapOffer.fromInput(input, token, 5n).merge(offerOf(5n)));
      const proved = await proving().prove(paid, V9);
      expect(proved.serialize().length).toBeGreaterThan(0);
      readForOneProof(['zswap/10/spend.prover', 'zswap/10/output.prover']);
    }, 600_000);

    it("a fee is proved with the network's own DUST key", async () => {
      const chain = aDustChain(L.DustSecretKey.fromSeed(new Uint8Array(32).fill(9)));
      chain.grant();
      chain.empty(1000);
      const proved = await proving().prove(chain.feeFrom(), V9);
      expect(proved.serialize().length).toBeGreaterThan(0);
      readForOneProof(['dust/10/spend.prover']);
    }, 600_000);

    it("a registry write is built and proved with the registry's own key", async () => {
      const { currentContractState } = await new registry.Contract({}).initialState(
        createConstructorContext({}, '0'.repeat(64))
      );
      const state = L.ContractState.deserialize(currentContractState.serialize());
      const put = new L.ContractOperation();
      put.verifierKey = new Uint8Array(readFileSync(join(KEYS_DIR, 'registry/keys/put.verifier')));
      state.setOperation('put', put);
      const answer = await answerAccountAsk(accountBuilderDeps({ keysAt: KEYS_AT, provers }), {
        id: 1,
        ask: 'registry-put',
        network: NET,
        registry: '5e'.repeat(32),
        tag: '01'.repeat(32),
        value: b64(new Uint8Array(288).fill(2)),
        chain: { registryState: b64(state.serialize()), parameters: b64(parameters) }
      });
      expect(answer).toMatchObject({ ok: true, ask: 'registry-put' });
      readForOneProof(threeOf('registry', 'put'));
    }, 600_000);

    it("a public deposit is built and proved with the vault's own key, and refused with one byte of it changed", async () => {
      const deps = { ...(await vaultBuilderDeps({ keysAt: KEYS_AT, provers })()), ledger: L, network: NET };
      const holders = { committee: [L.signatureVerifyingKey(L.sampleSigningKey('schnorr'))], threshold: 1 };
      const born = await buildVaultBornHeld(
        { ...deps, prove: async (tx) => tx },
        { account: 'c0'.repeat(32), holders }
      );
      const [intent] = [
        ...(L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', born.proven).intents?.values() ?? [])
      ];
      const deploy = intent?.actions[0];
      if (!(deploy instanceof L.ContractDeploy)) throw new Error('the vault was not deployed');
      const secret = vaultModule.pureCircuits.secretCommitmentOf(
        Buffer.from(born.address, 'hex'),
        Buffer.from(`${'51'.repeat(31)}00`, 'hex')
      );
      const state = await aVaultStartedAs(deploy.initialState.serialize(), secret);
      const deposit = { vault: born.address, token: 'ab'.repeat(32), amount: 40n, state, parameters };
      const built = await buildPublicDeposit(deps, deposit);
      expect(built.proven.length).toBeGreaterThan(0);
      readForOneProof(threeOf('vault', 'depositUnshielded').filter((f) => !f.endsWith('.verifier')));

      const prover = new Uint8Array(readFileSync(join(KEYS_DIR, 'vault/keys/depositUnshielded.prover')));
      prover[prover.length - 1]! ^= 1;
      vi.stubGlobal('fetch', servedKeys({ 'vault/keys/depositUnshielded.prover': prover }).serve);
      // RED WHEN: a proof is made with a key that is not the compile's own
      await expect(buildPublicDeposit(deps, deposit)).rejects.toThrow();
    }, 600_000);
  }
);
