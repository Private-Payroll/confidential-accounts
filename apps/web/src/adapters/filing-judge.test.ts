// @vitest-environment jsdom
import type { HeldDoors } from 'vaults-web-shared/held-heads-here.js';
import type { FreshJudge } from 'vaults-web-shared/http-sealed-pool-store.js';
import type * as Keyring from 'vaults-web-shared/keyring.js';
import type * as RecordsHeld from 'vaults-web-shared/records-held-here.js';
import type * as ServiceTransport from 'vaults-web-shared/service-transport.js';
import type { DirectoryBelieved } from 'vaults-web-shared/vault-page-doors.js';
import type * as WalletAsks from 'vaults-web-shared/wallet-asks.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Hex } from '../../../../src/core/crypto.js';
import { emptyDirectory } from '../../../../src/midnight/seat-directory.js';
import { aSealedAccount } from '../../../../src/testing/a-sealed-account-of-members.js';
import { holdersAdopting } from '../../../../src/testing/account-holders-adopting.js';
import { accountAddressFrom, companyLabelFrom } from '../../../../src/testing/branded-ids.js';

/*
 * The company's records as this page reads them, its worker and the person's wallet stood in for: the company each read
 * is for, its anchors read only at the wallet's indexer, and the keys a page opens and seals with; it anchors nothing.
 */
