/** Money goes in or out only where every circuit of the vault and its account is this build's, read on this device. */
import { readFileSync } from 'node:fs';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { LedgerParameters } from '@midnightntwrk/ledger-v9';
import { SerializedContractState, SerializedLedgerParameters } from '@midnightntwrk/midnight-js-types';
import * as accountModule from 'vaults-contracts/account';
import { provingKeysHere } from 'vaults-contracts/test/keys-on-disk';
import * as vaultModule from 'vaults-contracts/vault';
import { DEPLOYED_CIRCUITS, PLUGIN_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { keyFileAround } from 'vaults-core/testing/an-operation-holding.js';
import { type ChainOfActions, readerOver } from 'vaults-core/testing/served-state.js';
import { describe, expect, it } from 'vitest';

import { contractStatesOver, stateAtATimedBlock } from './contract-states-decoded.js';
import { aWorkerOnThePageThread } from './testing/a-worker-answering-on-the-page-thread.js';
import { workerDepsWith } from './testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { readVaultAtABlock, readVaultOnChain, type VaultChainSource } from './vault-on-chain-here.js';
import { ACCOUNT, anIndexer, aVault, d, INDEXER, NOTE, onChain, VAULT } from './vault-on-chain-here.test-support.js';
import { vaultBuilderOver } from './vault-worker-client.js';

/* Every circuit's verifying key exactly as this build compiled it, read off the key files beside each compiled contract. */
const keyOf = (folder: 'managed-vault' | 'managed', circuit: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`../../../contracts/${folder}/keys/${circuit}.verifier`, import.meta.url)));
const VAULT_VK = vaultModule.expectedVk;
const ACCOUNT_VK = accountModule.expectedVk;
/* These checks need this build's compiled keys: false only in a run declared to have none. */
const HAS_KEYS = provingKeysHere();

/** A state whose circuits carry the given keys: `keys` maps a circuit name to its key, or to null for a circuit with no key. */
const withKeys = (state: runtime.ContractState, keys: Record<string, Uint8Array | null>): runtime.ContractState => {
  for (const [name, key] of Object.entries(keys)) {
    const op = new runtime.ContractOperation();
    if (key !== null) op.verifierKey = key;
    state.setOperation(name, op);
  }
  return runtime.ContractState.deserialize(state.serialize());
};
const thisBuilds = (folder: 'managed-vault' | 'managed', vk: Record<string, string>) =>
  Object.fromEntries(Object.keys(vk).map((c) => [c, keyOf(folder, c)]));
const aVaultOfThisBuild = (keys: Record<string, Uint8Array | null> = {}) =>
  withKeys(aVault({ notes: [NOTE], started: true }), { ...thisBuilds('managed-vault', VAULT_VK), ...keys });
const anAccountOfThisBuild = (keys: Record<string, Uint8Array | null> = {}) =>
  withKeys(new runtime.ContractState(), { ...thisBuilds('managed', ACCOUNT_VK), ...keys });
type Served = runtime.ContractState | null;
/** An indexer that serves the vault's state at the vault and the account's at the account, and says what it was asked. */
const vaultAndAccount = (vault: Served, account: Served, asked: string[] = []): VaultChainSource => {
  const plain = anIndexer(vault, asked);
  return {
    ...plain,
    contractState: async (address) => {
      asked.push(`state of ${address.slice(0, 4)}`);
      return address === VAULT ? vault : address === ACCOUNT ? account : null;
    }
  };
};
const withAccount = { ...d, accountExpectedVk: ACCOUNT_VK };
const flipped = (b: Uint8Array) => {
  const c = b.slice();
  c[c.length - 1] = c.at(-1)! ^ 1;
  return c;
};

