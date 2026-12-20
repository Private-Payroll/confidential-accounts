import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../../../contracts/managed-vault/contract/index.js';
import { type Hex, toHex } from '../../../src/core/crypto.js';
import { ChainCellsRefused, sealSecretCopy, SECRET_COPY_CELLS } from '../../../src/midnight/on-chain-seal.js';
import { aSeat } from '../../../src/testing/a-seat-that-opens-its-own-copy.js';
import { workerDepsWith } from '../../../src/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { argumentRefusal } from './the-vaults-own-argument-check.test-support.js';
import type { VaultBuilderDeps } from './vault-builder.js';
import { buildWriteSecretCopy, type SecretRunOnTheWire } from './vault-secret-built.js';

const VAULT = 'b1'.repeat(32) as Hex;
const SEAT = aSeat(5);
const sealed = sealSecretCopy({
  vault: VAULT,
  secret: '5e'.repeat(32) as Hex,
  reader: SEAT.seat,
  sealingKey: SEAT.sealingKey
});

/* A builder that records the call it is handed and builds nothing, so the test stops at the call. */
const builderRecording = () => {
  const calls: { readonly circuitId: string; readonly args: readonly unknown[] }[] = [];
  const deps: VaultBuilderDeps = {
    ...workerDepsWith({
      random: (n: number) => new Uint8Array(n),
      contracts: {
        buildDeploy: async () => {
          throw new Error('no deploy here');
        },
        buildCall: async (_config, call) => {
          calls.push({ circuitId: call.circuitId, args: call.args ?? [] });
          throw new Error('nothing is built here');
        }
      }
    }),
    network: 'undeployed'
  };
  return { deps, calls };
};

const runWith = (parts: readonly string[]): SecretRunOnTheWire => ({
  vault: VAULT,
  previous: '00'.repeat(32),
  commitment: 'c0'.repeat(32),
  copiesRoot: 'c1'.repeat(32),
  count: '1',
  edge: [],
  details: '',
  nonce: '',
  salt: '',
  asset: '',
  root: '',
  payees: '0',
  path: [],
  copies: [
    { reader: SEAT.seat, parts, path: Array.from({ length: 10 }, (_, i) => ({ sibling: String(i), goesLeft: true })) }
  ]
});

const write = (deps: VaultBuilderDeps, parts: readonly string[]) =>
  buildWriteSecretCopy(deps, {
    vault: VAULT,
    run: runWith(parts),
    place: 0,
    state: new Uint8Array(1),
    parameters: new Uint8Array(1),
    circuits: pureCircuits
  }).catch((e: unknown) => e);

describe("a seat's sealed copy is built at the size the vault's writeSecretCopy takes", () => {
  it('builds the copy a seat is sealed, cell for cell, and refuses one of any other size before anything is built', async () => {
    const asSealed = builderRecording();
    await write(
      asSealed.deps,
      sealed.map((c) => toHex(c))
    );
    /* RED WHEN: the sealed copy, as many cells as writeSecretCopy takes, is refused or handed to the call in another shape. */
    expect(sealed).toHaveLength(SECRET_COPY_CELLS);
    expect(asSealed.calls.map((c) => c.circuitId)).toEqual(['writeSecretCopy']);
    expect(asSealed.calls[0]!.args[2]).toEqual(sealed);
    /* RED WHEN the path is handed in a shape the compiled vault refuses, such as its steps without the copy's leaf. */
    expect(await argumentRefusal('writeSecretCopy', asSealed.calls[0]!.args)).toBeUndefined();
    const short = builderRecording();
    /* RED WHEN: a copy of fewer cells than the vault takes reaches the builder. */
    expect(
      await write(
        short.deps,
        sealed.slice(0, 4).map((c) => toHex(c))
      )
    ).toBeInstanceOf(ChainCellsRefused);
    expect(short.calls).toEqual([]);
    const padded = builderRecording();
    const cells = sealed.map((c) => Uint8Array.from(c));
    cells[cells.length - 1]![31] = 1;
    /* RED WHEN: a copy whose cells are not zero past the seal, a second form of the same copy, reaches the builder. */
    expect(
      await write(
        padded.deps,
        cells.map((c) => toHex(c))
      )
    ).toBeInstanceOf(ChainCellsRefused);
    expect(padded.calls).toEqual([]);
  });
});
