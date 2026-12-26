import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import * as contracts from '@midnightntwrk/midnight-js-contracts';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import * as midnightTypes from '@midnightntwrk/midnight-js-types';
import { sha256 } from '@noble/hashes/sha2.js';
import { provingKeysHere } from 'vaults-contracts/test/keys-on-disk';
import * as vaultModule from 'vaults-contracts/vault';
import { contractCallsOf } from 'vaults-core/midnight/contract-call-built.js';
import { accountModuleFor } from 'vaults-core/midnight/contract-modules.js';
import { transactionSettingsFor } from 'vaults-core/midnight/providers.js';
import type { Committee } from 'vaults-core/midnight/vault-committee.js';
import { keyFileAround } from 'vaults-core/testing/an-operation-holding.js';
import { type ChainOfActions, readerOver } from 'vaults-core/testing/served-state.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { contractStatesOver } from './contract-states-decoded.js';
import { vaultAsDeployed } from './vault-as-deployed.js';
import { buildVaultBornHeld, type VaultBuilderDeps } from './vault-builder.js';
import type { Provable } from './vault-proof-workers.js';
import { checkedAccountKeys } from './vault-worker-entry.js';

/* A vault built on the device, held by the company's committee from its first transaction, and read on a signer's device. */
const NET = 'undeployed';
const ACCOUNT = 'c0'.repeat(32);
const MANAGED = join(import.meta.dirname, '../../../contracts/managed-vault');
const KEYS = provingKeysHere();
const vk = (n: number) => L.signatureVerifyingKey(L.signingKeyFromBip340(new Uint8Array(32).fill(n)));
const committee: Committee = { committee: [vk(1), vk(2)].sort((a, b) => (a.value < b.value ? -1 : 1)), threshold: 2 };
const keyFile = async (c: string) => new Uint8Array(readFileSync(join(MANAGED, 'keys', `${c}.verifier`)));
const neverAsked: L.ProvingProvider = {
  check: async () => {
    throw new Error('asked to check');
  },
  prove: async () => {
    throw new Error('asked to prove');
  },
  lookupKey: async () => undefined
};
const deps = (): VaultBuilderDeps => ({
  ledger: L,
  runtimeState: runtime.ContractState,
  network: NET,
  contracts: contractCallsOf({
    contracts,
    types: midnightTypes,
    ledger: L,
    ContractState: runtime.ContractState,
    settingsFor: transactionSettingsFor,
    accountModuleFor
  }),
  compiled: CompiledContract.make('Vault', vaultModule.Contract).pipe(
    CompiledContract.withWitnesses({
      noteToSpend: () => {
        throw new Error('no');
      },
      nonceSecret: () => {
        throw new Error('no');
      }
    })
  ),
  zkConfig: new NodeZkConfigProvider(MANAGED),
  prove: async (handed: Provable) => {
    if (midnightTypes.LedgerTransaction.isLedgerTransaction(handed)) throw new Error('a deploy is not sealed');
    return handed.prove(neverAsked, L.CostModel.initialCostModel());
  }
});
/** The state a built deploy leaves at its own address, as the chain records it: what the indexer serves for the vault's deploy. */
const deployStateOf = (proven: Uint8Array): L.ContractState | undefined => {
  const [intent] = L.Transaction.deserialize('signature', 'proof', 'pre-binding', proven).intents?.values() ?? [];
  const [action] = intent?.actions ?? [];
  return action instanceof L.ContractDeploy ? action.initialState : undefined;
};
const MADE_AT = 5;
/** Those reads over a chain whose every contract was made in one block. */
const statesOver = (chain: ChainOfActions) =>
  contractStatesOver(
    readerOver(() => chain),
    async () => MADE_AT.toString(16).padStart(64, '0')
  );
