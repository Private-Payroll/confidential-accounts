import { serviceSource } from 'vaults-web-shared/records-source.js';
import { describe, expect, it } from 'vitest';

import { readPaths } from '../../../../src/midnight/account-paths.js';
import { manifestPaths } from '../../../../src/midnight/record-manifest.js';
import { companyWirePaths, wirePaths } from '../../../../src/midnight/sealed-record-wire.js';
import { answeringTheView } from './service-in-memory.test-support.js';

const CO = 'acc_paths';
const VAULT = 'ab'.repeat(32);

describe("the web tests' service in memory", () => {
  it('answers each read of many at the path its builder makes, and passes any other path on', async () => {
    const asked: string[] = [];
    const { serviceCall } = answeringTheView(async (path) => {
      asked.push(path);
      if (path === readPaths.directory(CO)) throw new Error('this test answers no directory');
      return { filed: null };
    });
    const none = { method: 'POST', body: '{}' };
    // RED WHEN: the stand-in matches a read of many by a path spelled apart from the one its builder makes.
    expect([
      await serviceCall(readPaths.records(CO), none),
      await serviceCall(readPaths.vaultRecords(CO), none),
      await serviceCall(readPaths.handovers(CO), none),
      await serviceCall(manifestPaths.newest(CO), none),
      await serviceCall(readPaths.directory(CO))
    ]).toEqual([{ records: [] }, { records: [] }, { handovers: [] }, { versions: [] }, { filings: [] }]);
    expect(await serviceCall(companyWirePaths.newest(CO, 'person', 'p1'))).toEqual({ filed: null });
    expect(asked).toEqual([readPaths.directory(CO), companyWirePaths.newest(CO, 'person', 'p1')]);
  });

  it("answers the page's own reads of many from the single reads at the paths their builders make", async () => {
    const asked: string[] = [];
    const { serviceCall } = answeringTheView(async (path) => {
      asked.push(path);
      return path.endsWith('/versions') ? { versions: [] } : { filed: null };
    });
    const source = serviceSource(serviceCall, CO);
    await source.records([
      { kind: 'person', id: 'p1' },
      { kind: 'run', id: 'r1', every: true }
    ]);
    await source.vaultRecords([{ vault: VAULT, record: 'pool' }]);
    // RED WHEN: a read of many the page sends is not answered, or a single read is asked at a path no builder makes.
    expect(asked).toEqual([
      companyWirePaths.newest(CO, 'person', 'p1'),
      companyWirePaths.versions(CO, 'run', 'r1'),
      wirePaths.newest(CO, VAULT, 'pool')
    ]);
  });
});
