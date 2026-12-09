/**
 * The adapter a call is assembled through fetches nothing the cache already holds, and nothing it was not asked for:
 * each case asserts the list of URLs requested, so a fetch of the eighteen megabyte proving key is seen by name.
 */
import { describe, expect, it } from 'vitest';

import { httpKeyMaterialSource, MemoryArtefactCache } from './key-material.js';
import { byCircuitName, runtimeVersionOf, zkConfigOver } from './zk-config.js';

const BASE = 'https://artefacts.example';
/** A compiled manifest for these keys, its two versions distinct so a read of the wrong one is seen. */
const MANIFEST = { 'runtime-version': 'runtime-of-these-keys', 'compiler-version': 'compiler-of-these-keys' };
/** The contract runtime version that manifest records for the contracts these keys belong to. */
const RUNTIME = runtimeVersionOf(MANIFEST, 'the vault');

/** A fetch that records what it was asked and answers with the URL's own bytes, so a wrong artefact is a wrong value. */
const countingFetch = () => {
  const asked: string[] = [];
  const impl: typeof fetch = async (url: RequestInfo | URL) => {
    const named = String(url);
    asked.push(named.replace(BASE, ''));
    const body = new TextEncoder().encode(named);
    return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } });
  };
  return { asked, impl };
};

