import { expect, it } from 'vitest';

import { runtimeVersionOf } from './zk-config.js';

it('reads the contract runtime version a compiled manifest records, and refuses a manifest that records none', () => {
  /* RED WHEN: the version is read from anywhere but the manifest's own runtime-version, and the keys are placed on the wrong ledger. */
  expect(
    runtimeVersionOf({ 'runtime-version': 'runtime-of-these-keys', 'compiler-version': 'another' }, 'the vault')
  ).toBe('runtime-of-these-keys');
  /* RED WHEN: a manifest without a version is answered with a guess, and calls are built for a ledger nobody named. */
  for (const manifest of [{}, null, 'manifest', { 'runtime-version': '' }, { 'runtime-version': 21 }]) {
    expect(() => runtimeVersionOf(manifest, 'the vault'), JSON.stringify(manifest)).toThrow(
      /names no contract runtime for the vault/
    );
  }
});
