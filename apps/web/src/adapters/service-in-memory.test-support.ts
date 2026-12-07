/** The company's service in memory: each read of many the view sends is answered from a test's reads of one record. */
import type { ServiceCall } from 'vaults-web-shared/records-source.js';
import { z } from 'zod';

import { accountPath, readPaths } from '../../../../src/midnight/account-paths.js';
import { manifestPaths } from '../../../../src/midnight/record-manifest.js';
import {
  assertCompanyRecordKind,
  assertWireRecord,
  companyWirePaths,
  wirePaths
} from '../../../../src/midnight/sealed-record-wire.js';

type Answer = (path: string, init?: RequestInit) => Promise<unknown>;

const readBody = z.object({
  records: z.array(z.unknown()).optional(),
  people: z.array(z.string()).optional(),
  vendors: z.array(z.string()).optional()
});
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

type ReadOfMany = 'records' | 'vault-records' | 'handovers' | 'manifest' | 'directory';

/* Each read of many by the path its own builder makes, so a path that moves is matched where it is built. */
const BUILT: readonly (readonly [ReadOfMany, (company: string) => string])[] = [
  ['records', readPaths.records],
  ['vault-records', readPaths.vaultRecords],
  ['handovers', readPaths.handovers],
  ['manifest', manifestPaths.newest],
  ['directory', readPaths.directory]
];
const MARK = 'company-named-here';

/** The read of many `path` asks for and the company it names, or null for any other path. */
const readOfManyAt = (path: string): { readonly route: ReadOfMany; readonly company: string } | null => {
  for (const [route, build] of BUILT) {
    const [before = '', after = ''] = build(MARK).split(MARK);
    const named = path.slice(before.length, path.length - after.length);
    if (path.startsWith(before) && path.endsWith(after) && named.length > 0 && !named.includes('/'))
      return { route, company: decodeURIComponent(named) };
  }
  return null;
};

/** Each read of many, answered from the single reads the test answers, one for each asked and in the order asked. */
const readOfMany = async (answer: Answer, company: string, route: ReadOfMany, init?: RequestInit): Promise<unknown> => {
  const body = readBody.parse(JSON.parse(String(init?.body ?? '{}')));
  const each = <T>(items: readonly T[], path: (item: T) => string) =>
    Promise.all(items.map((item) => answer(path(item))));
  switch (route) {
    case 'records':
      return {
        records: await each(
          (body.records ?? []).map((r) => companyAsked.parse(r)),
          (r) => (r.every === true ? companyWirePaths.versions : companyWirePaths.newest)(company, r.kind, r.id)
        )
      };
    case 'vault-records':
      return {
        records: await each(
          (body.records ?? []).map((r) => vaultAsked.parse(r)),
          (r) => (r.every === true ? wirePaths.versions : wirePaths.newest)(company, r.vault, r.record)
        )
      };
    case 'handovers':
      return {
        handovers:
          body.vendors !== undefined
            ? await each(body.vendors, (v) => accountPath(company, `/vendors/${encodeURIComponent(v)}/handover`))
            : await each(body.people ?? [], (p) => accountPath(company, `/employees/${encodeURIComponent(p)}/handover`))
      };
    case 'manifest':
      return { versions: (body.records ?? []).map(() => 0) };
    case 'directory':
      return answer(readPaths.directory(company), init).catch(() => ({ filings: [] }));
  }
};

/** The service the page's one transport reaches in a test whose stand-in for the page's requests is `answer`. */
export const answeringTheView = (answer: Answer): { readonly api: Answer; readonly serviceCall: ServiceCall } => ({
  api: answer,
  serviceCall: (path, init) => {
    const many = readOfManyAt(path.split('?')[0]!);
    return many === null ? answer(path, init) : readOfMany(answer, many.company, many.route, init);
  }
});

/** A test's stand-in for the page's transport, `transport`, with the page's one transport (`serviceCall`) answered over its `api`. */
export const withTheView = <T extends { readonly api: Answer }>(
  transport: T
): T & { readonly serviceCall: ServiceCall } => ({ ...transport, ...answeringTheView(transport.api) });
