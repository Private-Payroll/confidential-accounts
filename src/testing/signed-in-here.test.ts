import type { Server } from 'node:http';

import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { signedInOf } from '../server/authed.js';
import { freshDatabase } from './fresh-store.js';
import { signedInByTheTestHeader } from './signed-in-here.js';

const open: Server[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

describe("the test header's sign-in", () => {
  it('signs each person in through the real check on every request, from one session per person', async () => {
    const { sql, owner } = await freshDatabase();
    const app = express();
    app.get(
      '/who',
      signedInByTheTestHeader(() => sql),
      (_req, res) => {
        res.json({ person: signedInOf(res)?.person.person ?? null });
      }
    );
    const server = await new Promise<Server>((up) => {
      const s = app.listen(0, '127.0.0.1', () => up(s));
    });
    open.push(server);
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('the test server is not listening on a port');
    const ask = async (person?: string) => {
      const r = await fetch(`http://127.0.0.1:${address.port}/who`, {
        headers: person === undefined ? {} : { 'x-test-person': person }
      });
      return [r.status, await r.json()];
    };
    for (let i = 0; i < 3; i += 1) expect(await ask('ada')).toEqual([200, { person: 'ada' }]);
    expect(await ask('bo')).toEqual([200, { person: 'bo' }]);
    expect(await Promise.all([ask('cy'), ask('cy')])).toEqual([
      [200, { person: 'cy' }],
      [200, { person: 'cy' }]
    ]);
    expect((await ask())[0]).toBe(401);
    // RED WHEN: a request issues a sign-in while one for the same person is kept or still being issued.
    const issued = await owner<{ user_id: string }[]>`SELECT user_id FROM sessions ORDER BY user_id`;
    expect(issued.map((r) => r.user_id)).toEqual(['ada', 'bo', 'cy']);
  });
});
