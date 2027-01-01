/** Where Lace is offered: on a test network with a converter alone, decided by the build, and only a Lace that can convert. */
import { fileURLToPath } from 'node:url';

import { NETWORK_IDS } from 'vaults-core/core/networks.js';
import { build, defaultClientConditions, type Rollup } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { laceIsOffered, laceSetting } from '../../lace-offered.js';
import { laceHere, laceIn, lacePresence } from './lace-here.js';

const LACE = { rdns: 'io.lace.wallet', apiVersion: '4.1-canary', connect: () => undefined };
const pageWith = (midnight?: object) => (midnight === undefined ? {} : { midnight });

afterEach(() => vi.unstubAllGlobals());

describe('the networks Lace is offered on', () => {
  it('are the test networks that have a converter, and none where money is real', () => {
    /* RED WHEN: a page for a network where money is real offers a wallet that cannot show who is paid. */
    expect(NETWORK_IDS.filter(laceIsOffered)).toEqual(['undeployed', 'preprod']);
    expect(laceIsOffered('a-network-nobody-knows')).toBe(false);
  });

  /** The modules of a build for one network that starts from the file the page asks for Lace through. */
  const builtFor = async (define: Readonly<Record<string, string>>): Promise<string[]> => {
    const built = await build({
      configFile: false,
      logLevel: 'silent',
      define,
      resolve: { conditions: ['midnight-accounts-source', ...defaultClientConditions] },
      build: {
        write: false,
        minify: false,
        target: 'esnext',
        rollupOptions: {
          input: fileURLToPath(new URL('./lace-here.ts', import.meta.url)),
          preserveEntrySignatures: 'strict',
          external: (id) => !id.startsWith('.') && !id.startsWith('/')
        }
      }
    });
    const outputs = [built].flat().filter((one): one is Rollup.RollupOutput => 'output' in one);
    return outputs.flatMap(({ output }) =>
      output.flatMap((each) => (each.type === 'chunk' ? Object.keys(each.modules) : []))
    );
  };

  it('have its code in their build, and the others do not', async () => {
    const holdsLace = async (define: Readonly<Record<string, string>>) =>
      (await builtFor(define)).some((id) => id.endsWith('/wallets/lace.ts'));
    expect(await holdsLace(laceSetting('preprod'))).toBe(true);
    /* RED WHEN: a build for real money, or for a network with no converter, carries the code that speaks to Lace. */
    expect(await holdsLace(laceSetting('mainnet'))).toBe(false);
    expect(await holdsLace(laceSetting('stagenet'))).toBe(false);
  });

  it.each(['preprod', 'stagenet', 'mainnet'])('are what the page’s own build is set by, for %s', async (NETWORK) => {
    vi.resetModules();
    vi.doMock('midnight-identity/network', async (original) => ({ ...(await original<object>()), NETWORK }));
    const { default: config } = await import('../../vite.config.js').finally(() =>
      vi.doUnmock('midnight-identity/network')
    );
    /* RED WHEN: the page built for a network where money is real offers Lace all the same. */
    expect(config.define).toMatchObject(laceSetting(NETWORK));
    expect(config.define?.['__LACE_OFFERED__']).toBe(String(NETWORK === 'preprod'));
  });

  it('are none in a build that was given no setting', async () => {
    /* RED WHEN: a build that forgot to say offers Lace anyway. */
    expect(lacePresence(pageWith({ x: LACE }))).toBe('not-offered');
    expect(await laceHere()).toBeNull();
  });
});

describe('Lace in the page', () => {
  it('is found by the name it gives itself, among other wallets', () => {
    const other = { ...LACE, rdns: 'example.another' };
    expect(laceIn(pageWith({ a: other, b: LACE }))).toEqual({ lace: LACE, isOld: false });
    /* RED WHEN: another wallet is asked in Lace's place, under Lace's name on the screen. */
    expect(laceIn(pageWith({ a: other }))).toEqual({ lace: null, isOld: false });
    expect(laceIn(pageWith())).toEqual({ lace: null, isOld: false });
  });

  it.each([
    ['here', { a: LACE }],
    ['cannot', { a: { ...LACE, apiVersion: '3.0' } }],
    ['cannot', { mnLace: { enable: () => undefined } }],
    ['absent', {}],
    ['absent', undefined]
  ])('is told as %s', (presence, midnight) => {
    vi.stubGlobal('__LACE_OFFERED__', true);
    expect(lacePresence(pageWith(midnight))).toBe(presence);
  });
});
