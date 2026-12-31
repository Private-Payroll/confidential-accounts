// @vitest-environment node
/** The wallet's worker runs where there is no page, so nothing in its whole import tree looks for one. */
import { afterAll, expect, it, vi } from 'vitest';

const NAMES = ['window', 'document', 'location', 'localStorage'];
const looked: string[] = [];
const were = NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

afterAll(() => {
  for (const [name, was] of were)
    if (was === undefined) Reflect.deleteProperty(globalThis, name);
    else Object.defineProperty(globalThis, name, was);
  vi.unstubAllGlobals();
});

it('loads, says it is ready, and none of our modules asks for a window, a document, an address or a local storage', async () => {
  for (const name of NAMES)
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get: () => {
        looked.push(`${name} ${new Error().stack?.split('\n')[2]?.trim() ?? ''}`);
        return undefined;
      }
    });
  const said: unknown[] = [];
  vi.stubGlobal('self', { postMessage: (word: unknown) => said.push(word), addEventListener: () => undefined });
  await import('./wallet-worker-entry.js');
  expect(said).toEqual([{ kind: 'ready' }]);
  /* A library asks whether there is a window and goes on without; one that needs it would have thrown.
   * RED WHEN: a module of ours that the worker loads reads one of these as it loads. */
  expect(looked.filter((at) => !at.includes('/node_modules/'))).toEqual([]);
});