describe.skipIf(!HAS_KEYS)(
  "MONEY GOES IN OR OUT ONLY WHERE EVERY CIRCUIT OF THE VAULT AND ITS ACCOUNT IS THIS APP'S [needs contracts/managed-vault/keys and contracts/managed/keys; `npm run compact` then `npm run compact:vault -- --full` build them]",
  () => {
    it("A VAULT AND AN ACCOUNT WHOSE EVERY CIRCUIT IS THIS BUILD'S READ AS THIS BUILD'S", async () => {
      const asked: string[] = [];
      const read = await readVaultOnChain(
        withAccount,
        vaultAndAccount(aVaultOfThisBuild(), anAccountOfThisBuild(), asked),
        VAULT,
        ACCOUNT
      );
      /* RED WHEN: a vault or an account of this very build is refused, so no money could ever go in. */
      expect(read).toMatchObject({ onChain: true, circuits: null, accountCircuits: null });
      /* RED WHEN: the account is read anywhere but at the account the ask named. */
      expect(asked).toContain(`state of ${ACCOUNT.slice(0, 4)}`);
    });

    it("A VAULT ONE OF WHOSE CIRCUITS CARRIES ANOTHER KEY IS NOT THIS BUILD'S, AND THE CIRCUIT IS NAMED", async () => {
      const read = await readVaultOnChain(
        withAccount,
        vaultAndAccount(aVaultOfThisBuild({ deposit: keyOf('managed-vault', 'payout') }), anAccountOfThisBuild()),
        VAULT,
        ACCOUNT
      );
      /* RED WHEN: only the circuits' names are compared - a vault whose deposit accepts other proofs then takes money. */
      expect(read).toMatchObject({ circuits: { circuit: 'deposit' } });
      expect(onChain(read).circuits?.why).toMatch(/'deposit' circuit is not the one this app's build compiled/);
    });

    it("A VAULT OR AN ACCOUNT ONE OF WHOSE CIRCUITS HIDES A SECOND KEY IN ITS OTHER SLOT IS NOT THIS BUILD'S, AND THE CIRCUIT IS NAMED", async () => {
      /* This build's key stays in the slot the ledger's own reading shows; a key of the older proving system goes beside it. */
      const hiding = (state: runtime.ContractState, circuit: string): runtime.ContractState => {
        const op = state.operation(circuit);
        if (op === undefined) throw new Error(`this build has no ${circuit} circuit`);
        op.verifierKey = keyFileAround('a key nobody compiled', 'older');
        state.setOperation(circuit, op);
        return runtime.ContractState.deserialize(state.serialize());
      };
      const vault = await readVaultOnChain(
        withAccount,
        vaultAndAccount(hiding(aVaultOfThisBuild(), 'payout'), anAccountOfThisBuild()),
        VAULT,
        ACCOUNT
      );
      /* RED WHEN: a vault's circuits are judged by the one key the ledger's own reading shows - money then goes into a vault that pays out on another statement. */
      expect(vault).toMatchObject({ circuits: { circuit: 'payout' }, accountCircuits: null });
      const account = await readVaultOnChain(
        withAccount,
        vaultAndAccount(aVaultOfThisBuild(), hiding(anAccountOfThisBuild(), 'recordPaymentFromVault')),
        VAULT,
        ACCOUNT
      );
      /* RED WHEN: the account's circuits are judged the same way. */
      expect(account).toMatchObject({ circuits: null, accountCircuits: { circuit: 'recordPaymentFromVault' } });
    });

    it("A VAULT WITH A CIRCUIT THIS BUILD DOES NOT HAVE, OR A CIRCUIT WITH NO KEY, IS NOT THIS BUILD'S", async () => {
      const extra = await readVaultOnChain(
        d,
        vaultAndAccount(aVaultOfThisBuild({ sweep: keyOf('managed-vault', 'payout') }), null),
        VAULT
      );
      /* RED WHEN: the set of circuits is not compared - a vault with an added way out of it then takes money. */
      expect(extra).toMatchObject({ circuits: { circuit: null } });
      expect(onChain(extra).circuits?.why).toMatch(/circuits other than the vault's own/);
      const keyless = await readVaultOnChain(d, vaultAndAccount(aVaultOfThisBuild({ payout: null }), null), VAULT);
      /* RED WHEN: a circuit with no key on the chain counts as this build's. */
      expect(keyless).toMatchObject({ circuits: { circuit: 'payout' } });
    });

    it("A VAULT OR AN ACCOUNT WITH ONE OF THIS BUILD'S CIRCUITS REMOVED IS NOT THIS BUILD'S", async () => {
      /* The same vault, and an account, holding every circuit this build has but one: every one left carries its own key. */
      const without = (
        data: runtime.ChargedState | undefined,
        folder: 'managed-vault' | 'managed',
        vk: Record<string, string>,
        gone: string
      ) => {
        const state = new runtime.ContractState();
        if (data !== undefined) state.data = data;
        const { [gone]: _gone, ...left } = thisBuilds(folder, vk);
        return withKeys(state, left);
      };
      const vault = without(aVault({ notes: [NOTE], started: true }).data, 'managed-vault', VAULT_VK, 'payout');
      const account = without(undefined, 'managed', ACCOUNT_VK, 'recordPaymentFromVault');
      const noPayout = await readVaultOnChain(
        withAccount,
        vaultAndAccount(vault, anAccountOfThisBuild()),
        VAULT,
        ACCOUNT
      );
      /* RED WHEN: a circuit this build has but the vault lacks is skipped - money then goes into a vault no payment can leave. */
      expect(onChain(noPayout).circuits?.why).toMatch(/circuits other than the vault's own/);
      const noRecord = await readVaultOnChain(
        withAccount,
        vaultAndAccount(aVaultOfThisBuild(), account),
        VAULT,
        ACCOUNT
      );
      /* RED WHEN: an account missing one of this build's circuits passes, so the vault's payments have no account step to record them. */
      expect(onChain(noRecord).accountCircuits?.why).toMatch(/circuits other than the account's own/);
    });

    it('THE VAULT IS HELD AGAINST THE DIGESTS THE COMPILED VAULT ITSELF CARRIES, AND A BUILD WITH NONE REFUSES', async () => {
      const otherDigest = {
        ...d,
        vault: { ...vaultModule, expectedVk: { ...VAULT_VK, payout: '00'.repeat(32) } }
      };
      /* RED WHEN: the vault is held against any copy of the digests but the compiled vault's own. */
      expect(await readVaultOnChain(otherDigest, vaultAndAccount(aVaultOfThisBuild(), null), VAULT)).toMatchObject({
        circuits: { circuit: 'payout' }
      });
      const none = { ...d, vault: { ...vaultModule, expectedVk: {} } };
      const read = await readVaultOnChain(none, vaultAndAccount(aVaultOfThisBuild(), null), VAULT);
      /* RED WHEN: a build that carries no digests checks nothing and passes every vault. */
      expect(onChain(read).circuits?.why).toMatch(/built without the digests of the vault's circuits/);
    });

    it("AN ACCOUNT ONE OF WHOSE CIRCUITS IS NOT THIS BUILD'S, ONE THE CHAIN DOES NOT HOLD, OR ONE NOT CHECKABLE HERE IS REFUSED", async () => {
      const other = await readVaultOnChain(
        withAccount,
        vaultAndAccount(
          aVaultOfThisBuild(),
          anAccountOfThisBuild({ setPolicy: flipped(keyOf('managed', 'setPolicy')) })
        ),
        VAULT,
        ACCOUNT
      );
      /* RED WHEN: the account's circuits are not checked - its vault then pays out on approvals its own circuits never asked for. */
      expect(other).toMatchObject({ circuits: null, accountCircuits: { circuit: 'setPolicy' } });
      const absent = await readVaultOnChain(withAccount, vaultAndAccount(aVaultOfThisBuild(), null), VAULT, ACCOUNT);
      /* RED WHEN: an account the chain holds no state for is passed as if its circuits were this build's. */
      expect(onChain(absent).accountCircuits?.why).toMatch(/the chain shows no company account/);
      const unchecked = await readVaultOnChain(
        d,
        vaultAndAccount(aVaultOfThisBuild(), anAccountOfThisBuild()),
        VAULT,
        ACCOUNT
      );
      /* RED WHEN: a worker that was not given the account's digests passes the account. */
      expect(onChain(unchecked).accountCircuits?.why).toMatch(/built without the digests of the account's circuits/);
    });

    it("THE ACCOUNT'S CIRCUITS THIS DEVICE HOLDS AN ACCOUNT TO ARE THE ONES THE SERVICE DEPLOYS IT WITH", () => {
      /* RED WHEN: a circuit a creation step or a plug-in puts on the account has no digest in this build, or the other way round - every account is then refused. */
      expect(Object.keys(ACCOUNT_VK).sort()).toEqual([...DEPLOYED_CIRCUITS, ...PLUGIN_CIRCUITS].sort());
    });

    it('A READ THAT NAMES NO ACCOUNT DOES NOT ASK FOR ONE, AND SAYS NOTHING OF ONE', async () => {
      const asked: string[] = [];
      const read = await readVaultOnChain(
        withAccount,
        vaultAndAccount(aVaultOfThisBuild(), anAccountOfThisBuild(), asked),
        VAULT
      );
      /* RED WHEN: a start or a rebuild, which name no account, reads one anyway. */
      expect(asked).not.toContain(`state of ${ACCOUNT.slice(0, 4)}`);
      expect('accountCircuits' in read).toBe(false);
    });

    it("THE PAGE'S ASK NAMES THE ACCOUNT AND THE WORKER CHECKS IT", async () => {
      const asked: string[] = [];
      const client = vaultBuilderOver(
        aWorkerOnThePageThread(async () =>
          workerDepsWith({
            accountExpectedVk: ACCOUNT_VK,
            chainSourceAt: () => vaultAndAccount(aVaultOfThisBuild(), anAccountOfThisBuild(), asked)
          })
        ),
        'undeployed'
      );
      const read = await client.vaultOnChain({ vault: VAULT, account: ACCOUNT, indexer: INDEXER });
      /* RED WHEN: the worker drops the account the page named, so the account is never checked. */
      expect(read).toMatchObject({ circuits: null, accountCircuits: null });
      expect(asked).toContain(`state of ${ACCOUNT.slice(0, 4)}`);
    });
  }
);

describe('A VAULT JUDGED BY TIME IS READ AT THE BLOCK WHOSE TIME WAS READ', () => {
  const TIME = 1_800_000_000_000;
  const PARAMETERS = SerializedLedgerParameters.fromBytes('v9', LedgerParameters.initialParameters().serialize());
  const reading = (block: { hash: string; time: number } | null, held: runtime.ContractState | null) => {
    const asked: string[] = [];
    const vaultAtABlock = async (vault: string) =>
      stateAtATimedBlock(
        async () => {
          asked.push('the newest block');
          return block;
        },
        {
          queryContractState: async (address, at) => {
            asked.push(`${address.slice(0, 4)} at ${at?.type === 'blockHash' ? at.blockHash : 'no block'}`);
            return held === null
              ? null
              : {
                  contractState: SerializedContractState.fromBytes('v9', held.serialize()),
                  protocolVersion: 1,
                  ledgerParameters: PARAMETERS
                };
          }
        },
        vault
      );
    return { asked, source: { ...anIndexer(aVault({ notes: [], started: false })), vaultAtABlock } };
  };

  it('names the block first, reads the vault as of it, and dates the read by that block', async () => {
    const { asked, source } = reading({ hash: 'b1', time: TIME }, aVault({ notes: [NOTE], started: true }));
    const read = await readVaultAtABlock(d, source, VAULT);
    /* RED WHEN: the state is read at whatever block is newest by then, so a payment that landed between is judged over. */
    expect(asked).toEqual(['the newest block', `${VAULT.slice(0, 4)} at b1`]);
    /* RED WHEN: the read is not dated, or is taken from the undated read beside it. */
    expect(read).toMatchObject({ onChain: true, blockTime: TIME });
    expect(read.onChain ? read.notes : []).toHaveLength(1);
    /* RED WHEN: the state is handed on as served, off which no public money can be read. */
    expect(read.onChain ? read.publicBalances : undefined).toEqual([]);
  });

  it('answers not held when no block is named or the block holds no vault, and refuses a reader without the dated read', async () => {
    expect(await readVaultAtABlock(d, reading(null, null).source, VAULT)).toEqual({ onChain: false });
    expect(await readVaultAtABlock(d, reading({ hash: 'b1', time: TIME }, null).source, VAULT)).toEqual({
      onChain: false
    });
    /* RED WHEN: a reader that cannot date its read answers an undated one, which nothing later can tell apart. */
    await expect(readVaultAtABlock(d, anIndexer(null), VAULT)).rejects.toThrow(/cannot read a vault at one block/u);
  });
});

describe('AN ACCOUNT AS IT STOOD WHEN A CONTRACT WAS MADE', () => {
  it('is read at the very block that holds the deploy, whose hash is asked for once', async () => {
    const chain: ChainOfActions = {
      [ACCOUNT]: [1, 6].map((height) => ({
        kind: 'ContractUpdate',
        height,
        state: aVault({ notes: [], started: height > 5 })
      })),
      [VAULT]: [{ kind: 'ContractDeploy', height: 5, state: aVault({ notes: [], started: false }) }]
    };
    const asked: string[] = [];
    const states = contractStatesOver(
      readerOver(() => chain),
      async (address) => {
        asked.push(address);
        if (asked.length === 1) throw new Error('the indexer did not answer');
        return '5'.padStart(64, '0');
      }
    );
    await expect(states.stateWhenDeployed(VAULT, ACCOUNT)).rejects.toThrow('did not answer');
    const then = await states.stateWhenDeployed(VAULT, ACCOUNT);
    /* RED WHEN: the account is read as it stands now, so who made a vault is judged by today's super admins. */
    expect(then?.serialize()).toEqual(chain[ACCOUNT]![0]!.state.serialize());
    expect(await states.stateWhenDeployed(VAULT, 'ee'.repeat(32))).toBeNull();
    /* RED WHEN: a block that could not be read is kept as the answer, or one that was read is asked for again. */
    expect(asked).toEqual([VAULT, VAULT]);
  });
});
