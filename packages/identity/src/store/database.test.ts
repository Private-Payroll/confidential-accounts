/** A transaction refused at the limit is written by nobody later, and one already completing is believed. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { type TestBrowser, testBrowser } from './browser-store.test-support.js';
import { openDatabase, runTransaction, type Step } from './database.js';

let browser: TestBrowser;
let db: IDBDatabase;
beforeEach(async () => {
  browser = testBrowser();
  db = await openDatabase(() => browser.factory, {
    name: 'one',
    version: 1,
    upgrade: (made) => {
      made.createObjectStore('rows');
    }
  });
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
});

const put = (step: Step<string>) => {
  step.store('rows').put(1, 'k');
  step.done('kept');
};

it('believes a transaction that has begun to complete when the limit comes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const running = runTransaction<string>(db, ['rows'], 'readwrite', {}, (step) => {
    put(step);
    step.store('rows').transaction.commit();
  });
  vi.advanceTimersByTime(5000);
  /* RED WHEN: a write that is kept is told as refused, so a person does it twice. */
  await expect(running).resolves.toBe('kept');
});

it('answers only once the whole transaction is complete', async () => {
  const seen: string[] = [];
  await runTransaction<string>(db, ['rows'], 'readwrite', {}, (step) => {
    step.store('rows').transaction.addEventListener('complete', () => seen.push('complete'));
    step.read(step.store('rows').put(1, 'k'), () => {
      seen.push('request');
      step.done('kept');
    });
  }).then(() => seen.push('told'));
  expect(seen).toEqual(['request', 'complete', 'told']);
});

it('undoes everything when its own code throws after a write', async () => {
  const refusal = new Error('no');
  const running = runTransaction<string>(db, ['rows'], 'readwrite', {}, (step) => {
    step.read(step.store('rows').put(1, 'k'), () => {
      throw refusal;
    });
  });
  await expect(running).rejects.toBe(refusal);
  expect(await browser.raw('one', 'rows', 'readonly', (s) => s.count())).toBe(0);
});
