/**
 * The private registry offline: the compiled contract runs with its own asserts, and an entry that could be overwritten or written at
 * the zero tag would let anyone hide or replace another person's way back to their companies.
 */
import { readFileSync } from 'node:fs';

import {
  type ChargedState,
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress
} from '@midnight-ntwrk/compact-runtime';
import { bodyField, bodyList } from 'vaults-core/testing/answer-body.js';
import { describe, expect, it } from 'vitest';

import { Contract, ledger } from '../managed-registry/contract/index.js';

const BLOCK = '0'.repeat(64);
const tag = (n: number) => new Uint8Array(32).fill(n);
const entry = (n: number) => new Uint8Array(288).fill(n);

class Registry {
  contract = new Contract<Record<string, never>>({});
  address = sampleContractAddress();
  constructor(private state: ChargedState) {}

  static async deployed(): Promise<Registry> {
    const contract = new Contract<Record<string, never>>({});
    const made = await contract.initialState(createConstructorContext({}, BLOCK));
    return new Registry(made.currentContractState.data);
  }

  get entries() {
    return ledger(this.state).entries;
  }

  async put(at: Uint8Array, sealed: Uint8Array): Promise<void> {
    const ctx = createCircuitContext({
      circuitId: 'put',
      contractAddress: this.address,
      coinPublicKeyOrZswapState: BLOCK,
      contractState: this.state,
      privateState: {},
      time: 1_800_000_000,
      parentBlockHash: BLOCK
    });
    const out = await this.contract.impureCircuits.put(ctx, at, sealed);
    this.state = out.context.callContext.currentQueryContext.state;
  }
}

describe('THE PRIVATE REGISTRY KEEPS EACH ENTRY ONCE, AT ITS OWN TAG', () => {
  it('starts empty and keeps an entry written at a new tag', async () => {
    const r = await Registry.deployed();
    /* RED WHEN: the registry starts holding an entry nobody wrote. */
    expect(r.entries.size()).toBe(0n);
    await r.put(tag(1), entry(0xa1));
    /* RED WHEN: put does not insert, or inserts the entry under another tag. */
    expect(r.entries.member(tag(1))).toBe(true);
    expect(Buffer.from(r.entries.lookup(tag(1)))).toEqual(Buffer.from(entry(0xa1)));
    expect(r.entries.size()).toBe(1n);
  });

  it('refuses an entry at the all-zero tag, the value an unset tag carries', async () => {
    const r = await Registry.deployed();
    /* RED WHEN: the check that the tag is not zero is taken out of put. */
    await expect(r.put(tag(0), entry(0xa1))).rejects.toThrow(/no entry at the all-zero tag/u);
    expect(r.entries.size()).toBe(0n);
  });

  it('refuses a second write at a tag that already holds an entry, and keeps the first', async () => {
    const r = await Registry.deployed();
    await r.put(tag(2), entry(0xa1));
    /* RED WHEN: the check that the tag is not present is taken out of put, so a later writer replaces the entry. */
    await expect(r.put(tag(2), entry(0xb2))).rejects.toThrow(/already holds an entry at this tag/u);
    expect(Buffer.from(r.entries.lookup(tag(2)))).toEqual(Buffer.from(entry(0xa1)));
  });

  it('keeps entries at two tags side by side', async () => {
    const r = await Registry.deployed();
    await r.put(tag(3), entry(0xa1));
    await r.put(tag(4), entry(0xb2));
    /* RED WHEN: a write replaces the whole map, or drops what an earlier write kept. */
    expect(r.entries.size()).toBe(2n);
    expect(Buffer.from(r.entries.lookup(tag(3)))).toEqual(Buffer.from(entry(0xa1)));
    expect(Buffer.from(r.entries.lookup(tag(4)))).toEqual(Buffer.from(entry(0xb2)));
  });
});

describe('THE COMPILED REGISTRY HAS EXACTLY THE SHAPE IT IS DEPLOYED AND PROVED AS', () => {
  const info: unknown = JSON.parse(
    readFileSync(new URL('../managed-registry/compiler/contract-info.json', import.meta.url), 'utf8')
  );

  it('has one proving circuit, put, no witnesses, and one ledger field, entries', () => {
    /* RED WHEN: the registry gains or renames a circuit, reads a witness, or keeps another ledger field: it is
     * deployed with no one able to change it, so a shape nobody meant can never be repaired. */
    expect(bodyList(info, 'circuits').map((c) => [bodyField(c, 'name'), bodyField(c, 'proof')])).toEqual([
      ['put', true]
    ]);
    expect(bodyList(info, 'witnesses')).toEqual([]);
    expect(bodyList(info, 'ledger').map((f) => bodyField(f, 'name'))).toEqual(['entries']);
  });
});
