import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as L from '@midnightntwrk/ledger-v9';
import { computeSha256Hex } from '@midnightntwrk/midnight-js-utils';
import { operationsFromContractState, releasedVersionOf } from 'midnight-identity/profile/contract-keys';
import {
  type KeySlot,
  RELEASED_CONTRACTS,
  RELEASED_VERSIONS,
  type SlotDigests
} from 'midnight-identity/wallet/released-versions';
import { CONTRACT_TABLE } from 'vaults-contracts/contract-sources';
import { provingKeysHere, walletKeysProblems } from 'vaults-contracts/test/keys-on-disk';
import {
  UNRELEASED_DIGESTS_FILE,
  unreleasedDigestsOf,
  unreleasedDigestsText
} from 'vaults-contracts/test/the-unreleased-digests';
import { PLUGIN_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { describe, expect, it } from 'vitest';

import { everyCompiledCircuit, parametersNeeded } from '../../src/server/proving-parameters-needed.js';
import { everyOtherCircuit, sizesToVendor } from './scripts/vendor-network-keys.mjs';
import { KEYS_DIR } from './scripts/vendor-places.mjs';
import { accountKeyDigests } from './this-builds-account-keys.js';

/* The newest released entry equals the compiled keys of every contract in the table, and the wallet's creation digests. */
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const keysOf = (contract: keyof typeof CONTRACT_TABLE) => join(ROOT, CONTRACT_TABLE[contract].compiled, 'keys');
/** Whether this run has the compiled keys: false only in the checks' job that builds none. */
const KEYS_HERE = provingKeysHere();
const SLOT_OF_HEADER: Record<string, KeySlot> = {
  'midnight:verifier-key[v6]:': 'v2',
  'midnight:verifier-key[v7]:': 'v3'
};
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const keyFiles = (contract: keyof typeof CONTRACT_TABLE) =>
  readdirSync(keysOf(contract))
    .filter((f) => f.endsWith('.verifier'))
    .sort()
    .map((f) => [f.slice(0, -'.verifier'.length), new Uint8Array(readFileSync(join(keysOf(contract), f)))] as const);

/** One contract's compiled keys as the released list writes them: each circuit's digest, under the slot its file's header names. */
const builtDigests = (contract: keyof typeof CONTRACT_TABLE): Record<string, SlotDigests> =>
  Object.fromEntries(
    keyFiles(contract).map(([circuit, file]) => {
      const slot = SLOT_OF_HEADER[new TextDecoder().decode(file.slice(0, 26))];
      if (slot === undefined) throw new Error(`${contract} ${circuit}'s key file names no slot the ledger has`);
      return [circuit, { [slot]: sha(file) }];
    })
  );

const NEWEST = RELEASED_VERSIONS[0]!;
const PLUGINS: Readonly<Record<string, readonly string[]>> = { account: PLUGIN_CIRCUITS };
const split = (contract: keyof typeof CONTRACT_TABLE) => {
  const all = Object.entries(builtDigests(contract));
  const later = PLUGINS[contract] ?? [];
  return {
    keys: Object.fromEntries(all.filter(([c]) => !later.includes(c))),
    plugins: Object.fromEntries(all.filter(([c]) => later.includes(c)))
  };
};
const manifestOf = (contract: keyof typeof CONTRACT_TABLE) =>
  computeSha256Hex(
    new Uint8Array(readFileSync(join(ROOT, CONTRACT_TABLE[contract].compiled, 'compiler', 'contract-manifest.json')))
  );

describe.skipIf(!KEYS_HERE)(
  "THE NEWEST RELEASED VERSION IS THIS BUILD [needs every contract's compiled keys and the wallet's copies: `npm run compact`, `npm run compact:vault -- --full`, then `npm run vendor-keys:account`]",
  () => {
    it('HOLDS EXACTLY THE COMPILED KEYS OF EVERY CONTRACT THE CONTRACT TABLE NAMES, CIRCUIT BY CIRCUIT AND SLOT BY SLOT', () => {
      /* RED WHEN: a contract is added to the table and the released list does not release it. */
      expect([...RELEASED_CONTRACTS].sort()).toEqual(Object.keys(CONTRACT_TABLE).sort());
      /* RED WHEN: a key is rebuilt, a circuit added or removed, and the newest entry is not written again. */
      for (const contract of RELEASED_CONTRACTS) {
        const { keys, plugins } = split(contract);
        expect(NEWEST.keys[contract], contract).toEqual(keys);
        /* RED WHEN: a plug-in is released as a creation key, or a built plug-in is missing from the release. */
        expect(NEWEST.plugins?.[contract] ?? {}, `${contract} plug-ins`).toEqual(plugins);
      }
    });

    it("IS WRITTEN FROM THE COMPILER MANIFESTS ON DISK: THE UNRELEASED DIGESTS ARE THE GENERATOR'S OUTPUT, BYTE FOR BYTE", () => {
      /* RED WHEN: a contract is compiled again and the unreleased version is not written again, or the file is edited by hand. */
      expect(readFileSync(join(ROOT, UNRELEASED_DIGESTS_FILE), 'utf8')).toBe(
        unreleasedDigestsText(unreleasedDigestsOf())
      );
    });

    it('PINS THE MANIFEST EACH CONTRACT WAS BUILT WITH, THE ONE THE SERVICE READS ITS ARTEFACTS THROUGH', () => {
      /* RED WHEN: the release names no manifest digest, or one this build's compile did not write. */
      for (const contract of RELEASED_CONTRACTS)
        expect(NEWEST.manifests?.[contract], contract).toBe(manifestOf(contract));
    });

    it("IS WHAT THE WALLET CHECKS A COMPANY'S CREATION AGAINST: THE DIGESTS IT IS BUILT WITH ARE THE ENTRY'S", () => {
      const built = accountKeyDigests(ROOT);
      expect(built.missing).toBeNull();
      /* RED WHEN: the wallet's built-in creation digests and the released list's newest account keys part. */
      expect(Object.fromEntries([...built.first, ...built.later].map(([c, d]) => [c, { v3: d }]))).toEqual(
        NEWEST.keys.account
      );
    });

    it("A CONTRACT HOLDING EXACTLY THIS BUILD'S KEYS IS THE NEWEST VERSION, AND ONE MORE KEY IN THE OTHER SLOT MAKES IT NONE", () => {
      const state = new L.ContractState();
      const hidden = new L.ContractState();
      for (const [circuit, file] of keyFiles('registry')) {
        const op = new L.ContractOperation();
        op.verifierKey = file;
        state.setOperation(circuit, op);
        const extra = L.ContractOperation.deserialize(op.serialize());
        extra.verifierKey = Uint8Array.from([
          ...new TextEncoder().encode('midnight:verifier-key[v6]:'),
          4 << 2,
          1,
          2,
          3,
          4
        ]);
        hidden.setOperation(circuit, extra);
      }
      expect(releasedVersionOf(operationsFromContractState(state, 'a1'), 'registry')).toMatchObject({
        released: true,
        version: NEWEST.version
      });
      /* RED WHEN: a key put beside this build's, in the slot the ledger's own reading does not show, passes as released. */
      expect(releasedVersionOf(operationsFromContractState(hidden, 'a1'), 'registry').released).toBe(false);
    });

    it('SERVES A PARAMETER FOR EVERY SIZE THE CIRCUITS OF THIS BUILD NEED, THE SMALLEST CIRCUIT INCLUDED', async () => {
      const at = (c: keyof typeof CONTRACT_TABLE) => join(ROOT, CONTRACT_TABLE[c].compiled);
      const listed = everyCompiledCircuit({ compiled: at('vault'), account: at('account') });
      const { needs, unread } = await parametersNeeded(
        everyOtherCircuit({ listed, repoRoot: ROOT, keysDir: KEYS_DIR })
      );
      /* RED WHEN: a circuit's size cannot be read, so the parameter it needs is never vendored. */
      expect(unread).toEqual([]);
      const smallest = Math.min(...needs.keys());
      const { sizes } = sizesToVendor({ needs: [...needs.keys()], asked: null });
      /* RED WHEN: the sizes vendored leave out the smallest a compiled circuit needs. */
      expect(sizes[0]).toBe(smallest);
      /* RED WHEN: the wallet serves no parameter for a size a circuit it may prove needs. */
      expect(sizes.filter((k) => !existsSync(join(KEYS_DIR, `bls_midnight_2p${k}`)))).toEqual([]);
      // A size is found only by laying its circuit out, and every circuit is read: 89 s alone, 135 s beside two proofs on
      // two processors.
    }, 600_000);

    it('SERVES THE KEYS THIS BUILD COMPILED, AND REFUSES COPIES AN EARLIER COMPILE MADE', () => {
      /* RED WHEN: the wallet serves keys this build did not compile (`npm run vendor-keys:account` copies them). */
      expect(walletKeysProblems()).toEqual([]);
      const dir = mkdtempSync(join(tmpdir(), 'wallet-keys-'));
      const put = (file: string, bytes: string) => {
        mkdirSync(dirname(join(dir, file)), { recursive: true });
        writeFileSync(join(dir, file), bytes);
      };
      /* The same size as the right one, so only its bytes tell them apart. */
      put(
        'vault/keys/setConverter.verifier',
        'x'.repeat(statSync(join(KEYS_DIR, 'vault/keys/setConverter.verifier')).size)
      );
      put('vault/compiler/contract-manifest.json', '{}');
      const problems = walletKeysProblems(dir);
      /* RED WHEN: a served key, or a manifest, an earlier compile made passes the gate. */
      expect(problems).toContain(
        `${join(dir, 'vault/keys/setConverter.verifier')} is stale: it is not the file this build's compile certifies`
      );
      expect(problems).toContain(
        `${join(dir, 'vault/compiler/contract-manifest.json')} is stale: it is not the manifest this build's compile wrote`
      );
      /* RED WHEN: a key the wallet serves and was never copied passes the gate. */
      expect(problems).toContain(`${join(dir, 'account/keys/propose.prover')} is not vendored`);
      rmSync(dir, { recursive: true });
    });
  }
);
