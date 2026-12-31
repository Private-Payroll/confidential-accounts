import { createHash } from 'node:crypto';

import type * as ProverClient from '@midnightntwrk/wallet-sdk/prover-client/effect';
import type { KeyMaterialProvider } from '@midnightntwrk/zkir-v2';
import type * as Released from 'midnight-identity/wallet/released-versions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { describeFailure } from '../lib/failure-text.js';
import { contractKeys, contractKeySources } from './contract-keys.js';
import { walletKeyMaterial } from './key-material.js';

/* A small build stands in for the real one: three contracts' files, each compile's manifest, and what this build pins. */

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const bytes = (t: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(t));
const RUNTIME = 'the runtime it was compiled for';
const AT = 'http://wallet.test/keys';
const CIRCUITS = { account: 'approve', vault: 'deposit', registry: 'put' } as const;
type Contract = keyof typeof CIRCUITS;

const pins = vi.hoisted(() => ({ of: {} as Record<string, string | undefined> }));
vi.mock('midnight-identity/wallet/released-versions', async (original) => ({
  ...(await original<typeof Released>()),
  newestManifestOf: (contract: string) => pins.of[contract]
}));

/** Stands in for the wallet SDK's provider in the one test that sets it; the real one everywhere else. */
const network = vi.hoisted(() => ({ made: null as null | (() => KeyMaterialProvider) }));
vi.mock('@midnightntwrk/wallet-sdk/prover-client/effect', async (original) => {
  const { WasmProver, ...rest } = await original<typeof ProverClient>();
  return {
    ...rest,
    WasmProver: {
      ...WasmProver,
      makeV9KeyMaterialProvider: (config: { source: string }) =>
        network.made?.() ?? WasmProver.makeV9KeyMaterialProvider(config)
    }
  };
});

/** One compile's files for a contract, by path, its manifest certifying them all. */
const compiled = (contract: Contract, made = 'this build'): Record<string, Uint8Array<ArrayBuffer>> => {
  const c = CIRCUITS[contract];
  const keys = { [`${c}.prover`]: bytes(`${made}: ${c} prover`), [`${c}.verifier`]: bytes(`${made}: ${c} verifier`) };
  const zkir = { [`${c}.bzkir`]: bytes(`${made}: ${c} circuit`) };
  const certified = (dir: Record<string, Uint8Array>) => ({
    type: 'directory',
    ...Object.fromEntries(
      Object.entries(dir).map(([name, b]) => [name, { type: 'file', size: b.length, hash: sha(b) }])
    )
  });
  const manifest = {
    'manifest-version': '1',
    'runtime-version': RUNTIME,
    keys: certified(keys),
    zkir: certified(zkir)
  };
  return {
    ...Object.fromEntries(Object.entries(keys).map(([f, b]) => [`${contract}/keys/${f}`, b])),
    ...Object.fromEntries(Object.entries(zkir).map(([f, b]) => [`${contract}/zkir/${f}`, b])),
    [`${contract}/compiler/contract-manifest.json`]: bytes(JSON.stringify(manifest))
  };
};
const manifestAt = (contract: Contract): string => `${contract}/compiler/contract-manifest.json`;

let served: Record<string, Uint8Array<ArrayBuffer> | Response>;
let asked: string[];
const verifierOf = (contract: Contract): string =>
  sha(compiled(contract)[`${contract}/keys/${CIRCUITS[contract]}.verifier`]!);
const locationOf = (contract: Contract, vk = verifierOf(contract), circuit: string = CIRCUITS[contract]): string =>
  `contract:${'ab'.repeat(32)}/${circuit}?vk=${vk}`;
const keysOfThisBuild = () => walletKeyMaterial(AT, contractKeys(contractKeySources(AT)));
const timesAsked = (file: string): number => asked.filter((a) => a === file).length;
const flipped = (b: Uint8Array | Response | undefined): Uint8Array<ArrayBuffer> => {
  if (!(b instanceof Uint8Array)) throw new Error('nothing to change');
  const out = new Uint8Array(b);
  out[out.length - 1]! ^= 1;
  return out;
};

