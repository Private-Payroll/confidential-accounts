// @vitest-environment node
/** The converter's own files as this wallet serves them, each checked before a proof is made with it. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { ZKConfigRegistry } from '@midnightntwrk/midnight-js-types';
import { converterOn, type ConverterRequest } from 'native-token-converter';
import { INTENT_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CONVERTER, CONVERTER_CIRCUITS } from '../../../scripts/vendor-converter-keys.mjs';
import { walletKeyMaterial } from '../../chain/key-material.js';
import { NETWORK } from '../../config.js';
import { conversionDoors, CONVERTER_KEYS_FOLDER, converterKeys } from './providers.js';

vi.mock('../../config.js', async (real) => ({
  ...(await real<object>()),
  keysServedHere: () => 'http://wallet.test/keys'
}));

const files = dirname(
  createRequire(import.meta.url).resolve(`native-token-converter/converter/${converterOn(NETWORK).address}/deploy`)
);
/** What the wallet's address answers in place of the package's own file. */
let instead: Map<string, Uint8Array>;
beforeEach(() => {
  instead = new Map();
  vi.stubGlobal('fetch', async (url: string) => {
    const file = new URL(url).pathname.replace('/keys/converter/', '');
    return new Response(new Uint8Array(instead.get(file) ?? readFileSync(join(files, file))));
  });
});
afterEach(() => vi.unstubAllGlobals());

const fileOf = (name: string): Uint8Array => new Uint8Array(readFileSync(join(files, name)));

it('reads them from their folder of the wallet’s keys, and the prover finds them by the key a call names', async () => {
  const keys = converterKeys();
  const verifierKey = await keys.getVerifierKey('wrap');
  expect(new Uint8Array(verifierKey)).toEqual(fileOf('keys/wrap.verifier'));
  const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new Uint8Array(verifierKey))).toString('hex');
  const found = await walletKeyMaterial('http://wallet.test/keys', new ZKConfigRegistry([keys])).lookupKey(
    `contract:${converterOn(NETWORK).address}/wrap?vk=${digest}`
  );
  /* RED WHEN: a conversion finds no key to be proved with. */
  expect(found?.proverKey.length).toBe(fileOf('keys/wrap.prover').length);
});

it('are served from the folder they are read from, both circuits of them', () => {
  /* RED WHEN: the keys are copied to one folder and looked for in another, so that no proof can be made. */
  expect([CONVERTER, [...CONVERTER_CIRCUITS].sort()]).toEqual([
    CONVERTER_KEYS_FOLDER,
    ['redeem', 'wrap'] satisfies ConverterRequest['kind'][]
  ]);
});

it('refuses a key, a circuit or a manifest that was changed', async () => {
  for (const file of ['keys/wrap.prover', 'keys/wrap.verifier', 'zkir/wrap.bzkir']) {
    instead = new Map([[file, new Uint8Array([1, 2, 3])]]);
    /* RED WHEN: whoever serves the wallet's files has it prove with one of their own. */
    await expect(converterKeys().get('wrap'), file).rejects.toMatchObject({ name: 'ZkArtifactIntegrityError' });
  }
  const manifest = new TextDecoder().decode(fileOf('compiler/contract-manifest.json'));
  instead = new Map([['compiler/contract-manifest.json', new TextEncoder().encode(`${manifest} `)]]);
  await expect(converterKeys().getVerifierKey('wrap')).rejects.toMatchObject({ name: 'ZkArtifactIntegrityError' });
});

it('gives a call the life that its record is kept by', async () => {
  const { config } = await conversionDoors();
  /* RED WHEN: a conversion can still land after its record says that it no longer can. */
  expect(config).toEqual({ networkId: NETWORK, ttlSeconds: INTENT_LIFETIME_MS / 1000 });
});
