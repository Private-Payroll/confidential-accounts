/** The size of public parameters each compiled circuit needs is read off the circuit, by the prover of its own format. */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { keysOnDisk, provingKeysHere } from 'vaults-contracts/test/keys-on-disk';
import { VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import { describe, expect, it } from 'vitest';

import {
  everyCompiledCircuit,
  parametersNeeded,
  type ReadSizes,
  sizesFromTheCircuits
} from './proving-parameters-needed.js';

describe('THE SIZE EACH COMPILED CIRCUIT NEEDS', () => {
  it('reads k from each compiled circuit, off the circuit, and says why for a file that is not one', async () => {
    /* RED WHEN: k is taken from anywhere but the compiled bytes, or one unreadable file costs the others' answers. */
    const zkir = await import('@midnightntwrk/zkir-v2');
    const circuit = (n: number): Uint8Array =>
      zkir.jsonIrToBinary(
        JSON.stringify({
          version: { major: 2, minor: 0 },
          do_communications_commitment: false,
          num_inputs: 1,
          instructions: Array.from({ length: n }, () => ({ op: 'constrain_bits', var: 0, bits: n === 1 ? 8 : 248 }))
        })
      );
    const dir = mkdtempSync(join(tmpdir(), 'sizes-'));
    writeFileSync(join(dir, 'small.bzkir'), circuit(1));
    writeFileSync(join(dir, 'larger.bzkir'), circuit(10));
    writeFileSync(join(dir, 'broken.bzkir'), 'not a circuit');
    const sizes = await sizesFromTheCircuits(
      ['small.bzkir', 'broken.bzkir', 'larger.bzkir'].map((f) => ({ file: join(dir, f), kind: 'network' as const }))
    );
    expect(sizes[0]).toEqual({ k: 4 });
    expect(sizes[1]).toHaveProperty('why');
    expect(sizes[2]).toEqual({ k: 12 });
  });

  it('is asked for every circuit of the build, grouped by size, and one that could not be read is named', async () => {
    const root = mkdtempSync(join(tmpdir(), 'needs-'));
    const places = { compiled: join(root, 'vault'), account: join(root, 'account') };
    const write = (file: string, holds: string): void => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, holds);
    };
    for (const c of everyCompiledCircuit(places)) {
      if (c.label === 'payout (vault)') continue; /* left missing on purpose */
      write(c.ir, c.label === 'retire (vault)' ? 'unreadable' : c.label);
    }
    write(join(places.account, 'zkir', 'provedByNoDevice.bzkir'), 'provedByNoDevice (company account)');
    const circuits = everyCompiledCircuit(places);
    const readSizes: ReadSizes = async (files) =>
      files.map(({ file, kind }) => {
        const label = readFileSync(file, 'utf8');
        if (label === 'unreadable' || kind !== 'contract') return { why: 'not a circuit' };
        return { k: label === 'deposit (vault)' ? 9 : 12 };
      });
    const { needs, unread } = await parametersNeeded(circuits, readSizes);
    expect([...needs.keys()]).toEqual([9, 12]);
    expect(needs.get(9)).toEqual(['deposit (vault)']);
    /* RED WHEN: a circuit of the build is left out, or a missing or unreadable one is passed over in silence. */
    expect(needs.get(12)).toEqual(
      expect.arrayContaining(['provedByNoDevice (company account)', 'anchor (company account)'])
    );
    expect(needs.get(12)).toHaveLength(circuits.length - 3);
    expect(circuits.filter((c) => c.label.endsWith('(vault)'))).toHaveLength(VAULT_CIRCUITS.length);
    expect(unread).toEqual(['payout (vault): its compiled circuit is not here', 'retire (vault): not a circuit']);
  });
});

/* The compiled deposit circuit; only the full key build writes it, and a run with keys that lacks it fails naming it. */
const DEPOSIT_SOURCE = fileURLToPath(new URL('../../contracts/managed-vault/zkir/deposit.zkir', import.meta.url));
const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK)
  console.log(`  NOT CHECKED HERE: no compiled circuit was read in its format, because ${keysOnDisk().why}`);

describe.skipIf(!KEYS_ON_DISK)(
  'EACH CIRCUIT IS READ IN ITS OWN FORMAT [needs contracts/managed-vault/zkir/deposit.zkir; `npm run compact` then `npm run compact:vault -- --full` build it]',
  () => {
    /* RED WHEN: a contract's circuit is read with the network's reader or the reverse, so its size and parameters are lost. */
    it("reads a contract circuit as a contract's and a network circuit as the network's, and refuses each read as the other", async () => {
      const v3 = await import('@midnightntwrk/zkir-v3');
      const v2 = await import('@midnightntwrk/zkir-v2');
      const dir = mkdtempSync(join(tmpdir(), 'formats-'));
      const contract = join(dir, 'deposit.bzkir');
      const network = join(dir, 'network.bzkir');
      writeFileSync(contract, v3.jsonIrToBinary(readFileSync(DEPOSIT_SOURCE, 'utf8')));
      writeFileSync(
        network,
        v2.jsonIrToBinary(
          JSON.stringify({
            version: { major: 2, minor: 0 },
            do_communications_commitment: false,
            num_inputs: 1,
            instructions: [{ op: 'constrain_bits', var: 0, bits: 8 }]
          })
        )
      );
      const sizes = await sizesFromTheCircuits([
        { file: contract, kind: 'contract' },
        { file: network, kind: 'network' },
        { file: contract, kind: 'network' },
        { file: network, kind: 'contract' }
      ]);
      expect(sizes[0]).toHaveProperty('k');
      expect(sizes[1]).toEqual({ k: 4 });
      expect(sizes[2]).toHaveProperty('why');
      expect(sizes[3]).toHaveProperty('why');
    });

    it('names a circuit of a format it does not know instead of reading it', async () => {
      /* eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the worker is handed a kind the types forbid, which is what is pinned. */
      const sizes = await sizesFromTheCircuits([{ file: DEPOSIT_SOURCE, kind: 'constructor' as never }]);
      expect(sizes[0]).toEqual({ why: expect.stringMatching(/format nothing here proves/) });
    });
  }
);
