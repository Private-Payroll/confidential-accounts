/** Whoever holds only the cache hears a forget, so that it does not save the wallet again. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { newSecret } from '../keys/derivation.js';
import { type TestBrowser, testBrowser, testPasskey } from './browser-store.test-support.js';
import { whenForgotten } from './index.js';

let browser: TestBrowser;
beforeEach(() => {
  browser = testBrowser();
});
afterEach(() => {
  browser.close();
});

it('hears the id of a wallet that a tab forgets, nothing else, and nothing after it stops', async () => {
  const heard: string[] = [];
  const stop = whenForgotten((id) => heard.push(id));
  const tab = browser.tab();
  const landed = (seen: readonly string[]) =>
    tab.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('first')], seen });
  const first = await landed([]);
  const second = await landed([first]);
  await tab.forgetWallet(first);
  /* RED WHEN: a forget is not heard, or a wallet that was only landed or changed is told as forgotten. */
  await vi.waitFor(() => {
    expect(heard).toEqual([first]);
  });
  stop();
  await tab.forgetWallet(second);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(heard).toEqual([first]);
});
