/** A database failure reaches a device as 503 with a plain sentence, from a route and from a middleware alike; a refusal stays 400. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { freshDatabase } from '../testing/fresh-store.js';
import { portOf } from '../testing/port-of.js';
import { ownedBy } from './owned-by.js';
import { databaseFailuresAnswered, RECORDS_UNREACHABLE, wrap } from './what-a-route-threw.js';

/** What a real database says about a table it does not hold. */
const aServerError = async (): Promise<unknown> => {
  const { sql } = await freshDatabase();
  return sql`SELECT 1 FROM no_such_table`.then(
    () => new Error('the database answered a table it does not hold'),
    (e: unknown) => e
  );
};

/** A connection that dropped, as postgres.js reports one. */
const aDroppedConnection = (): Error =>
  Object.assign(new Error('write CONNECTION_CLOSED 127.0.0.1:5432'), { code: 'CONNECTION_CLOSED' });

let server: Server;
let logs: string;
const served = async (thrown: unknown): Promise<string> => {
  const app = express();
  app.get(
    '/route',
    wrap(async () => {
      throw thrown;
    })
  );
  app.get(
    '/owned/:id',
    ownedBy(
      'id',
      async () => {
        throw thrown;
      },
      async () => true
    ),
    (_req, res) => res.json({})
  );
  app.use(databaseFailuresAnswered);
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return `http://127.0.0.1:${portOf(server)}`;
};

describe('what a route threw', () => {
  beforeEach(() => {
    logs = mkdtempSync(join(tmpdir(), 'refused-'));
    vi.stubEnv('REFUSAL_LOG', join(logs, 'refused'));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    rmSync(logs, { recursive: true, force: true });
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('A DATABASE THAT ANSWERS WITH AN ERROR IS 503, IN THE SERVICE OWN WORDS, FROM A ROUTE AND A MIDDLEWARE', async () => {
    // RED WHEN: a database failure answers as a refusal of the request, or carries the database's own words.
    const thrown = await aServerError();
    const at = await served(thrown);
    for (const path of ['/route', '/owned/x']) {
      const r = await fetch(`${at}${path}`);
      expect(r.status).toBe(503);
      expect(r.headers.get('retry-after')).toBe('2');
      const text = await r.text();
      expect(JSON.parse(text)).toEqual(RECORDS_UNREACHABLE);
      expect(text).not.toContain('no_such_table');
    }
  });

  it('A CONNECTION THAT DROPPED IS 503 TOO', async () => {
    // RED WHEN: a connection failure is told apart from the database's own errors and answered as a refusal.
    const at = await served(aDroppedConnection());
    for (const path of ['/route', '/owned/x']) expect((await fetch(`${at}${path}`)).status).toBe(503);
  });

  it('a refusal the route made stays 400 with its own sentence, and anything else reaches the default handler', async () => {
    // RED WHEN: every throw is answered as the database failing.
    const at = await served(new Error('this company has no such vault'));
    const r = await fetch(`${at}/route`);
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'this company has no such vault' });
    expect((await fetch(`${at}/owned/x`)).status).toBe(500);
  });

  it('the service answers this way: its routes are wrapped here, and the handler is its last', () => {
    // RED WHEN: the service keeps a wrap of its own, or mounts a route after the handler, which it would never reach.
    const index = readFileSync(new URL('index.ts', import.meta.url), 'utf8');
    expect(index).toContain("import { databaseFailuresAnswered, wrap } from './what-a-route-threw.js';");
    const handler = index.indexOf('app.use(databaseFailuresAnswered);');
    expect(handler).toBeGreaterThan(index.lastIndexOf('await mountRecordsAndChainRoutes('));
    expect(index.slice(handler)).not.toMatch(/app\.(use|get|post|put|delete)\((?!databaseFailuresAnswered)/u);
  });
});
