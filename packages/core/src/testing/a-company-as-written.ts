import { readFileSync } from 'node:fs';

import { z } from 'zod';

import { sealedShape, servedProposalsOf, servedRunsOf } from '../core/company-records-served.js';
import { servedPeopleOf } from './people-as-written.js';

/** A fixture file the service wrote, read with each amount written `{ "bigint": "..." }` as a bigint. */
export const aFixtureRead = (url: URL): unknown =>
  JSON.parse(readFileSync(url, 'utf8'), (_k, v: unknown) =>
    typeof v === 'object' && v !== null && 'bigint' in v && typeof v.bigint === 'string' ? BigInt(v.bigint) : v
  );

/** One company as the service wrote it in a fixture, each part read whole by the reader a device reads it with. */
export const aCompanyAsWritten = z.object({
  account: z.string(),
  viewingKey: z.string(),
  people: z.unknown().transform(servedPeopleOf),
  sealedState: sealedShape,
  runs: z.unknown().transform(servedRunsOf),
  proposals: z.unknown().transform(servedProposalsOf),
  openProposals: z.array(z.object({ id: z.string(), approvals: z.number() }))
});

/** A payment as a fixture wrote it: the kind of its payee's address, its token and its amount. */
export const aPaymentAsWritten = z.object({
  payee: z.object({ kind: z.string() }),
  token: z.string(),
  amount: z.bigint()
});
