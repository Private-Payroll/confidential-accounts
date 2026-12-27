/** The service's read routes, answered in memory over a test's own service from its reads of one record each. */
import { readPaths } from 'vaults-core/midnight/account-paths.js';
import { manifestPaths } from 'vaults-core/midnight/record-manifest.js';
import {
  assertCompanyRecordKind,
  assertWireRecord,
  companyWirePaths,
  wirePaths
} from 'vaults-core/midnight/sealed-record-wire.js';
import type { InvitationSend } from 'vaults-web-shared/invitation-refusals.js';
import { type ServiceCall } from 'vaults-web-shared/records-source.js';
import { serviceCallOf } from 'vaults-web-shared/service-asks.js';
import { z } from 'zod';

/**
 * What a test's service answers itself; a route left out is answered here, a directory left out is refused. `newest`
 * left out is `as-held`: the newest version it holds of each record. Entries taken with filings are counted either way.
 */
export interface RoutesKept {
  readonly joined?: true;
  readonly directory?: true | 'empty';
  readonly newest?: 'by-the-test' | 'as-held' | 'none-entered';
}

const ACCOUNT_ROUTE = /^\/api\/accounts\/([^/?]+)\//u;

const companyAsked = z.object({
  kind: z.string().transform(assertCompanyRecordKind),
  id: z.string(),
  every: z.boolean().optional()
});
const vaultAsked = z.object({
  vault: z.string(),
  record: z.string().transform(assertWireRecord),
  every: z.boolean().optional()
});
const named = z.object({ store: z.string().optional(), kind: z.string().optional(), id: z.string().optional() });
const versionsHeld = z.object({ versions: z.array(z.object({ version: z.number() })).optional() }).nullable();
const refusedWith = z.object({ status: z.number() });

const listOf = <T extends z.ZodType>(init: RequestInit | undefined, item: T): z.infer<T>[] =>
  z
    .object({ records: z.array(item).default([]) })
    .parse(JSON.parse(String(init?.body ?? '{}')))
    .records.map((r) => item.parse(r));

/** The newest version a service holds of one record, read by its route for every version; 0 for a record it holds none of. */
const heldVersion = async (call: ServiceCall, path: string): Promise<number> => {
  try {
    return Math.max(0, ...(versionsHeld.parse(await call(path))?.versions ?? []).map((v) => v.version));
  } catch (e) {
    if (refusedWith.safeParse(e).data?.status === 404) return 0;
    throw e;
  }
};

/** The newest version the service holds of each record named; 0 for one it holds none of or keeps in no store a test serves. */
const newestHeld = (call: ServiceCall, company: string, names: readonly z.infer<typeof named>[]): Promise<number[]> =>
  Promise.all(
    names.map(async ({ store, kind, id }) => {
      if (store === 'company' && id !== undefined)
        return heldVersion(call, companyWirePaths.versions(company, assertCompanyRecordKind(kind), id));
      if (store === 'vault' && id !== undefined)
        return heldVersion(call, wirePaths.versions(company, id, assertWireRecord(kind)));
      return 0;
    })
  );

const entrySent = z.object({ store: z.string(), kind: z.string(), id: z.string(), version: z.number() });
type Taken = Map<string, number>;
const keyOf = (r: z.infer<typeof named>): string => `${r.store}:${r.kind}:${r.id}`;

/** Counts the entries a write the service took carried: beside what it files, and inside a company record's own body. */
const entriesTaken = (taken: Taken, init: { readonly body?: unknown } | undefined): void => {
  const seen = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return;
    const entry = entrySent.safeParse(value);
    if (entry.success && 'filedBy' in value && 'digest' in value)
      taken.set(keyOf(entry.data), Math.max(taken.get(keyOf(entry.data)) ?? 0, entry.data.version));
    for (const [field, inner] of Object.entries(value))
      if (field === 'body' && typeof inner === 'string' && inner.startsWith('{')) seen(JSON.parse(inner));
      else seen(inner);
  };
  if (typeof init?.body === 'string') seen(JSON.parse(init.body));
};

const joinedCompanyRecords = (call: ServiceCall, company: string, init: RequestInit | undefined) =>
  Promise.all(
    listOf(init, companyAsked).map((a) =>
      call(
        a.every === true
          ? companyWirePaths.versions(company, a.kind, a.id)
          : companyWirePaths.newest(company, a.kind, a.id)
      )
    )
  );

const joinedVaultRecords = (call: ServiceCall, company: string, init: RequestInit | undefined) =>
  Promise.all(
    listOf(init, vaultAsked).map((a) =>
      call(
        a.every === true ? wirePaths.versions(company, a.vault, a.record) : wirePaths.newest(company, a.vault, a.record)
      )
    )
  );

/** What these routes answer to `path` asked as `init`, or `null` when it is not one they answer and the test's own service does. */
const answeredHere = async (
  call: ServiceCall,
  path: string,
  init: RequestInit | undefined,
  kept: RoutesKept,
  taken: Taken
): Promise<{ readonly body: unknown } | null> => {
  const matched = ACCOUNT_ROUTE.exec(path);
  if (matched?.[1] === undefined) return null;
  const company = decodeURIComponent(matched[1]);
  const method = init?.method ?? 'GET';
  if (path === readPaths.records(company) && method === 'POST' && kept.joined !== true)
    return { body: { records: await joinedCompanyRecords(call, company, init) } };
  if (path === readPaths.vaultRecords(company) && method === 'POST' && kept.joined !== true)
    return { body: { records: await joinedVaultRecords(call, company, init) } };
  if (path === readPaths.directory(company) && method === 'GET' && kept.directory !== true) {
    if (kept.directory === 'empty') return { body: { filings: [] } };
    throw new Error(
      `this test's service answers no directory: say \`directory: true\` where it answers it, or \`directory: 'empty'\` where the company has filed none (${path})`
    );
  }
  if (path === manifestPaths.newest(company) && method === 'POST' && kept.newest !== 'by-the-test') {
    const names = listOf(init, named);
    const held = kept.newest === 'none-entered' ? names.map(() => 0) : await newestHeld(call, company, names);
    return { body: { versions: names.map((n, i) => Math.max(held[i]!, taken.get(keyOf(n)) ?? 0)) } };
  }
  return null;
};

/** `call`, a test's own service, with the read routes a view asks; each joined read is answered in the order asked. */
export const readRoutesOver = (call: ServiceCall, kept: RoutesKept = {}): ServiceCall => {
  const taken: Taken = new Map();
  return async (path, init) => {
    const here = await answeredHere(call, path, init, kept, taken);
    if (here !== null) return here.body;
    const answer = await call(path, init);
    entriesTaken(taken, init);
    return answer;
  };
};

/** `send`, a test's own service answered by status and body, with the same read routes as `readRoutesOver`. */
export const readRoutesOverSend = (send: InvitationSend, kept: RoutesKept = {}): InvitationSend => {
  const call = serviceCallOf(send);
  const taken: Taken = new Map();
  return async (path, init) => {
    const here = await answeredHere(call, path, init, kept, taken);
    if (here !== null) return { status: 200, body: here.body };
    const answer = await send(path, init);
    if (answer.status < 300) entriesTaken(taken, init);
    return answer;
  };
};
