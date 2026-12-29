/** The store is loaded by code that runs where there is no page, so nothing in its import tree looks for one. */
import { afterAll, expect, it } from 'vitest';

const NAMES = ['window', 'document', 'location', 'localStorage'];
const looked: string[] = [];
const were = NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

afterAll(() => {
  for (const [name, was] of were)
    if (was === undefined) Reflect.deleteProperty(globalThis, name);
    else Object.defineProperty(globalThis, name, was);
});

it('loads its whole import tree and never asks for a window, a document, an address or a local storage', async () => {
  for (const name of NAMES)
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get: () => {
        looked.push(`${name} ${new Error().stack?.split('\n')[2]?.trim() ?? ''}`);
        return undefined;
      }
    });
  const store = await import('./index.js');
  expect(store.openWalletCache).toBeTypeOf('function');
  /* RED WHEN: a module the store imports reads one of these as it loads. */
  expect(looked).toEqual([]);
});