const sourceWithCache = () => {
  const { asked, impl } = countingFetch();
  return {
    asked,
    source: httpKeyMaterialSource(BASE, { cache: new MemoryArtefactCache(), fetchImpl: impl })
  };
};

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('the provider a call is assembled with', () => {
  // RED WHEN a verifying-key request pulls the proving key with it: the eighteen megabyte download this avoids.
  it('asks for the verifying key and NOTHING else when that is what was asked for', async () => {
    const { asked, source } = sourceWithCache();
    const zk = zkConfigOver(source, byCircuitName, RUNTIME);

    const key = await zk.getVerifierKey('approve');

    expect(
      asked,
      'assembling a call fetched something besides the verifying key. The proving key is ' +
        'eighteen megabytes and nothing is being proved yet'
    ).toEqual(['/keys/approve.verifier']);
    expect(text(key)).toBe(`${BASE}/keys/approve.verifier`);
  });

  it('asks for the proving key only when the proving key is asked for', async () => {
    const { asked, source } = sourceWithCache();
    const zk = zkConfigOver(source, byCircuitName, RUNTIME);

    await zk.getProverKey('approve');
    expect(asked).toEqual(['/keys/approve.prover']);
  });

  // The prover fetches all three for a location; the adapter over the same source then answers without the network.
  it('fetches nothing at all once the prover has already fetched that location', async () => {
    const { asked, source } = sourceWithCache();

    await source.lookupKey('approve');
    expect(asked).toEqual(['/keys/approve.prover', '/keys/approve.verifier', '/zkir/approve.bzkir']);

    const zk = zkConfigOver(source, byCircuitName, RUNTIME);
    await zk.get('approve');
    await zk.getVerifierKey('approve');
    await zk.getProverKey('approve');
    await zk.getZKIR('approve');

    expect(
      asked,
      'the adapter downloaded something the cache already held. There is one fetcher and this ' + 'is not it'
    ).toEqual(['/keys/approve.prover', '/keys/approve.verifier', '/zkir/approve.bzkir']);
  });

  /** And the other direction: the prover asks after the adapter has. */
  it('leaves nothing for the prover to fetch that it has already fetched itself', async () => {
    const { asked, source } = sourceWithCache();
    const zk = zkConfigOver(source, byCircuitName, RUNTIME);

    await zk.get('propose');
    expect(asked).toHaveLength(3);

    const material = await source.lookupKey('propose');
    expect(asked).toHaveLength(3);
    expect(text(material!.proverKey)).toBe(`${BASE}/keys/propose.prover`);
  });

  // A cache turns a repeat into a read only after the first has finished, and a transaction asks for every circuit's
  // verifying key at the same moment.
  it('does not put the same artefact in the air twice', async () => {
    const { asked, source } = sourceWithCache();
    const zk = zkConfigOver(source, byCircuitName, RUNTIME);

    await Promise.all([zk.getVerifierKey('approve'), zk.getVerifierKey('approve'), zk.getVerifierKey('approve')]);

    expect(asked).toEqual(['/keys/approve.verifier']);
  });

  it('asks once per circuit when a set of verifying keys is wanted', async () => {
    const { asked, source } = sourceWithCache();
    const zk = zkConfigOver(source, byCircuitName, RUNTIME);

    const pairs = await zk.getVerifierKeys(['approve', 'cancel', 'propose']);

    expect(asked.slice().sort()).toEqual(['/keys/approve.verifier', '/keys/cancel.verifier', '/keys/propose.verifier']);
    expect(pairs.map(([id]) => id)).toEqual(['approve', 'cancel', 'propose']);
  });

  /* ---------------- the negative controls ---------------- */

  // Without this, every case above would also pass against a fetch never wired in, or a cache that answered all.
  it('a different location is a different cache entry, so it really does fetch', async () => {
    const { asked, source } = sourceWithCache();
    const zk = zkConfigOver(source, byCircuitName, RUNTIME);

    await zk.getVerifierKey('approve');
    await zk.getVerifierKey('cancel');

    expect(asked).toEqual(['/keys/approve.verifier', '/keys/cancel.verifier']);
  });

  // The location is the cache key, not the circuit: an adapter keyed on the circuit name alone files the same bytes
  // under a second key, and this measures that cost of byCircuitName.
  it('the circuit name and the full key location are two entries, and that is the cost', async () => {
    const { asked, source } = sourceWithCache();
    const location = 'contract:90a19bf2/approve?vk=5ac4195f';

    await zkConfigOver(source, byCircuitName, RUNTIME).getVerifierKey('approve');
    await source.artefact('verifier', location);

    expect(
      asked,
      'the same verifying key was fetched twice, under two cache keys, because the interface a ' +
        'call is assembled through names only the circuit'
    ).toEqual(['/keys/approve.verifier', '/keys/approve.verifier']);
  });

  /** A caller that CAN name the location pays nothing for the second entry. */
  it('a caller that knows the location shares the entry the prover uses', async () => {
    const { asked, source } = sourceWithCache();
    const location = 'contract:90a19bf2/approve?vk=5ac4195f';

    await source.artefact('verifier', location);
    await zkConfigOver(source, () => location, RUNTIME).getVerifierKey('approve');

    expect(asked).toEqual(['/keys/approve.verifier']);
  });

  // A wallet resolves locations carried in a transaction: mapping an already-mapped location asks for an artefact
  // that does not exist, invisible under the identity mapping, so this uses another.
  it('resolves a key location as given, without applying the mapping to it twice', async () => {
    const { asked, source } = sourceWithCache();
    const location = 'contract:90a19bf2/approve?vk=5ac4195f';
    const zk = zkConfigOver(source, (circuitId) => `deployment-9/${circuitId}`, RUNTIME);

    // Warmed first: a doubled mapping requests the same URL under another cache key, so only a second fetch shows it.
    await source.artefact('verifier', location);
    expect(asked).toEqual(['/keys/approve.verifier']);

    await zk.asKeyMaterialProvider().getVerifierKey(location);

    expect(
      asked,
      'a key location was put through the circuit-to-location mapping, so it missed the entry ' +
        'the prover had already filled and fetched the same bytes a second time'
    ).toEqual(['/keys/approve.verifier']);
  });

  it('and the circuit-named methods DO apply the mapping, which is the control for that', async () => {
    const { asked, source } = sourceWithCache();
    const zk = zkConfigOver(source, (circuitId) => `deployment-9/${circuitId}`, RUNTIME);

    await zk.getVerifierKey('approve');

    expect(asked).toEqual(['/keys/approve.verifier']);
    /* Same URL, different cache entry - the mapping is what decides the entry. */
    await source.artefact('verifier', 'approve');
    expect(asked).toEqual(['/keys/approve.verifier', '/keys/approve.verifier']);
  });

  it('declares the contract runtime version it was given, which names the ledger its keys are for', async () => {
    const { asked, source } = sourceWithCache();
    /* RED WHEN: the provider cannot say which runtime its keys were compiled for, and every call is refused before it is built. */
    expect(await zkConfigOver(source, byCircuitName, RUNTIME).getArtifactRuntimeVersion()).toBe(RUNTIME);
    /* RED WHEN: declaring the version fetches anything. */
    expect(asked).toEqual([]);
  });

  it('reads the contract runtime version a compiled manifest records, and refuses a manifest that records none', () => {
    /* RED WHEN: the version is read from anywhere but the manifest's own runtime-version, and the keys are placed on the wrong ledger. */
    expect(runtimeVersionOf(MANIFEST, 'the vault')).toBe('runtime-of-these-keys');
    /* RED WHEN: a manifest without a version is answered with a guess, and calls are built for a ledger nobody named. */
    for (const manifest of [{}, null, 'manifest', { 'runtime-version': '' }, { 'runtime-version': 21 }]) {
      expect(() => runtimeVersionOf(manifest, 'the vault'), JSON.stringify(manifest)).toThrow(
        /names no contract runtime for the vault/
      );
    }
  });

  it('reports a failed fetch with the URL and the status, and caches nothing', async () => {
    const asked: string[] = [];
    const impl: typeof fetch = async (url: RequestInfo | URL) => {
      asked.push(String(url));
      return new Response(null, { status: 404 });
    };
    const zk = zkConfigOver(
      httpKeyMaterialSource(BASE, { cache: new MemoryArtefactCache(), fetchImpl: impl }),
      byCircuitName,
      RUNTIME
    );

    await expect(zk.getVerifierKey('approve')).rejects.toThrow(/404 for .*approve\.verifier/);
    await expect(zk.getVerifierKey('approve')).rejects.toThrow(/404/);
    expect(asked, 'a failure was cached, so the second attempt never happened').toHaveLength(2);
  });
});
