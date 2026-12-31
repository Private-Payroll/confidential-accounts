/** Proving files found on disk by the key location the SDK asks with: `contract:<address>/<circuit>?vk=<hash>`. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fileKeyMaterialSource } from '../testing/proving-from-files.js';

const ADDR = '90a19bf2cd784d5b52d6264cc0facbef657f2a9be16cf6f510aee4c2d275d484';
const VK = '5ac4195fe2a6800891d33311411f4f0cd294d5c795021aa1fdb2d2ad8b704f84';

function artefacts() {
  const root = mkdtempSync(join(tmpdir(), 'artefacts-'));
  mkdirSync(join(root, 'keys'), { recursive: true });
  mkdirSync(join(root, 'zkir'), { recursive: true });
  /* A key location as a chain once asked for it; the circuit's name matters to nothing here. */
  writeFileSync(join(root, 'keys', 'credit.prover'), 'PROVER');
  writeFileSync(join(root, 'keys', 'credit.verifier'), 'VERIFIER');
  writeFileSync(join(root, 'zkir', 'credit.bzkir'), 'IR');
  return root;
}

function params() {
  const root = mkdtempSync(join(tmpdir(), 'params-'));
  writeFileSync(join(root, 'bls_midnight_2p15'), 'SRS15');
  writeFileSync(join(root, 'bls_filecoin_2p14'), 'SRS14-oldname');
  return root;
}

describe('fileKeyMaterialSource', () => {
  it('finds the circuit inside a full key location', async () => {
    const src = await fileKeyMaterialSource(artefacts(), params());
    const km = await src.lookupKey(`contract:${ADDR}/credit?vk=${VK}`);
    expect(new TextDecoder().decode(km!.proverKey)).toBe('PROVER');
    expect(new TextDecoder().decode(km!.verifierKey)).toBe('VERIFIER');
    expect(new TextDecoder().decode(km!.ir)).toBe('IR');
  });

  it('still accepts a bare circuit id', async () => {
    const src = await fileKeyMaterialSource(artefacts(), params());
    expect(await src.lookupKey('credit')).toBeTruthy();
  });

  it('refuses a circuit held only as text, which the prover cannot read', async () => {
    const root = artefacts();
    writeFileSync(join(root, 'keys', 'debit.prover'), 'PROVER');
    writeFileSync(join(root, 'keys', 'debit.verifier'), 'VERIFIER');
    writeFileSync(join(root, 'zkir', 'debit.zkir'), '{}');
    const src = await fileKeyMaterialSource(root, params());
    /* RED WHEN: a circuit with no binary form is read from its text form and handed to a prover that refuses it. */
    await expect(src.lookupKey(`contract:${ADDR}/debit?vk=${VK}`)).rejects.toThrow(/debit\.bzkir/);
  });

  it('reads the SRS under the name the container actually uses', async () => {
    /* RED WHEN: only the older name, which some downloads still use, is looked for. */
    const src = await fileKeyMaterialSource(artefacts(), params());
    expect(new TextDecoder().decode(await src.getParams(15))).toBe('SRS15');
  });

  it('falls back to the older filecoin spelling', async () => {
    const src = await fileKeyMaterialSource(artefacts(), params());
    expect(new TextDecoder().decode(await src.getParams(14))).toBe('SRS14-oldname');
  });

  it('says which k is missing, and where it looked', async () => {
    /* RED WHEN: a missing file is told as a bare file error that names no size. */
    const src = await fileKeyMaterialSource(artefacts(), params());
    await expect(src.getParams(12)).rejects.toThrow(/k=12.*bls_midnight_2p12/s);
  });
});
