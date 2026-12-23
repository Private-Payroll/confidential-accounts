/* A company between its deploy and its second creation step holds only the first step's circuits; a call to a later one is refused until its step lands. */
import {
  type ChargedState,
  type ContractState,
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress
} from '@midnight-ntwrk/compact-runtime';
import { fromHex } from 'vaults-core/core/crypto.js';
import { FIRST_STEP_CIRCUITS, SECOND_STEP_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { Contract as Vault, type Witnesses } from '../managed-vault/contract/index.js';
import { provingKeysHere } from './keys-on-disk.js';
import { AccountSimulator, privateStateFor } from './simulator.js';
import { carryTheAccount, type StartCircuits, startTheVault, TEST_VAULT_SECRET } from './start-a-vault.js';

/* A vault's call into its account binds to the account's verifier keys, read from this build's own keys folder. */
const ACCOUNT_KEYS_ON_DISK = provingKeysHere(['account']);

const NOW = 1_800_000_000;
const BLOCK = '0'.repeat(64);
const A = privateStateFor(1);
const B = privateStateFor(2);
/* The vault's witnesses: its secret, and no note, since nothing here spends one. */
type NoPrivateState = Record<string, never>;
const vaultWitnesses: Witnesses<NoPrivateState> = {
  noteToSpend: () => {
    throw new Error('nothing here spends a note');
  },
  nonceSecret: (ctx: { privateState: NoPrivateState }) => [ctx.privateState, TEST_VAULT_SECRET]
};
const NOT_LANDED = /holdRun is not installed on this account: the creation step that adds it has not landed/;

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'a company before its second creation step lands [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    let sim: AccountSimulator;
    let vault: Vault<NoPrivateState>;
    let vaultAddr: string;
    let vaultState: ContractState | ChargedState;

    /** Starts a vault on the account, raising its first secret with `seed`'s salt, its calls into the account made with the account as it stands. */
    const startAVault = (seed: number) =>
      startTheVault({
        sim,
        vault: fromHex(vaultAddr),
        approvers: [A, B],
        now: NOW,
        seed,
        call: async (circuit, ...a) => {
          const circuits: StartCircuits<NoPrivateState> = vault.impureCircuits;
          const r = await circuits[circuit](
            createCircuitContext<NoPrivateState>({
              circuitId: circuit,
              contractAddress: vaultAddr,
              coinPublicKeyOrZswapState: BLOCK,
              contractState: vaultState,
              privateState: {},
              crossContract: sim.crossContract(),
              time: NOW,
              parentBlockHash: BLOCK
            }),
            ...a
          );
          vaultState = r.context.callContext.currentQueryContext.state;
          carryTheAccount(sim, r.context);
        }
      });

    beforeEach(async () => {
      sim = await AccountSimulator.liveAccount([A, B], 2n);
      sim.at(NOW);
      vault = new Vault<NoPrivateState>(vaultWitnesses);
      vaultAddr = sampleContractAddress();
      const init = await vault.initialState(createConstructorContext<NoPrivateState>({}, BLOCK), {
        bytes: fromHex(String(sim.address))
      });
      vaultState = init.currentContractState;
    });

    it('the circuits used below are in the steps they are tested in', () => {
      expect(SECOND_STEP_CIRCUITS as readonly string[]).toContain('holdRun');
      expect(SECOND_STEP_CIRCUITS as readonly string[]).toContain('approveVaultChange');
      expect(FIRST_STEP_CIRCUITS as readonly string[]).toContain('propose');
      expect(FIRST_STEP_CIRCUITS as readonly string[]).toContain('proposeCompanyChange');
    });

    it('RED WHEN: a circuit of the second step can be called on the account before that step lands', async () => {
      sim.landedThrough(1);
      await expect(sim.holdRun(new Uint8Array(32).fill(7))).rejects.toThrow(NOT_LANDED);
      /* The first step's circuits are installed: the account still governs itself, and raises a change to itself
       * through either raise. */
      await expect(sim.propose(new Uint8Array(32).fill(8))).resolves.toBeDefined();
      await expect(sim.proposeCompanyChange(new Uint8Array(32).fill(9))).resolves.toBeDefined();
      sim.landedThrough(2);
      /* Installed now, the call reaches the circuit, which refuses it for its own reason. */
      await expect(sim.holdRun(new Uint8Array(32).fill(7))).rejects.toThrow(/there is no open proposal with that id/);
    });

    it('RED WHEN: a circuit of the third step can be called on the account before that step lands', async () => {
      sim.landedThrough(2);
      await expect(sim.pullBrake(new Uint8Array(32).fill(7), 1n)).rejects.toThrow(
        /pullBrake is not installed on this account: the creation step that adds it has not landed/
      );
      sim.landedThrough(3);
      /* Installed now, the call reaches the circuit, which refuses it for its own reason or runs. */
      const outcome = await sim.pullBrake(new Uint8Array(32).fill(7), 1n).then(
        () => 'ran',
        (e: unknown) => String(e)
      );
      expect(outcome).not.toMatch(/is not installed on this account/);
    });

    it("RED WHEN: a vault's call into a second-step circuit of the account goes through before that step lands", async () => {
      sim.landedThrough(1);
      /* Adopting the vault and raising its first secret are first-step calls; the vault's own call then reaches
       * `approveVaultChange`, which only the second step installs. */
      await expect(startAVault(297)).rejects.toThrow(
        /to 'approveVaultChange' at .* its operation carries no verifier key/
      );
      expect(sim.ledger.vaults.member(fromHex(vaultAddr))).toBe(true);
      sim.landedThrough(2);
      /* A fresh salt: the first secret's run is still open from the refused attempt. */
      await expect(startAVault(501)).resolves.toBeDefined();
    });
  }
);
