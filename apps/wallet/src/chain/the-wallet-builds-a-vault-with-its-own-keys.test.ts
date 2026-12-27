import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as L from '@midnightntwrk/ledger-v9';
import { identityFromWords, newWords } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { keysOnDisk, provingKeysHere, walletKeysProblems } from 'vaults-contracts/test/keys-on-disk';
import { deadlineOf } from 'vaults-core/midnight/intent-lifetime.js';
import { VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { readVaultDeploy } from 'vaults-core/wiring/deploy-and-handover-submission.js';
import { answeredTo } from 'vaults-web-shared/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { answerVaultAsk } from 'vaults-web-shared/vault-worker-entry.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { ProverThread } from './a-proving-thread-for-the-wallets-tests.test-support.js';
import { VAULT_CIRCUITS_THE_WALLET_DEPLOYS, VAULT_CIRCUITS_THE_WALLET_PROVES } from './account-circuits.js';
import { makePinnedKeyMaterialProvider, VAULT_KEYS_FOLDER } from './key-material.js';
import { keptProvers } from './proving.js';
import { vaultBuilderDeps } from './vault-builder.js';
import { vaultDeployExpected } from './vault-deploy-expected.js';

/* The wallet builds a vault from its pinned keys and serves its prover only the vault's own, never a swapped one. */

const ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const VAULT_KEYS = join(ROOT, 'contracts', 'managed-vault', 'keys');
const ACCOUNT_KEYS = join(ROOT, 'contracts', 'managed', 'keys');
const WALLET_KEYS = join(ROOT, 'apps', 'wallet', 'public', 'keys');
const NET = 'undeployed';
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

/** Whether this run has the compiled keys: false only in a run declared to have none. */
const KEYS_HERE = provingKeysHere();
if (!KEYS_HERE)
  console.log(`  NOT CHECKED HERE: the wallet did not build a vault with its own keys, because ${keysOnDisk().why}`);

const fetchFrom =
  (swap: Readonly<Record<string, Uint8Array>> = {}): typeof fetch =>
  async (input) => {
    const file = String(input).replace(/^\/keys\//u, '');
    const swapped = swap[file];
    if (swapped !== undefined) return new Response(new Uint8Array(swapped));
    const at = join(WALLET_KEYS, file);
    return existsSync(at) ? new Response(new Uint8Array(readFileSync(at))) : new Response('none', { status: 404 });
  };
const store = () => {
  const kept = new Map<string, Uint8Array>();
  return {
    get: async (p: string) => kept.get(p)?.slice() ?? null,
    put: async (p: string, b: Uint8Array) => {
      kept.set(p, b.slice());
    },
    remove: async (p: string) => {
      kept.delete(p);
    }
  };
};

describe.skipIf(!KEYS_HERE)(
  'THE WALLET BUILDS A VAULT WITH ITS OWN KEYS [needs the compiled vault keys in contracts/managed-vault/keys, the compiled account keys in contracts/managed/keys, and both in the wallet: `npm run compact`, `npm run compact:vault -- --full`, then `npm run vendor-keys:account`, which runs vendor-keys --account]',
  () => {
    /* In a run with keys, a wallet key missing or stale is a failure naming it, never a stand-down. */
    beforeAll(() => expect(walletKeysProblems(), 'the wallet serves keys this build did not compile').toEqual([]));
    const committee = committeeKeyFor(identityFromWords(newWords()), companyLabelFrom('co_' + '7'.repeat(64)));
    const ACCOUNT = 'ab'.repeat(32);

    it("a vault born held by the company is built from the wallet's pinned keys, and its deploy installs exactly this build's", async () => {
      // RED WHEN: the wallet builds a vault from keys it did not pin, or keys not of this build's vault, so the chain holds another vault's circuits
      const { expectedVk: vaultVk } = await import('vaults-contracts/vault');
      const deps = vaultBuilderDeps({
        keyMaterial: { fetchFn: fetchFrom(), cache: store() },
        provers: keptProvers(() => new ProverThread())
      });
      const answer = answeredTo(
        await answerVaultAsk(deps, {
          id: 1,
          network: NET,
          ask: 'born-held-vault',
          account: ACCOUNT,
          holders: { committee: [{ tag: committee.tag, value: committee.value }], threshold: 1 }
        }),
        'born-held-vault'
      );
      const tx = L.Transaction.deserialize<L.SignatureEnabled, L.Proof, L.PreBinding>(
        'signature',
        'proof',
        'pre-binding',
        Buffer.from(answer.tx, 'base64')
      );
      const deploy = [...(tx.intents?.values() ?? [])][0]!.actions.find(
        (a): a is L.ContractDeploy => a instanceof L.ContractDeploy
      );
      if (deploy === undefined) throw new Error('the wallet built no deploy of a vault');
      expect(String(deploy.address).toLowerCase()).toBe(answer.vault);
      for (const c of VAULT_CIRCUITS) {
        expect(sha(deploy.initialState.operation(c)!.verifierKey), c).toBe(
          sha(new Uint8Array(readFileSync(join(VAULT_KEYS, `${c}.verifier`))))
        );
      }
      // RED WHEN: the wallet refuses, before asking for a fee, the very vault it built, or sends one held by somebody else
      const holders = { committee: [{ tag: committee.tag, value: committee.value }], threshold: 1 };
      const expected = (account: string) =>
        vaultDeployExpected(
          { account, holders },
          makePinnedKeyMaterialProvider({
            fetchFn: fetchFrom(),
            cache: store(),
            vaultVerifiers: VAULT_CIRCUITS_THE_WALLET_DEPLOYS,
            compiledVaultVerifierKeys: vaultVk
          })
        );
      expect(readVaultDeploy(tx, await expected(ACCOUNT))).toEqual({ vault: answer.vault });
      expect(readVaultDeploy(tx, await expected('ad'.repeat(32)))).toMatchObject({
        refusal: expect.stringMatching(/pinned to a different company's account/u)
      });
      const ends = deadlineOf(tx);
      // RED WHEN: until when the vault can land is not what its own bytes say, so it is taken for lost while it may land
      expect(answer.landsBy).toBe(ends);
      // RED WHEN: the proving key the wallet serves for the vault's first secret is not the vault's own, at the vault's own location
      const vk = new Uint8Array(readFileSync(join(VAULT_KEYS, 'setNonceSecret.verifier')));
      const keys = makePinnedKeyMaterialProvider({
        fetchFn: fetchFrom(),
        cache: store(),
        vaultCircuits: VAULT_CIRCUITS_THE_WALLET_PROVES,
        compiledVaultVerifierKeys: vaultVk
      });
      const served = await keys.lookupKey(`contract:${answer.vault}/setNonceSecret?vk=${sha(vk)}`);
      expect(sha(served!.proverKey)).toBe(sha(new Uint8Array(readFileSync(join(VAULT_KEYS, 'setNonceSecret.prover')))));
    }, 300_000);

    it("the proving key the wallet serves for the account's approval that setting a vault's secret asks for is the account's own", async () => {
      // RED WHEN: the wallet holds no pinned key for the account call setting a vault's first secret makes, so creating a vault stops there
      const accountVk = (await import('vaults-contracts/account')).expectedVk;
      const keys = makePinnedKeyMaterialProvider({
        fetchFn: fetchFrom(),
        cache: store(),
        vaultCircuits: VAULT_CIRCUITS_THE_WALLET_PROVES,
        compiledVerifierKeys: accountVk
      });
      const vk = new Uint8Array(readFileSync(join(ACCOUNT_KEYS, 'approveVaultChange.verifier')));
      const served = await keys.lookupKey(`contract:${ACCOUNT}/approveVaultChange?vk=${sha(vk)}`);
      expect(sha(served!.proverKey)).toBe(
        sha(new Uint8Array(readFileSync(join(ACCOUNT_KEYS, 'approveVaultChange.prover'))))
      );
    }, 300_000);

    it("the proving key the wallet serves for a private deposit into the vault is the vault's own, and a swapped one is refused", async () => {
      // RED WHEN: the wallet proves a private deposit with no pinned key of its own, so the deposit is built anywhere but the wallet
      expect(VAULT_CIRCUITS_THE_WALLET_PROVES).toContain('deposit');
      const compiled = (await import('vaults-contracts/vault')).expectedVk;
      const vk = new Uint8Array(readFileSync(join(VAULT_KEYS, 'deposit.verifier')));
      const VAULT = 'cd'.repeat(32);
      const keys = makePinnedKeyMaterialProvider({
        fetchFn: fetchFrom(),
        cache: store(),
        vaultCircuits: VAULT_CIRCUITS_THE_WALLET_PROVES,
        compiledVaultVerifierKeys: compiled
      });
      const served = await keys.lookupKey(`contract:${VAULT}/deposit?vk=${sha(vk)}`);
      expect(sha(served!.proverKey)).toBe(sha(new Uint8Array(readFileSync(join(VAULT_KEYS, 'deposit.prover')))));
      // RED WHEN: a deposit prover served that the wallet's pins do not vouch for is used to prove
      const swapped = makePinnedKeyMaterialProvider({
        fetchFn: fetchFrom({ [`${VAULT_KEYS_FOLDER}/deposit.prover`]: new Uint8Array([1, 2, 3]) }),
        cache: store(),
        vaultCircuits: VAULT_CIRCUITS_THE_WALLET_PROVES,
        compiledVaultVerifierKeys: compiled
      });
      await expect(swapped.lookupKey(`contract:${VAULT}/deposit?vk=${sha(vk)}`)).rejects.toThrow();
    }, 300_000);

    it('a vault verifier key served that is not the pinned one is refused, and no vault is built', async () => {
      // RED WHEN: a key served to the wallet that its pins do not vouch for is built into a vault
      const deps = vaultBuilderDeps({
        keyMaterial: {
          fetchFn: fetchFrom({ [`${VAULT_KEYS_FOLDER}/deposit.verifier`]: new Uint8Array([1, 2, 3]) }),
          cache: store()
        }
      });
      const said = await answerVaultAsk(deps, {
        id: 2,
        network: NET,
        ask: 'born-held-vault',
        account: ACCOUNT,
        holders: { committee: [{ tag: committee.tag, value: committee.value }], threshold: 1 }
      }).then(
        () => 'built',
        (e: unknown) => {
          const chain: string[] = [];
          for (let at: unknown = e; at !== undefined && at !== null; at = at instanceof Error ? at.cause : undefined) {
            chain.push(at instanceof Error ? at.message : String(at));
            if (chain.length > 8) break;
          }
          return chain.join(' / ');
        }
      );
      expect(said).not.toBe('built');
      expect(said).toMatch(/deposit/u);
    }, 300_000);
  }
);