beforeEach(() => {
  served = { ...compiled('account'), ...compiled('vault'), ...compiled('registry') };
  pins.of = Object.fromEntries(
    (['account', 'vault', 'registry'] as const).map((c) => [c, sha(compiled(c)[manifestAt(c)]!)])
  );
  asked = [];
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const at = new URL(String(input));
    const file = at.href.slice(AT.length + 1).replace(at.search, '');
    asked.push(file);
    const found = served[file];
    if (found instanceof Response) return found.clone();
    return found === undefined ? new Response('none', { status: 404 }) : new Response(found);
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("a contract's keys are this build's or are refused", () => {
  it("each contract's circuit is served from its own folder, each of its files asked for once", async () => {
    for (const contract of ['account', 'vault', 'registry'] as const) {
      const got = await keysOfThisBuild().lookupKey(locationOf(contract));
      expect(Buffer.from(got!.proverKey).toString()).toBe(`this build: ${CIRCUITS[contract]} prover`);
      expect(Buffer.from(got!.ir).toString()).toBe(`this build: ${CIRCUITS[contract]} circuit`);
    }
    /* RED WHEN: one proof's key is downloaded twice, which for the largest is 180 MB more. */
    for (const contract of ['account', 'vault', 'registry'] as const)
      for (const file of Object.keys(compiled(contract)).filter((f) => !f.includes('compiler/')))
        expect(timesAsked(file), file).toBe(1);
  });

  it('a proving key changed together with the manifest served beside it is refused', async () => {
    Object.assign(served, compiled('vault', 'somebody else'));
    served['vault/keys/deposit.verifier'] = compiled('vault')['vault/keys/deposit.verifier']!;
    /* RED WHEN: the served manifest, and not the one this build pins, says which key is right. */
    await expect(keysOfThisBuild().lookupKey(locationOf('vault'))).rejects.toThrow(/manifest failed integrity/u);
  });

  it.each([
    'vault/keys/deposit.prover',
    'vault/keys/deposit.verifier',
    'vault/zkir/deposit.bzkir',
    manifestAt('vault')
  ])('one byte changed in %s is refused by name', async (file) => {
    served[file] = flipped(served[file]);
    await expect(keysOfThisBuild().lookupKey(locationOf('vault'))).rejects.toMatchObject({
      name: 'ZkArtifactIntegrityError'
    });
  });

  it('a short file, a missing one, a page served in its place and a missing manifest are refused', async () => {
    const prover = 'vault/keys/deposit.prover';
    const whole = compiled('vault')[prover]!;
    const page = () => new Response('<!DOCTYPE html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
    served[prover] = whole.slice(0, -1);
    await expect(keysOfThisBuild().lookupKey(locationOf('vault'))).rejects.toThrow(/deposit\.prover.*expected/u);
    served[prover] = page();
    await expect(keysOfThisBuild().lookupKey(locationOf('vault'))).rejects.toThrow(/received text\/html/u);
    /* RED WHEN: a page with no content type of its own is taken as a key because its status is 200. */
    served[prover] = bytes('<!DOCTYPE html>');
    await expect(keysOfThisBuild().lookupKey(locationOf('vault'))).rejects.toThrow(/integrity/u);
    delete served[prover];
    await expect(keysOfThisBuild().lookupKey(locationOf('vault'))).rejects.toThrow(/404/u);
    served[prover] = whole;
    for (const instead of [undefined, page()]) {
      if (instead === undefined) delete served[manifestAt('vault')];
      else served[manifestAt('vault')] = instead;
      await expect(keysOfThisBuild().lookupKey(locationOf('vault'))).rejects.toThrow(/manifest/u);
    }
  });

  it('a whole set from another compile is refused, whoever names its key', async () => {
    const other = compiled('vault', 'another compile');
    Object.assign(served, other);
    /* RED WHEN: files that agree with each other are taken though this build never compiled them. */
    for (const vk of [verifierOf('vault'), sha(other['vault/keys/deposit.verifier']!)])
      await expect(keysOfThisBuild().lookupKey(locationOf('vault', vk))).rejects.toThrow();
  });

  it("a call naming another key, another contract's key or a circuit we do not know gets none", async () => {
    const keys = keysOfThisBuild();
    for (const location of [
      locationOf('vault', 'cd'.repeat(32)),
      locationOf('vault', verifierOf('account')),
      locationOf('vault', verifierOf('vault'), 'payEveryone')
    ])
      await expect(keys.lookupKey(location), location).rejects.toMatchObject({ name: 'ZKArtifactNotFoundError' });
    for (const location of ['midnight/zswap/melt', 'contract:zz/deposit', ''])
      await expect(keys.lookupKey(location), location).rejects.toThrow(/knows no circuit/u);
    expect(asked.some((f) => f.endsWith('.prover'))).toBe(false);
  });

  it('a file changed after its circuit was once served is refused the next time', async () => {
    const keys = keysOfThisBuild();
    await keys.lookupKey(locationOf('vault'));
    served['vault/keys/deposit.prover'] = flipped(served['vault/keys/deposit.prover']);
    /* RED WHEN: a circuit once found right is handed over unchecked from then on. */
    await expect(keys.lookupKey(locationOf('vault'))).rejects.toMatchObject({ name: 'ZkArtifactIntegrityError' });
  });

  it('a contract this build pins no manifest for has no keys at all', () => {
    pins.of['vault'] = undefined;
    /* RED WHEN: with nothing pinned, the manifest served is believed. */
    expect(() => contractKeySources(AT)).toThrow(/pins no manifest for the vault/u);
  });

  it("a verifying key a deploy or a call is built with is checked the same way, and says the contract's runtime", async () => {
    const { vault } = contractKeySources(AT);
    expect(await vault.getArtifactRuntimeVersion()).toBe(RUNTIME);
    expect(Buffer.from(await vault.getVerifierKey('deposit')).toString()).toBe('this build: deposit verifier');
    expect(asked.some((f) => f.endsWith('.prover'))).toBe(false);
    served['vault/keys/deposit.verifier'] = flipped(served['vault/keys/deposit.verifier']);
    await expect(vault.getVerifierKeys(['deposit'])).rejects.toMatchObject({ name: 'ZkArtifactIntegrityError' });
  });

  it('a bad answer the browser kept is asked about again, so the right file is taken as soon as it is served', async () => {
    /* A browser that keeps every answer, and answers from what it kept unless it is told to ask first. */
    const kept = new Map<string, Response>();
    const host = fetch;
    vi.stubGlobal('fetch', async (u: string, init?: RequestInit) => {
      const had = init?.cache === 'no-cache' ? undefined : kept.get(u);
      const answer = had ?? (await host(u));
      kept.set(u, answer.clone());
      return answer;
    });
    const prover = 'vault/keys/deposit.prover';
    const right = served[prover]!;
    delete served[prover];
    const keys = keysOfThisBuild();
    await expect(keys.lookupKey(locationOf('vault'))).rejects.toThrow(/404/u);
    served[prover] = right;
    // RED WHEN: a file missing for a moment stops this person's payments for as long as their browser keeps the answer
    expect((await keys.lookupKey(locationOf('vault')))!.proverKey.length).toBeGreaterThan(0);
  });
});

describe("the network's own circuits and the parameters are the ledger release's or are refused", () => {
  it("a circuit file or a parameter file that is not the release's is refused by name, and nobody else is asked", async () => {
    served['zswap/10/spend.prover'] = bytes('a spend prover');
    served['zswap/10/spend.verifier'] = bytes('a spend verifier');
    served['zswap/10/spend.bzkir'] = bytes('a spend circuit');
    served['bls_midnight_2p10'] = bytes('parameters');
    const keys = keysOfThisBuild();
    await expect(keys.lookupKey('midnight/zswap/spend')).rejects.toThrow(/the ledger release declares/u);
    await expect(keys.getParams(10)).rejects.toThrow(/bls_midnight_2p10 hashes to/u);
    await expect(keys.getParams(40)).rejects.toThrow(/no public parameters for k = 40/u);
  });

  it('each ask gets bytes of its own, so an answer moved to one thread leaves the next one whole', async () => {
    /* As the SDK's provider does, this one keeps what it read and hands the same bytes to every ask. */
    network.made = () => {
      const kept = { proverKey: bytes('p'), verifierKey: bytes('v'), ir: bytes('i') };
      return { lookupKey: async () => kept, getParams: async () => kept.ir };
    };
    try {
      const keys = keysOfThisBuild();
      const first = await keys.lookupKey('midnight/zswap/spend');
      for (const { buffer } of [first!.proverKey])
        if (buffer instanceof ArrayBuffer) structuredClone(first, { transfer: [buffer] });
      expect(first!.proverKey.length).toBe(0);
      /* RED WHEN: the second proof of a circuit is handed the file the first one's thread took away. */
      expect((await keys.lookupKey('midnight/zswap/spend'))!.proverKey.length).toBe(1);
    } finally {
      network.made = null;
    }
  });
});

describe("the wallet's own address", () => {
  it('is read when a key is first asked for, never as the provider is made', async () => {
    let read = 0;
    vi.stubGlobal('location', {
      get origin() {
        read += 1;
        return new URL(AT).origin;
      }
    });
    const keys = walletKeyMaterial();
    // RED WHEN: a worker that makes its prover as it loads looks for a page, and does not start
    expect(read).toBe(0);
    await expect(keys.lookupKey('midnight/dust/spend')).rejects.toThrow(/404/u);
    expect(asked).toEqual(['dust/10/spend.prover']);
  });

  it("proves the network's own circuits with no contract of a company's in it, and refuses a contract's", async () => {
    pins.of = {};
    const keys = walletKeyMaterial(AT);
    // RED WHEN: a plain send cannot be proved because a company contract's keys are not pinned or not there
    await expect(keys.lookupKey('midnight/zswap/spend')).rejects.toThrow(/404/u);
    asked = [];
    await expect(keys.lookupKey(locationOf('vault'))).rejects.toThrow(/knows no circuit/u);
    expect(asked).toEqual([]);
  });
});

describe('what a person reads when a key is refused', () => {
  it('is a plain sentence before the detail, for a wrong key and for one that did not arrive', async () => {
    const said = (location: string) =>
      keysOfThisBuild()
        .lookupKey(location)
        .then(() => 'proved', describeFailure);
    served['vault/keys/deposit.prover'] = flipped(served['vault/keys/deposit.prover']);
    expect(await said(locationOf('vault'))).toMatch(/^A key this wallet proves with is not the one it was built with/u);
    // RED WHEN: a key that is missing is told as a wrong one
    expect(await said(locationOf('vault', 'cd'.repeat(32)))).toMatch(/^This wallet has no key for this call/u);
    expect(await said('midnight/dust/spend')).toMatch(/^This wallet could not fetch a key it proves with/u);
  });
});