/** The indexer the wallet names, standing in: it holds `deploys` by address, and nothing else. */
const chainHolding = (
  deploys: Record<string, Uint8Array>,
  now: Record<string, Uint8Array> = deploys,
  accountThen: Uint8Array | null = null
) => {
  const chain: Record<string, ChainOfActions[string]> = {};
  for (const [address, proven] of Object.entries(deploys)) {
    /* The vault's state now: by default the one its deploy left; with `now`, a state held as another build's deploy left it. */
    const since = now[address] === proven ? [] : [now[address]!];
    chain[address] = [
      { kind: 'ContractDeploy', height: MADE_AT, state: deployStateOf(proven)! },
      ...since.map((p) => ({ kind: 'ContractUpdate' as const, height: MADE_AT + 1, state: deployStateOf(p)! }))
    ];
  }
  if (accountThen !== null)
    chain[ACCOUNT] = [{ kind: 'ContractDeploy', height: MADE_AT, state: deployStateOf(accountThen)! }];
  return statesOver(chain);
};
const reader = (fetchKey = keyFile) => ({
  ledger: L,
  runtimeState: runtime.ContractState,
  vault: vaultModule,
  vaultKeys: checkedAccountKeys(fetchKey, vaultModule.expectedVk, sha256, 'the vault')
});

