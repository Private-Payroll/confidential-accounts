/** The child-record gate lets through only a member of the record's company, its record and membership answered as promises. */
import type { AddressInfo } from 'node:net';

import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ownedBy } from './owned-by.js';

const MEMBERS: Readonly<Record<string, readonly string[]>> = { co_1: ['ada'] };

let base = '';
let server: ReturnType<express.Express['listen']>;
beforeAll(async () => {
  const app = express();
  app.use((req, _res, next) => {
    const p = req.headers['x-test-person'];
    if (typeof p === 'string') req.userId = p;
    next();
  });
  const gate = ownedBy(
    'id',
    async (id) => (id === 'prp_1' ? { accountId: 'co_1' } : null),
    async (accountId, userId) => MEMBERS[accountId]?.includes(userId) ?? false
  );
  app.get('/api/proposals/:id', gate, (_req, res) => {
    res.json({ read: true });
  });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const at = server.address();
  base = `http://127.0.0.1:${typeof at === 'object' && at !== null ? (at satisfies AddressInfo).port : 0}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const statusFor = async (person: string, id: string): Promise<number> =>
  (await fetch(`${base}/api/proposals/${id}`, { headers: { 'x-test-person': person } })).status;

describe('a route keyed by a child record', () => {
  it('lets a member of its company through, and answers 404 to anyone else and for a record that is not there', async () => {
    // RED WHEN a promised membership is read as a truth value, which lets every signed-in person through.
    expect(await statusFor('ada', 'prp_1')).toBe(200);
    expect(await statusFor('eve', 'prp_1')).toBe(404);
    expect(await statusFor('ada', 'prp_2')).toBe(404);
  });
});
