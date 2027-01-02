/** What a device is told when a change of the records did not go through: a refusal is final, an unknown failure is not. */
import express from 'express';
import { NothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { expect, it } from 'vitest';

import { answerAChange } from './proposal-relay-steps.js';

const answered = async (change: () => Promise<unknown>): Promise<{ status: number; body: unknown }> => {
  const app = express();
  app.post('/', (req, res) => answerAChange(req, res, change, () => undefined));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((listening) => server.once('listening', listening));
  try {
    const at = server.address();
    if (at === null || typeof at === 'string') throw new Error('the test server has no port');
    const answer = await fetch(`http://127.0.0.1:${at.port}/`, { method: 'POST' });
    return { status: answer.status, body: await answer.json() };
  } finally {
    server.close();
  }
};

it('answers a refusal by our own rules as final, and a failure nobody marked as one that may have been written down', async () => {
  const refusal = new NothingWasSent('this proposal is already withdrawn. Nothing was sent.');
  expect(await answered(() => Promise.reject(refusal))).toEqual({
    status: 422,
    body: { nothingWasSent: true, error: refusal.message }
  });
  /*
   * RED WHEN: a read that failed after the write is reported as a refusal, so the person does again what was already
   * done.
   */
  expect(await answered(() => Promise.reject(new Error('the database went away')))).toEqual({
    status: 502,
    body: { nothingWasSent: false, error: 'the database went away' }
  });
});