describe.skipIf(!KEYS)(
  'A VAULT READ AS IT WAS BORN [needs contracts/managed-vault/keys; `npm run compact:vault -- --full` builds them]',
  () => {
    let born: { address: string; proven: Uint8Array };
    let other: { address: string; proven: Uint8Array };
    beforeAll(async () => {
      born = await buildVaultBornHeld(deps(), { account: ACCOUNT, holders: committee });
      other = await buildVaultBornHeld(deps(), { account: ACCOUNT, holders: { committee: [vk(3)], threshold: 1 } });
    }, 120_000);
    const ask = (over: Partial<{ vault: string; account: string; holders: Committee; again: boolean }> = {}) => ({
      vault: born.address,
      account: ACCOUNT,
      holders: committee,
      ...over
    });
    const chain = () => chainHolding({ [born.address]: born.proven, [other.address]: other.proven });

    it("THE DEVICE'S OWN BUILD IS READ AS BORN HELD BY THE COMMITTEE IT WAS BUILT FOR", async () => {
      /* RED WHEN: the device's builder holds the vault by anything but the committee it was given, or writes anything into it. */
      expect(await vaultAsDeployed(reader(), ask(), chain())).toBeNull();
    });

    it('A DEPLOY ONE OF WHOSE CIRCUITS HIDES A SECOND KEY IN ITS OTHER SLOT IS REFUSED, AND THE CIRCUIT IS NAMED', async () => {
      const state = L.ContractState.deserialize(deployStateOf(born.proven)!.serialize());
      const op = state.operation('payout')!;
      op.verifierKey = keyFileAround('a key nobody compiled', 'older');
      state.setOperation('payout', op);
      const hidden = statesOver({ [born.address]: [{ kind: 'ContractDeploy', height: MADE_AT, state }] });
      /* RED WHEN: the deploy's circuits are judged by the one key the ledger's own reading shows. */
      expect(await vaultAsDeployed(reader(), ask(), hidden)).toMatch(
        /its 'payout' circuit is not the one this service's build compiled/
      );
    });

    it('A DEPLOY HELD BY OTHER KEYS, OR READ AGAINST ANOTHER COMMITTEE, ACCOUNT OR THRESHOLD, IS REFUSED', async () => {
      const held = /held from its first transaction by the company's committee/;
      /* RED WHEN: the deploy's own committee is believed rather than compared with the company's. */
      expect(await vaultAsDeployed(reader(), ask({ vault: other.address }), chain())).toMatch(held);
      expect(await vaultAsDeployed(reader(), ask({ holders: { ...committee, threshold: 1 } }), chain())).toMatch(held);
      expect(
        await vaultAsDeployed(
          reader(),
          ask({ holders: { committee: [...committee.committee].reverse(), threshold: 2 } }),
          chain()
        )
      ).toMatch(held);
      /* RED WHEN: the account the vault is pinned to is not compared. */
      expect(await vaultAsDeployed(reader(), ask({ account: 'd0'.repeat(32) }), chain())).toMatch(
        /pinned to a different company's account/
      );
    });

    it("THE DEPLOY READ IS THE ONE THE CHAIN HOLDS AT THE VAULT'S OWN ADDRESS, AND AN ADDRESS WITH NONE IS NO VAULT", async () => {
      /* RED WHEN: a vault is read from a deploy at another address than its own. */
      expect(await vaultAsDeployed(reader(), ask(), chainHolding({ [born.address]: other.proven }))).toMatch(
        /held from its first transaction by the company's committee/
      );
      /* RED WHEN: an address the chain holds no deploy for is read as a vault born held. */
      expect(await vaultAsDeployed(reader(), ask(), chainHolding({}))).toMatch(
        /the chain holds no deploy at this vault's address/
      );
    });

    it('FOR MONEY, IS HELD TO THE SUPER ADMINS THE ACCOUNT HAD WHEN IT WAS MADE, WHOEVER THEY ARE NOW', async () => {
      const forMoney = { vault: born.address, account: ACCOUNT, holders: 'at-its-deploy' as const };
      const deploys = { [born.address]: born.proven, [other.address]: other.proven };
      const accountThen = (held: Uint8Array | null) => chainHolding(deploys, deploys, held);
      /* RED WHEN: a vault made before a change of super admins takes no more money. */
      expect(await vaultAsDeployed(reader(), forMoney, accountThen(born.proven))).toBeNull();
      /* RED WHEN: a vault somebody else made and the account adopted later is paid into. */
      expect(await vaultAsDeployed(reader(), forMoney, accountThen(other.proven))).toMatch(
        /held from its first transaction by the company's committee/
      );
      expect(await vaultAsDeployed(reader(), forMoney, accountThen(null))).toMatch(
        /the company's account was not on the chain, held by its super admins, when this vault was made/
      );
      /* RED WHEN: a reader that cannot say who held the account then is taken as saying it was the company. */
      const { stateWhenDeployed: _cannot, ...cannotSay } = chain();
      await expect(vaultAsDeployed(reader(), forMoney, cannotSay)).rejects.toThrow(/cannot read who held/);
    });

    it('IS NEVER BUILT FOR A COMMITTEE THE ONE INSTALL RULE REFUSES', async () => {
      /* RED WHEN: the device builds a vault whose committee lists a key twice, or whose threshold is outside its keys. */
      const [first] = committee.committee;
      await expect(
        buildVaultBornHeld(deps(), { account: ACCOUNT, holders: { committee: [first!, first!], threshold: 2 } })
      ).rejects.toThrow(/are the same key/);
      await expect(
        buildVaultBornHeld(deps(), { account: ACCOUNT, holders: { ...committee, threshold: 0 } })
      ).rejects.toThrow(/not a whole number of at least one/);
      await expect(
        buildVaultBornHeld(deps(), {
          account: ACCOUNT,
          holders: { ...committee, threshold: committee.committee.length + 1 }
        })
      ).rejects.toThrow(/can never be met/);
    });

    it("IS READ AGAINST THIS BUILD'S KEYS ONLY: A SERVED KEY THAT IS NOT THIS BUILD'S STOPS THE READ", async () => {
      const swapped = async (c: string) => (c === 'payout' ? keyFile('deposit') : keyFile(c));
      /* RED WHEN: the keys the deploy is compared with are taken as served, unchecked. */
      await expect(vaultAsDeployed(reader(swapped), ask(), chain())).rejects.toThrow(
        "the verifying key served for the vault's payout circuit is not this build's"
      );
    });

    it('A VAULT ADOPTED AGAIN IS HELD BY THE COMMITTEE THE COMPANY HOLDS NOW, SO A CHANGE OF SUPER ADMINS SINCE ITS DEPLOY STRANDS NOTHING', async () => {
      const moved = { committee: [vk(3)], threshold: 1 };
      /* The super admins changed: the vault, born held by the first committee, is held now as the change left it. */
      const changed = chainHolding({ [born.address]: born.proven }, { [born.address]: other.proven });
      /* RED WHEN: a retired vault adopted again is held to its deploy's committee, which no change since can match. */
      expect(await vaultAsDeployed(reader(), ask({ holders: moved, again: true }), changed)).toBeNull();
      /* RED WHEN: a first adoption is no longer held to its deploy's committee. */
      expect(await vaultAsDeployed(reader(), ask({ holders: moved }), changed)).toMatch(
        /held from its first transaction by the company's committee/
      );
      /* RED WHEN: a vault held now by other keys than the company's is adopted again, or refused without saying what clears it. */
      expect(await vaultAsDeployed(reader(), ask({ holders: moved, again: true }), chain())).toMatch(
        /held now by other keys, or at another threshold, than your company's super admins hold\. Have the super admins make their change again.*then adopt it again\.$/
      );
      /* RED WHEN: the account a vault adopted again is pinned to is not compared. */
      expect(
        await vaultAsDeployed(reader(), ask({ holders: moved, again: true, account: 'd0'.repeat(32) }), changed)
      ).toMatch(/pinned to a different company's account/);
    });
  }
);
