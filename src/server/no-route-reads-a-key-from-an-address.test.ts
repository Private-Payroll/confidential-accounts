import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { codeOf } from '../testing/network-readers.js';

/*
 * No route reads a viewing key from an address: addresses reach logs, proxies, history and the refusal report. Every place
 * a route reads its address is named below; a new one is red until named, and none may read `viewingKey`.
 */
const SERVER = 'src/server';
const routeFiles = readdirSync(SERVER)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.includes('test-support'))
  .sort();

/** Every reading of a request's address in `text`, as `file: what it reads`. */
const addressReads = (file: string, text: string): string[] => {
  const found: string[] = [];
  const reads =
    /\b(?:req|request)\s*\.\s*(?:query\s*(?:\.\s*(\w+)|\[\s*['"`](\w+)['"`]\s*\])?|url\b|originalUrl\b)|\bsearchParams\b|\bURLSearchParams\b|\bquery\s*\[/gu;
  for (const m of text.matchAll(reads)) {
    const before = text.slice(Math.max(0, (m.index ?? 0) - 60), m.index);
    const what = m[1] ?? m[2] ?? m[0].replace(/\s+/gu, '');
    /* The refusal report is handed the address to redact and write down; it is not a route reading it. */
    const reported = /(?:appendRefusal|recordRefusal)\(\s*req\.method,\s*$/u.test(before);
    found.push(`${file}: ${reported ? 'reported ' : ''}${what}`);
  }
  return found;
};

describe('no route reads a viewing key from an address', () => {
  const reads = routeFiles.flatMap((f) => addressReads(f, codeOf(readFileSync(join(SERVER, f), 'utf8'))));

  /* RED WHEN: any route reads `viewingKey` from its query string, under any spelling this sees - the people or state read put back, or a new one. */
  it('reads no viewingKey from any query string', () => {
    expect(reads.filter((r) => /viewingKey/iu.test(r))).toEqual([]);
  });

  /* RED WHEN: a route reads its address anywhere not named here - a whole `req.query`, the raw url, a parsed search - which this cannot see the names in. */
  it('reads its address only where named, and only for what is named', () => {
    expect(reads).toEqual([
      'account-routes.ts: reported req.originalUrl',
      'index.ts: reported req.originalUrl',
      'invitations-route.ts: reported req.originalUrl',
      /* `GET /api/payslips?company=co_…&period=YYYY-MM`: a public label and a month. */
      'payslip-routes.ts: company',
      'payslip-routes.ts: period',
      /* `GET /api/payslips/addresses?company=co_…`: a public label. */
      'payslip-routes.ts: company',
      /* A relay held by another request, then one refused or failed, each written down as every other is. */
      'proposal-relay-steps.ts: reported req.originalUrl',
      'proposal-relay-steps.ts: reported req.originalUrl',
      /* `GET .../tree/headers?after=…&limit=…`: the batch to read after and how many, two whole numbers. */
      'record-manifest-route.ts: after',
      'record-manifest-route.ts: limit',
      /* `GET .../tree/pending?root=…`: a root of the company's records, which every member already reads. */
      'record-manifest-route.ts: root',
      /* What a route threw: the database failure, then the refusal, each written down redacted. */
      'what-a-route-threw.ts: reported req.originalUrl',
      'what-a-route-threw.ts: reported req.originalUrl'
    ]);
  });

  /* RED WHEN: the census reads no file, or misses a read it was written to see, so it would pass on anything. */
  it('sees the reads it is written to see', () => {
    expect(routeFiles).toContain('index.ts');
    expect(routeFiles).toContain('people-route.ts');
    expect(addressReads('x.ts', "const k = String(req.query.viewingKey ?? '');")).toEqual(['x.ts: viewingKey']);
    expect(addressReads('x.ts', "const k = req.query['viewingKey'];")).toEqual(['x.ts: viewingKey']);
    /* RED WHEN: a comment that only names an address is counted as a route reading one. */
    expect(addressReads('x.ts', codeOf('/* handed req.originalUrl */ // req.query.viewingKey\n'))).toEqual([]);
    expect(addressReads('x.ts', 'const { viewingKey } = req.query;')).toEqual(['x.ts: req.query']);
    expect(addressReads('x.ts', 'new URL(req.url, base).searchParams')).toEqual([
      'x.ts: req.url',
      'x.ts: searchParams'
    ]);
  });
});
