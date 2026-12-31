/** The one ready contract of each contract: named by the contract table, holding its own generated module and witnesses. */
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Predicate } from 'effect';
import { Contract as AccountContract } from 'vaults-contracts/account';
import { compiledAccount } from 'vaults-contracts/account/compiled';
import { Contract as RegistryContract } from 'vaults-contracts/registry';
import { compiledRegistry } from 'vaults-contracts/registry/compiled';
import { Contract as VaultContract } from 'vaults-contracts/vault';
import { compiledVault, compiledVaultWith } from 'vaults-contracts/vault/compiled';
import { witnesses } from 'vaults-contracts/witnesses';
import { describe, expect, it } from 'vitest';

import { CONTRACT_TABLE } from '../contract-sources.mjs';
import PACKAGE from '../package.json' with { type: 'json' };

/** What compact-js runs a compiled contract from: its generated class and the witnesses it was given. */
const heldBy = (compiled: object): { ctor: unknown; witnesses: Record<string, unknown> } => {
  for (const key of Object.getOwnPropertySymbols(compiled)) {
    const held: unknown = Reflect.get(compiled, key);
    if (Predicate.hasProperty(held, 'ctor') && Predicate.hasProperty(held, 'witnesses')) {
      return { ctor: held.ctor, witnesses: Object.fromEntries(Object.entries(Object(held.witnesses))) };
    }
  }
  throw new Error('this compiled contract holds no generated class');
};

describe('each contract is compiled once, ready for every deploy and call', () => {
  it('is named as the contract table names it, over its own generated module', () => {
    /* RED WHEN: a ready contract is named by hand, or is made from another contract's module. */
    expect([compiledAccount.tag, heldBy(compiledAccount).ctor]).toEqual([CONTRACT_TABLE.account.name, AccountContract]);
    expect([compiledVault.tag, heldBy(compiledVault).ctor]).toEqual([CONTRACT_TABLE.vault.name, VaultContract]);
    expect([compiledRegistry.tag, heldBy(compiledRegistry).ctor]).toEqual([
      CONTRACT_TABLE.registry.name,
      RegistryContract
    ]);
  });

  it('opens at the folder the contract table says its compile writes', () => {
    const root = join(import.meta.dirname, '..', '..');
    for (const [name, { compiled }] of Object.entries(CONTRACT_TABLE)) {
      const opens = (entry: string) => fileURLToPath(import.meta.resolve(`vaults-contracts/${name}${entry}`));
      /* RED WHEN: the package's entry of a contract opens another folder than the one its compile writes. */
      expect(opens('')).toBe(join(root, compiled, 'contract', 'index.js'));
      const described = Object.keys(PACKAGE.exports).filter((e) => e.startsWith(`./${name}/`) && e.endsWith('.json'));
      /* RED WHEN: a contract's own description leaves the package, and what reads it finds none. */
      expect(described).toContain(`./${name}/contract-info.json`);
      for (const file of described.map((entry) => basename(entry)))
        expect(opens(`/${file}`)).toBe(join(root, compiled, 'compiler', file));
    }
  });

  it("runs the account with the account's own witnesses, and the vault with those a payment out hands it", () => {
    /* RED WHEN: the account answers its circuits from anything but its own witnesses. */
    expect(heldBy(compiledAccount).witnesses).toEqual(witnesses);
    const handed = {
      noteToSpend: () => {
        throw new Error('the payment chose no note');
      },
      nonceSecret: () => {
        throw new Error('the payment holds no secret');
      }
    };
    /* RED WHEN: a payment out is built with witnesses other than its own, so it spends a note it did not choose. */
    expect(heldBy(compiledVaultWith(handed)).witnesses).toEqual(handed);
  });

  it('refuses a note or a nonce secret asked for by a vault transaction that pays nobody out', () => {
    const { noteToSpend, nonceSecret } = heldBy(compiledVault).witnesses;
    /* RED WHEN: a deposit or a merge built without a note is answered one, so it spends what nobody chose. */
    expect(noteToSpend).toThrow(/pays nobody out spends no note/);
    expect(nonceSecret).toThrow(/pays nobody out reads no nonce secret/);
  });
});