const t = vi.hoisted(() => ({
  indexer: { indexerUri: 'https://indexer.wallet.example/api', indexerWsUri: 'wss://indexer.wallet.example/ws' } as {
    indexerUri: string;
    indexerWsUri: string;
  } | null,
  held: [] as HeldDoors[],
  asked: [] as { account: string; indexer: unknown }[],
  builder: null as Error | null,
  vouched: [] as unknown[],
  paths: [] as string[]
}));
vi.mock('./vault-builder.js', () => ({
  theVaultBuilder: async () => {
    if (t.builder !== null) throw t.builder;
    return {
      anchorsOnChain: async (i: { account: string; indexer: unknown }) => {
        t.asked.push(i);
        return [{ head: 'aa'.repeat(32) }];
      },
      anchorHeads: async () => ({ after: [] }),
      anchor: async () => ({ tx: '' }),
      vouchedRunIdentity: async (run: unknown) => {
        t.vouched.push(run);
        return 'ff'.repeat(32);
      }
    };
  }
}));
/* This device holds a seat on another company too: a judge asked about it would open it with that seat. */
vi.mock('vaults-web-shared/keyring.js', async (real) => {
  const keyring = await real<typeof Keyring>();
  return {
    ...keyring,
    seatHeldHere: (id: string) =>
      id === 'acc_other'
        ? {
            signerId: 's_other',
            signingPublicKey: '11'.repeat(32),
            wrappingPublicKey: '22'.repeat(32),
            scope: '33'.repeat(32)
          }
        : keyring.seatHeldHere(id)
  };
});
vi.mock('vaults-web-shared/records-held-here.js', async (real) => ({
  ...(await real<typeof RecordsHeld>()),
  recordsHeldHere: async (doors: HeldDoors) => {
    t.held.push(doors);
    return { records: { held: undefined } };
  }
}));
vi.mock('vaults-web-shared/wallet-asks.js', async (real) => ({
  ...(await real<typeof WalletAsks>()),
  holdersFromTheWallet: async () => ({
    holders: {
      committee: [],
      seats: [],
      adoptedVaults: [],
      vaultThresholds: [],
      approvals: 1,
      threshold: 1,
      policyBar: null
    },
    indexer: t.indexer
  })
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) => {
  /* The service, stood in for: the company's account, a directory with no filing, no newer version of any record, and nothing else. */
  const api = async (path: string, init?: RequestInit) => {
    t.paths.push(path);
    if (path === '/api/accounts/acc_northwind') {
      const served = await import('../../../../src/testing/a-sealed-account-of-members.js');
      const ids = await import('../../../../src/testing/branded-ids.js');
      const account = served.aSealedAccount('acc_northwind', [], {
        companyLabel: ids.companyLabelFrom(`co_${'a7'.repeat(32)}`),
        contractAddress: 'b7'.repeat(32)
      });
      return { ...account, roster: null };
    }
    if (path === '/api/accounts/acc_northwind/directory') return { filings: [] };
    if (path === '/api/accounts/acc_northwind/manifest/newest') {
      const asked: unknown = JSON.parse(String(init?.body));
      const records = typeof asked === 'object' && asked !== null && 'records' in asked ? asked.records : null;
      if (!Array.isArray(records)) throw new Error('the page asked for the newest versions of no records');
      return { versions: records.map(() => 0) };
    }
    throw new Error('the service is stood in for');
  };
  return { ...(await real<typeof ServiceTransport>()), api, serviceCall: api };
});

const judged = await import('./filing-judge.js');

const LABEL = companyLabelFrom(`co_${'a7'.repeat(32)}`);
const ACCOUNT = accountAddressFrom('b7'.repeat(32));
/* The directory a read is handed here: nobody's, read at no chain position. */
const NOBODYS: DirectoryBelieved = {
  dir: emptyDirectory('acc_northwind'),
  holders: { ...holdersAdopting([]), account: ACCOUNT },
  another: new Set(),
  at: () => null,
  leafOf: () => null,
  retiredOnChain: () => null
};
/* What a read of the company's records is handed on this page: read through a view of the company opened afresh. */
const heldDoors = async (): Promise<HeldDoors> => {
  const view = judged.openViewOf('acc_northwind');
  await judged.rosterReadsIn(view, { company: LABEL, account: ACCOUNT }).anchored(NOBODYS, {});
  return t.held[0]!;
};

beforeEach(() => {
  t.held.length = 0;
  t.asked.length = 0;
  t.builder = null;
  t.vouched.length = 0;
  t.paths.length = 0;
  t.indexer = { indexerUri: 'https://indexer.wallet.example/api', indexerWsUri: 'wss://indexer.wallet.example/ws' };
});

describe('THE COMPANY A READ IS FOR', () => {
  it("READS THE COMPANY FOR ITS VIEWING KEY AT THE COMPANY'S OWN ADDRESS ON THE SERVICE", async () => {
    const { vouching } = await heldDoors();
    await expect(vouching!.runs(['ee'.repeat(32)])).rejects.toThrow(/stood in for/u);
    /* RED WHEN: the company is read at any address but its own - another company's key would open its runs. */
    expect(
      t.paths.filter((p) => p !== '/api/accounts/acc_northwind' && !p.startsWith('/api/accounts/acc_northwind/'))
    ).toEqual([]);
    expect(t.paths).toContain('/api/accounts/acc_northwind/proposals');
  });
});

describe("A JUDGE OF ONE VIEW READS ONLY THAT VIEW'S COMPANY", () => {
  /* RED WHEN: a judge handed another company's account reads that company through this view's directory, holders and records. */
  it("refuses to open another company's account through the view, before anything is read", async () => {
    const view = judged.openViewOf('acc_northwind');
    await expect(
      judged.openedHere(view, aSealedAccount('acc_other', [], { companyLabel: LABEL, contractAddress: ACCOUNT }))
    ).rejects.toThrow(/web-21-judge-asked-another-company/u);
    expect(t.paths).toEqual([]);
  });
});

describe("THE ACCOUNT'S ANCHORS, READ AT THE INDEXER THE PERSON'S OWN WALLET NAMES", () => {
  it('A WALLET THAT NAMES NO INDEXER IS SAID SO, AND NOTHING IS READ ANYWHERE ELSE', async () => {
    t.indexer = null;
    const doors = await heldDoors();
    /* RED WHEN: with no indexer from the wallet, the anchors are read elsewhere - the service's, or a default. */
    await expect(doors.onChain()).rejects.toThrow(/your wallet did not name the indexer it reads the chain through/u);
    expect(t.asked).toEqual([]);
  });
});

describe("EVERY READ OF A COMPANY'S RECORDS ON THIS PAGE", () => {
  it("READS THEM AGAINST THE HEAD THE ACCOUNT'S HISTORY HOLDS AT THE WALLET'S INDEXER, AND IS HANDED NOTHING OF THE SERVICE'S CHAIN READ", async () => {
    const doors = await heldDoors();
    /* RED WHEN: the screens' reads are handed the service's chain read - the head would be the service's word again. */
    expect(doors).not.toHaveProperty('service');
    expect(doors!.accountId).toBe('acc_northwind');
    /* RED WHEN: the screens' reads take the account's anchors from anywhere but the wallet's indexer, for this account. */
    expect(await doors.onChain()).toEqual([{ head: 'aa'.repeat(32) }]);
    expect(t.asked).toEqual([{ account: ACCOUNT, indexer: t.indexer }]);
  });

  it("A DEVICE NEW TO THE COMPANY IS HANDED THE RUNS THAT MAY VOUCH FOR A HEAD, EACH RUN'S IDENTITY MADE BY THE ACCOUNT'S FUNCTIONS IN THE PAGE'S WORKER", async () => {
    const { vouching } = await heldDoors();
    const run = {
      root: 'ab'.repeat(32),
      payees: '1',
      opensAt: '1',
      closesAt: '2',
      required: '0',
      vault: 'cd'.repeat(32),
      head: '1a'.repeat(32),
      r: '2b'.repeat(32)
    };
    /* RED WHEN: a read on this page starts from its first header though runs vouch for a later head, or makes a run's identity anywhere but the worker. */
    expect(await vouching!.identity(run)).toBe('ff'.repeat(32));
    expect(t.vouched).toEqual([run]);
  });
});

describe('A RECORD STORE ON THIS PAGE ONLY READS', () => {
  it('is reached through the view with no way to file, so no store that files can be made over it', async () => {
    const { HttpCompanyRecordStore } = await import('vaults-web-shared/http-sealed-pool-store.js');
    const reach = judged.storeReachIn(judged.openViewOf('acc_northwind'));
    /* RED WHEN: the page hands its stores a way to file through a view the page never opens again. */
    expect(reach).not.toHaveProperty('file');
    const judge: FreshJudge = async () => () => null;
    const SECRET = '11'.repeat(32) as Hex;
    /* RED WHEN: a store given a signing secret, which could file, takes the page's reach (the typecheck refuses it). */
    // @ts-expect-error a store that files cannot be given a reach that only reads
    expect(() => new HttpCompanyRecordStore('acc_northwind', reach, SECRET, judge)).not.toThrow();
    expect(new HttpCompanyRecordStore('acc_northwind', reach, null, judge)).toBeInstanceOf(HttpCompanyRecordStore);
  });

  it("lets a store judge a body newer than the view's held answer once more, over the view's one fresh held read", async () => {
    const reach = judged.storeReachIn(judged.openViewOf('acc_northwind'));
    /* RED WHEN: the page's stores are handed no way to read held again, so a body entered after the held read is refused as not entered. */
    expect(await reach.heldAgain?.()).toBe(true);
    /* RED WHEN: the view lets go of held more than once, so a service changing records keeps a screen reading. */
    expect(await reach.heldAgain?.()).toBe(false);
  });
});

describe('THE KEY EVERY PAGE OPENS AND SEALS WITH', () => {
  it("COMES FROM THE COMPANY'S DIRECTORY: NO PAGE TAKES A KEY FROM THE SERVICE'S COPY BUT AS THIS SEAT'S SERVED COPY TO BE CHECKED", async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join, relative } = await import('node:path');
    const root = join(process.cwd(), 'apps/web/src');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const at = join(dir, name);
        if (statSync(at).isDirectory()) walk(at);
        else if (/\.tsx?$/u.test(name) && !/\.test\.tsx?$|\.test-support\.tsx?$/u.test(name)) files.push(at);
      }
    };
    walk(root);
    /* The judges every page reads a company with are built in shared code from this page's doors: read there too. */
    files.push(join(process.cwd(), 'packages/web-shared/src/company-judges.ts'));
    const uses = files.flatMap((f) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .flatMap((line, i) =>
          /\b(?:viewingKeyFor|servedKeyFor)\(|\bunwrapKey\(/u.test(line) && !/^\s*(\*|\/\/|\/\*)/u.test(line)
            ? [{ file: relative(root, f), line: i + 1, text: line.trim() }]
            : []
        )
    );
    /*
     * RED WHEN: a page passes the service's copy of the key, unchecked, where the directory's keys (`companyKeysFor`) go;
     * the judges take it only as this seat's served copy, checked against the directory, and to first open the roster.
     */
    const judges = relative(root, files[files.length - 1]!);
    expect(
      uses.filter(
        (u) =>
          !(u.file === 'adapters/filing-judge.ts' && /served: async \(\) => viewingKeyFor\(/u.test(u.text)) &&
          !(
            u.file === judges &&
            (/served: async \(\) => d\.servedKeyFor\(/u.test(u.text) ||
              /^served = d\.servedKeyFor\(rec\);$/u.test(u.text))
          )
      )
    ).toEqual([]);
    expect(uses.length).toBeGreaterThan(0);
  });

  it("IS ALWAYS THE COMPANY'S KEYS, NEVER A BARE KEY: EVERY PAGE HANDS SHARED CODE ONLY WHAT `companyKeysFor` MAKES", async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join, relative } = await import('node:path');
    const root = join(process.cwd(), 'apps/web/src');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const at = join(dir, name);
        if (statSync(at).isDirectory()) walk(at);
        else if (/\.tsx?$/u.test(name) && !/\.test\.tsx?$|\.test-support\.tsx?$/u.test(name)) files.push(at);
      }
    };
    walk(root);
    const code = files
      .flatMap((f) =>
        readFileSync(f, 'utf8')
          .split('\n')
          .map((line, i) => ({ file: relative(root, f), line: i + 1, text: line.trim() }))
      )
      .filter((l) => !/^(\*|\/\/|\/\*)/u.test(l.text));
    /* RED WHEN: a page names the type that takes a bare key, so a key the service served could be handed on as the company's keys. */
    expect(code.filter((l) => /\bKeysHeld\b/u.test(l.text))).toEqual([]);
    /*
     * Every key a page hands shared code is made by `companyKeysFor` or declared `CompanyKeys`/`CompanyKeyHere` and passed on.
     * RED WHEN: a page passes a bare key - the served copy, a key the wallet released, a literal - where the company's keys go.
     */
    const handed = code.flatMap((l) =>
      [...l.text.matchAll(/\b(viewingKey|companyKeys)\s*[:=]\s*([^,;)}]+)/gu)].map((m) => ({
        ...l,
        value: m[2]!.trim()
      }))
    );
    const fromTheDirectory = /^(await companyKeys(?:Quietly)?For\(|CompanyKeys\b|CompanyKeyHere\b)/u;
    expect(handed.filter((h) => !fromTheDirectory.test(h.value)).map((h) => `${h.file}:${h.line} ${h.value}`)).toEqual(
      []
    );
    expect(handed.length).toBeGreaterThan(5);
  });
});

describe('OPENING A COMPANY ON THIS PAGE', () => {
  it('ANCHORS NOTHING AND CHANGES NO KEY: THE PAGE HOLDS NO DOOR FOR EITHER', () => {
    /* RED WHEN: the page can again start an anchor or a change of the company's key, signed with no press in a seat action's window. */
    expect(Object.keys(judged).filter((k) => /anchor|rotation/iu.test(k))).toEqual([]);
  });
});
