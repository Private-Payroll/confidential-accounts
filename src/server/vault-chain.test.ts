/** The service's chain reader, handed vault states as the indexer hands them over: this build's own, and one a field
 * short as an earlier build's reads. The indexer named here is not there, so nothing is asked of one. */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ChargedState, ContractState, createConstructorContext, StateValue } from '@midnight-ntwrk/compact-runtime';
import { ZkArtifactIntegrityError } from '@midnightntwrk/midnight-js-utils';
import { foundedAndSealed, FOUNDING_SEALING_KEY, seatLeaves } from 'vaults-contracts/test/a-founding-seat-that-sealed';
import { provingKeysHere } from 'vaults-contracts/test/keys-on-disk';
import { privateStateFor } from 'vaults-contracts/test/simulator';
import { Contract } from 'vaults-contracts/vault';
import { toHex } from 'vaults-core/core/crypto.js';
import { VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import { accountVerifierKeysIn, vaultVerifierKeysIn } from 'vaults-core/midnight/verifier-keys.js';
import { describe, expect, it, vi } from 'vitest';

import { accountCreationExpectationsIn, vaultChainFromTheIndexer } from './vault-chain.js';

const runsNoWitness = (): never => {
  throw new Error('no circuit runs here');
};
const built = await new Contract<object>({ noteToSpend: runsNoWitness, nonceSecret: runsNoWitness }).initialState(
  createConstructorContext({}, '0'.repeat(64)),
  { bytes: new Uint8Array(32) }
);
const thisBuilds = built.currentContractState;
/* The same ledger with its last field gone: the last of the compiler's groups of fields, one field shorter. */
const groups = thisBuilds.data.state.asArray()!.map((group) => group.asArray()!);
const fields = groups.reduce((n, group) => n + group.length, 0);
let fewer = StateValue.newArray();
groups.forEach((group, at) => {
  let kept = StateValue.newArray();
  for (const f of at === groups.length - 1 ? group.slice(0, -1) : group) kept = kept.arrayPush(f);
  fewer = fewer.arrayPush(kept);
});
const anotherBuilds = new ContractState();
anotherBuilds.data = new ChargedState(fewer);

const HAS_KEYS = provingKeysHere();

const chain = await vaultChainFromTheIndexer({
  url: 'http://127.0.0.1:9/nothing-here',
  wsUrl: 'ws://127.0.0.1:9/nothing-here'
});

describe("THE CHAIN READER'S CHECK OF A VAULT'S SHAPE", () => {
  it("passes this build's own vault", async () => {
    /* RED WHEN: the check refuses the shape this build deploys - every signer's device then refuses every private raise. */
    await expect(chain.ledgerIsThisBuilds!(thisBuilds)).resolves.toBeUndefined();
    expect(chain.notesOf(thisBuilds)).toEqual([]);
  });

  it('refuses a vault whose ledger holds a field fewer, saying how it differs', async () => {
    /* RED WHEN: the check is missing or passes anything - a device then compares its record with some other field. */
    await expect(chain.ledgerIsThisBuilds!(anotherBuilds)).rejects.toThrow(
      new RegExp(`${fields - 1} ledger fields`, 'u')
    );
  });
});

describe("THE CHAIN READER'S LIST OF THE VAULTS A COMPANY'S ACCOUNT HOLDS", () => {
  it('SAYS THE CHAIN COULD NOT BE ASKED, NEVER THAT THE ACCOUNT LISTS NO VAULT', async () => {
    /* RED WHEN: an indexer that does not answer is read as an account listing no vault. */
    await expect(chain.accountVaults!('ab'.repeat(32))).rejects.toThrow(/could not be asked which vaults/);
  });
});

describe("THE CHAIN READER'S LOOKUP OF THE TRANSACTION THAT CREATED AN OUTPUT", () => {
  it('SAYS THE CHAIN COULD NOT BE ASKED, NEVER THAT NO TRANSACTION CREATED IT', async () => {
    /* RED WHEN: an indexer that does not answer is read as an empty history - a payment on its way is then let go. */
    await expect(chain.createdBy!('ab'.repeat(32), 'cd'.repeat(32))).rejects.toThrow(/could not be asked/);
  });
});

describe("THE CHAIN READER'S ACCOUNT AT ONE BLOCK, WHICH A RAISE OR AN APPROVAL IS BUILT ON", () => {
  it('READS THE ACCOUNT AT THE BLOCK THE INDEXER NAMES FIRST AND HANDS EACH STATE OVER AS BASE64 OF ITS BYTES', async () => {
    const held = 'c0'.repeat(32);
    const asked: string[] = [];
    const bytes = (s: string) => ({ serialize: () => new TextEncoder().encode(s) });
    vi.resetModules();
    vi.doMock('vaults-core/midnight/providers.js', async (original) => ({
      ...(await original<object>()),
      publicDataProviderAt: async () => ({
        queryBlock: async () => {
          asked.push('block');
          return { hash: 'b7'.repeat(32) };
        },
        queryZSwapAndContractState: async (address: string, at: { blockHash: string }) => {
          asked.push(`${address.slice(0, 4)} at ${at.blockHash.slice(0, 4)}`);
          return address === held
            ? {
                contractState: bytes('account'),
                ledgerParameters: bytes('parameters'),
                zswapChainState: bytes('zswap')
              }
            : null;
        }
      })
    }));
    try {
      const { vaultChainFromTheIndexer: over } = await import('./vault-chain.js');
      const read = await over({ url: 'http://127.0.0.1:9/nothing-here', wsUrl: 'ws://127.0.0.1:9/nothing-here' });
      const b64 = (s: string) => Buffer.from(s).toString('base64');
      /* RED WHEN: the state a call is built on crosses as anything but the block and base64 of the account and the parameters read at it. */
      expect(await read.accountCallState!(held)).toEqual({
        blockHash: 'b7'.repeat(32),
        accountState: b64('account'),
        parameters: b64('parameters')
      });
      /* RED WHEN: the account is read at any moment but the block named first. */
      expect(asked).toEqual(['block', 'c0c0 at b7b7']);
      /* RED WHEN: an account the chain does not hold at that block is answered as an account. */
      expect(await read.accountCallState!('ab'.repeat(32))).toBeNull();
    } finally {
      vi.doUnmock('vaults-core/midnight/providers.js');
      vi.resetModules();
    }
  });
});

describe("THE CHAIN READER'S VAULT AND ACCOUNT AT ONE BLOCK, WHICH A STEP OUT OF THE VAULT IS BUILT ON", () => {
  it('READS BOTH CONTRACTS AT THE BLOCK THE INDEXER NAMES FIRST AND HANDS EACH STATE OVER AS BASE64 OF ITS BYTES', async () => {
    const vault = 'ab'.repeat(32);
    const account = 'c0'.repeat(32);
    const asked: string[] = [];
    const bytes = (s: string) => ({ serialize: () => new TextEncoder().encode(s) });
    vi.resetModules();
    vi.doMock('vaults-core/midnight/providers.js', async (original) => ({
      ...(await original<object>()),
      publicDataProviderAt: async () => ({
        queryBlock: async () => {
          asked.push('block');
          return { hash: 'b7'.repeat(32) };
        },
        queryZSwapAndContractState: async (address: string, at: { blockHash: string }) => {
          asked.push(`tree, state and parameters of ${address.slice(0, 4)} at ${at.blockHash.slice(0, 4)}`);
          return address === vault
            ? { contractState: bytes('vault'), ledgerParameters: bytes('parameters'), zswapChainState: bytes('zswap') }
            : null;
        },
        queryContractState: async (address: string, at: { blockHash: string }) => {
          asked.push(`state of ${address.slice(0, 4)} at ${at.blockHash.slice(0, 4)}`);
          return address === account ? { contractState: bytes('account') } : null;
        }
      })
    }));
    try {
      const { vaultChainFromTheIndexer: over } = await import('./vault-chain.js');
      const read = await over({ url: 'http://127.0.0.1:9/nothing-here', wsUrl: 'ws://127.0.0.1:9/nothing-here' });
      const b64 = (s: string) => Buffer.from(s).toString('base64');
      /* RED WHEN: a step is built on anything but the block and base64 of the vault, the tree, the parameters and the account read at it. */
      expect(await read.payoutState!(vault, account)).toEqual({
        blockHash: 'b7'.repeat(32),
        vaultState: b64('vault'),
        zswapState: b64('zswap'),
        parameters: b64('parameters'),
        accountState: b64('account')
      });
      /* RED WHEN: either contract is read at any moment but the block named first. */
      expect(asked).toEqual(['block', 'tree, state and parameters of abab at b7b7', 'state of c0c0 at b7b7']);
      /* RED WHEN: a vault or an account the chain does not hold at that block is answered as a state to build on. */
      expect([await read.payoutState!(account, account), await read.payoutState!(vault, vault)]).toEqual([null, null]);
    } finally {
      vi.doUnmock('vaults-core/midnight/providers.js');
      vi.resetModules();
    }
  });
});

describe('A COMPANY THE SERVICE READS FINISHED STAYS FINISHED', () => {
  const [F, B, C, D] = [privateStateFor(1), privateStateFor(2), privateStateFor(3), privateStateFor(4)];
  const expected = accountCreationExpectationsIn(fileURLToPath(new URL('../..', import.meta.url)));
  const finished = (sim: Awaited<ReturnType<typeof foundedAndSealed>>) =>
    expected.foundingSealed(sim.contractStateForCall, toHex(sim.leafOf(F)));

  it('ONCE THE FOUNDING SEAT HAS SEALED, ITS REMOVAL OR RESEAT LEAVES THE COMPANY FINISHED', async () => {
    const removed = await foundedAndSealed([F, B, C]);
    expect(await finished(removed)).toBe(true);
    await seatLeaves(removed, F, [B, C]);
    /* RED WHEN: the founding seat's removal, which drops its key and wrap, reads the company as unfinished again. */
    expect(await finished(removed)).toBe(true);
    const reseated = await foundedAndSealed([F, B, C]);
    await seatLeaves(reseated, F, [B, C], D);
    /* RED WHEN: the founding seat reseated to another leaf reads the company as unfinished again. */
    expect(await finished(reseated)).toBe(true);
  });

  it('A FOUNDING SEAT WHOSE PUBLISHED KEY THE SEAL CANNOT USE HAS NOT SEALED', async () => {
    const bad = new Uint8Array(FOUNDING_SEALING_KEY.length).fill(0xff);
    /* RED WHEN: a key the seal's own encapsulation refuses counts as the founding seat's published key. */
    expect(await finished(await foundedAndSealed([F, B, C], bad))).toBe(false);
  });
});

describe.skipIf(!HAS_KEYS)(
  'the verifier keys the service judges a contract by [needs contracts/managed/keys and contracts/managed-vault/keys; `npm run compact` then `npm run compact:vault -- --full` build them]',
  () => {
    const BUILT = fileURLToPath(new URL('../../contracts/', import.meta.url));
    /* A root holding this build's own manifest and verifier keys for `names`, the key of `swapped` changed on disk. */
    const rootWith = (folder: string, names: readonly string[], swapped?: string) => {
      const root = mkdtempSync(join(tmpdir(), 'keys-root-'));
      const dir = join(root, 'contracts', folder);
      for (const d of ['keys', 'compiler']) mkdirSync(join(dir, d), { recursive: true });
      copyFileSync(
        join(BUILT, folder, 'compiler', 'contract-manifest.json'),
        join(dir, 'compiler', 'contract-manifest.json')
      );
      for (const n of names) {
        const key = readFileSync(join(BUILT, folder, 'keys', `${n}.verifier`));
        writeFileSync(join(dir, 'keys', `${n}.verifier`), n === swapped ? Buffer.concat([key, Buffer.from([0])]) : key);
      }
      return root;
    };
    const builtKey = (folder: string, n: string) => [...readFileSync(join(BUILT, folder, 'keys', `${n}.verifier`))];

    it('reads each account key through the compiled manifest, and refuses a key file the manifest does not certify', async () => {
      expect([...(await accountVerifierKeysIn(rootWith('managed', ['approve']))(['approve'])).get('approve')!]).toEqual(
        builtKey('managed', 'approve')
      );
      /* RED WHEN: a key file swapped on disk is read as this build's key, and a contract holding it is judged this build's. */
      await expect(
        accountVerifierKeysIn(rootWith('managed', ['approve'], 'approve'))(['approve'])
      ).rejects.toBeInstanceOf(ZkArtifactIntegrityError);
    });

    it("reads the vault's keys the same way", async () => {
      expect((await vaultVerifierKeysIn(rootWith('managed-vault', VAULT_CIRCUITS))()).size).toBe(VAULT_CIRCUITS.length);
      /* RED WHEN: the vault's keys are read past the manifest, so a swapped vault key file passes. */
      await expect(
        vaultVerifierKeysIn(rootWith('managed-vault', VAULT_CIRCUITS, VAULT_CIRCUITS[0]))()
      ).rejects.toBeInstanceOf(ZkArtifactIntegrityError);
    });

    it("refuses a manifest other than the one this build's release pins, though every key matches it", async () => {
      const root = rootWith('managed', ['approve']);
      const manifest = join(root, 'contracts', 'managed', 'compiler', 'contract-manifest.json');
      writeFileSync(manifest, `${readFileSync(manifest, 'utf8')}\n`);
      /* RED WHEN: the keys are read through whatever manifest sits beside them, not the one this build's release names. */
      await expect(accountVerifierKeysIn(root)(['approve'])).rejects.toBeInstanceOf(ZkArtifactIntegrityError);
    });
  }
);
