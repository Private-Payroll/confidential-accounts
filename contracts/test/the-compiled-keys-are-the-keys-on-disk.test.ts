import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ACCOUNT_KEYS, type ContractKeys, moduleAgainstKeys, provingKeysHere, VAULT_KEYS } from './keys-on-disk.js';

// Each compiled module pins its verifier keys (`expectedVk`) and the keys on disk are those keys: no module pins nothing
// while keys sit beside it. Each contract is asked on its own, so a run declared keyless stands down only where told to.
const ACCOUNT_ON_DISK = provingKeysHere(['account']);
const VAULT_ON_DISK = provingKeysHere(['vault']);

const agreesWithItsKeys = (c: ContractKeys) => (): void => {
  it(`${c.name}: pins a key for every circuit, and every key on disk is the one it pins`, () => {
    /* RED WHEN a module pins nothing, or pins keys other than the ones on disk, or a key it pins is not there. */
    expect(Object.keys(c.expectedVk).length).toBeGreaterThan(0);
    expect(moduleAgainstKeys(c)).toEqual([]);
  });
};

describe.skipIf(!ACCOUNT_ON_DISK)(
  "A COMPILED MODULE AGAINST THE KEYS ON DISK, the account's [needs contracts/managed/keys; `npm run compact` builds them]",
  agreesWithItsKeys(ACCOUNT_KEYS)
);

describe.skipIf(!VAULT_ON_DISK)(
  "A COMPILED MODULE AGAINST THE KEYS ON DISK, the vault's [needs contracts/managed-vault/keys; `npm run compact:vault -- --full` builds them]",
  agreesWithItsKeys(VAULT_KEYS)
);

describe('the comparison itself, asked of keys written here', () => {
  const sha = (s: string): string => createHash('sha256').update(Buffer.from(s)).digest('hex');
  const withKeys = (pinned: Record<string, string>): ContractKeys => {
    const dir = mkdtempSync(join(tmpdir(), 'compiled-keys-'));
    writeFileSync(join(dir, 'first.verifier'), Buffer.from('key one'));
    writeFileSync(join(dir, 'second.verifier'), Buffer.from('key two'));
    return { name: 'a contract', dir, circuits: ['first', 'second'], expectedVk: pinned, module: 'its module' };
  };

  it('REFUSES a module whose expectedVk is empty while keys are on disk', () => {
    const c = withKeys({});
    /* RED WHEN a module compiled without keys is taken as agreeing with the keys beside it. */
    expect(moduleAgainstKeys(c)).toEqual([`its module pins no verifier key while 2 are on disk in ${c.dir}`]);
    rmSync(c.dir, { recursive: true });
  });

  it('names a key it pins otherwise, a key it does not pin, and a key it pins that is not there', () => {
    const c = withKeys({ first: sha('key one') });
    /* RED WHEN a key on disk the module does not pin is passed over. */
    expect(moduleAgainstKeys(c)).toEqual([
      `${join(c.dir, 'second.verifier')} is on disk and its module pins no key for it`
    ]);
    /* RED WHEN a key whose sha256 differs is taken. */
    expect(moduleAgainstKeys({ ...c, expectedVk: { first: sha('key one'), second: sha('another') } })).toEqual([
      `${join(c.dir, 'second.verifier')} is not the key its module pins for second`
    ]);
    /* RED WHEN a pinned key that is not on disk is passed over. */
    expect(
      moduleAgainstKeys({ ...c, expectedVk: { first: sha('key one'), second: sha('key two'), third: sha('x') } })
    ).toEqual([`its module pins a key for third and ${join(c.dir, 'third.verifier')} is not on disk`]);
    expect(moduleAgainstKeys({ ...c, expectedVk: { first: sha('key one'), second: sha('key two') } })).toEqual([]);
    rmSync(c.dir, { recursive: true });
  });

  it('stands down for a contract with no keys on disk at all', () => {
    const dir = mkdtempSync(join(tmpdir(), 'compiled-keys-'));
    /* RED WHEN a build without keys is reported as disagreeing with its module. */
    expect(
      moduleAgainstKeys({ name: 'x', dir, circuits: ['first'], expectedVk: { first: sha('k') }, module: 'its module' })
    ).toEqual([]);
    rmSync(dir, { recursive: true });
  });
});
