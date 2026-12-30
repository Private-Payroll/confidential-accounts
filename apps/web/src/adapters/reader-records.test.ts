// @vitest-environment jsdom
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { newSigningKeypair } from 'vaults-core/core/crypto.js';
import { signRunFiling } from 'vaults-core/core/run-filing.js';
import { type Purpose, sealRecord } from 'vaults-core/core/sealed-records.js';
import type { PurposeWrapsHeld as Held } from 'vaults-web-shared/purpose-wraps.js';
import type * as serviceTransportModule from 'vaults-web-shared/service-transport.js';
import type * as vaultPageDoorsModule from 'vaults-web-shared/vault-page-doors.js';
import type * as walletAsksModule from 'vaults-web-shared/wallet-asks.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as companyProposalsModule from './company-proposals.js';
import type * as readerJudgeModule from './reader-judge.js';
import type { ReaderCompany, ReaderLink } from './reader-records.js';

/* What a reader reads of a company with the purpose keys its wallet released, what a link that is not the company's does, and
 * what "not found" says. The service and the chain are stood in for; the runs are sealed and opened with the real record code. */
const t = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  notFound: [] as string[],
  proposalArgs: [] as unknown[][],
  walletAsked: 0,
  /* The runs the service lists, every one of them named by the records. */
  runs: [] as readonly { readonly id: string }[]
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) => {
  const actual = await real<typeof serviceTransportModule>();
  return (await import('./service-in-memory.test-support.js')).withTheView({
    ...actual,
    api: async (path: string) => {
      if (t.notFound.includes(path)) throw new actual.NotOnTheService('not found');
      if (!(path in t.answers)) throw new Error(`no answer for ${path}`);
      return t.answers[path];
    }
  });
});
/* Who holds the company, as the reader's own wallet reads the chain: asked once for each opening of the page. */
vi.mock('vaults-web-shared/wallet-asks.js', async (real) => ({
  ...(await real<typeof walletAsksModule>()),
  holdersFromTheWallet: async () => {
    t.walletAsked += 1;
    return {
      holders: {
        committee: [],
        threshold: 1,
        seats: [],
        approvals: 1,
        adoptedVaults: [],
        vaultThresholds: [],
        policyBar: null
      },
      indexer: null
    };
  }
}));
/* The records the directory names, stood in for: every run served, each filed by a seat it believes. */
vi.mock('vaults-web-shared/vault-page-doors.js', async (real) => ({
  ...(await real<typeof vaultPageDoorsModule>()),
  judgeIn: () => () => null,
  namedHere: () => t.runs.map((r) => r.id)
}));
vi.mock('./reader-judge.js', async (real) => ({
  ...(await real<typeof readerJudgeModule>()),
  readerDirectoryIn: (_view: unknown, _link: unknown, held: unknown) => async () => ({ held })
}));
vi.mock('./company-proposals.js', async (real) => ({
  ...(await real<typeof companyProposalsModule>()),
  runsPaidFromTheChain: async (_at: unknown, _sealed: unknown, runs: unknown) => runs,
  proposalsHere: async (...args: unknown[]) => {
    t.proposalArgs.push(args);
    const standing = {
      status: 'open',
      shown: 'open',
      approvals: 1,
      needed: 2,
      raisedAt: '2026-09-20T10:00:00.000Z',
      filer: '1a'.repeat(32),
      raised: true,
      outrun: false
    };
    return {
      believed: [{ opened: { id: 'p1', kind: 'payroll', proposedBy: 's1' }, standing }],
      unreadable: [{ id: 'p9', kind: 'unreadable' }]
    };
  }
}));

const { readReaderCompany, READER_OF, READER_REFUSED } = await import('./reader-records.js');
const { purposeKeysAt } = await import('vaults-web-shared/purpose-wraps.js');

const KEY = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
const labelOf = (byte: string) => readCompanyLabel(`co_${byte.repeat(32)}`)!;
const addressOf = (byte: string) => readAccountAddress(byte.repeat(32))!;
const LABEL = labelOf('c1');
const ADDRESS = addressOf('c0');
const held = (keys: readonly (readonly [Purpose, string])[]): Held => ({
  kind: 'purpose-wraps',
  accountId: 'c1',
  byEpoch: new Map([[1, new Map(keys)]]),
  unopened: []
});
const ACCOUNTANT = held([
  ['payroll', KEY(1)],
  ['proposals', KEY(2)],
  ['roster', KEY(3)]
]);
const LIMITED = held([
  ['proposals', KEY(2)],
  ['roster', KEY(3)]
]);
const LINK: ReaderLink = { id: 'c1', label: LABEL, account: ADDRESS };
const keys = (h: Held) => purposeKeysAt(h, 1);
const ROUTE = (r = '') => `/api/accounts/c1${r}`;
const FILES_RUNS = newSigningKeypair().secret;
/** A run as a seat of the company files it: signed over its whole record. */
const sealedRun = (id: string, period: string, keyEpoch: number) =>
  signRunFiling(
    'c1',
    {
      id,
      accountId: 'c1',
      period,
      status: 'draft',
      payslips: [],
      keyEpoch,
      sealed: sealRecord(
        'payroll',
        'c1',
        { employees: [{ id: 'e1', name: 'Ana', asset: 'f0'.repeat(32), amount: 5n }], totals: {}, proposalIds: {} },
        keys(ACCOUNTANT)
      )
    },
    FILES_RUNS
  );
const SIGNING = '1a'.repeat(32);
const account = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  companyLabel: LABEL,
  contractAddress: ADDRESS,
  roster: {
    company: 'c1',
    kind: 'roster',
    id: 'roster',
    version: 2,
    keyEpoch: 1,
    sealed: sealRecord(
      'roster',
      'c1',
      { name: 'Acme', signers: [{ id: 's1', name: 'Priya', signingPublicKey: SIGNING }] },
      keys(ACCOUNTANT)
    )
  },
  ...over
});

const serves = (runs: readonly { readonly id: string }[]) => {
  t.runs = runs;
  return runs;
};

beforeEach(() => {
  t.notFound = [];
  t.proposalArgs = [];
  t.walletAsked = 0;
  t.answers = {
    [ROUTE()]: account(),
    [ROUTE('/runs')]: serves([
      sealedRun('run_0000000000r0', '2026-09', 1),
      sealedRun('run_0000000000r1', '2026-10', 1)
    ]),
    [ROUTE('/proposals')]: []
  };
});

describe('A READER READS A COMPANY WITH ITS PURPOSE KEYS', () => {
  it('OPENS THE RUNS WITH THE PAYROLL KEY, NEWEST PERIOD FIRST, AND HANDS THE PROPOSALS THE KEYS AND NO COMPANY KEY', async () => {
    const read: ReaderCompany = await readReaderCompany(ACCOUNTANT, LINK);
    /* RED WHEN: a run a reader's payroll key opens is not read, or the runs are not newest first. */
    expect(read.of === READER_OF.open && read.runs.of === 'read' ? read.runs.value.map((r) => r.period) : null).toEqual(
      ['2026-10', '2026-09']
    );
    /* RED WHEN: the proposals are read with anything but the purpose keys the wallet released. */
    expect(t.proposalArgs[0]![4]).toBe(ACCOUNTANT);
    /* RED WHEN: a proposal the page cannot open is left out of the list instead of listed as unreadable. */
    expect(
      read.of === READER_OF.open && read.proposals.of === 'read' ? read.proposals.value.map((p) => p.id) : null
    ).toEqual(['p1', 'p9']);
    /* RED WHEN: one opening of the reader's page asks the reader's wallet who holds the company more than once. */
    expect(t.walletAsked).toBe(1);
  });

  it('SHOWS THE RUNS THAT OPEN AND LISTS A RUN SEALED AT AN EPOCH THE GRANT NEVER WRAPPED AS ONE THAT DID NOT', async () => {
    t.answers[ROUTE('/runs')] = serves([
      sealedRun('run_0000000000r2', '2026-11', 2),
      sealedRun('run_0000000000r0', '2026-09', 1)
    ]);
    const read = await readReaderCompany(ACCOUNTANT, LINK);
    const runs = read.of === READER_OF.open && read.runs.of === 'read' ? read.runs.value : null;
    /* RED WHEN: one run sealed after the keys the grant wrapped makes the whole list unreadable, or the run that opens is left out. */
    expect(runs?.filter((r) => !r.unread).map((r) => r.period)).toEqual(['2026-09']);
    /* RED WHEN: a run that does not open is dropped without a row, or shown as read. */
    expect(runs?.filter((r) => r.unread).map((r) => [r.id, r.period])).toEqual([['run_0000000000r2', '2026-11']]);
  });

  it('SAYS A KIND THE SERVICE DOES NOT SERVE THIS READER IS NOT IN ITS ACCESS, AND NOT THAT THE GRANT WAS TAKEN AWAY', async () => {
    t.notFound = [ROUTE('/runs')];
    const read = await readReaderCompany(LIMITED, LINK);
    /* RED WHEN: a limited reader's runs "not found" reads as unreadable, or as a refusal of the whole company. */
    expect(read.of === READER_OF.open ? read.runs.of : null).toBe('not-in-access');
    expect(read.of === READER_OF.open ? read.proposals.of : null).toBe('read');
  });

  it('NAMES WHO RAISED A PROPOSAL FROM THE ROSTER OPENED WITH THE ROSTER KEY, AND NAMES NOBODY WHEN THE GRANT HOLDS NO ROSTER KEY', async () => {
    const raisedBy = async (h: Held) => {
      const r = await readReaderCompany(h, LINK);
      return r.of === READER_OF.open && r.proposals.of === 'read' ? r.proposals.value[0]!.raisedBy : 'unread';
    };
    /* RED WHEN: the roster's signers are not handed to the proposals' rows. */
    expect(await raisedBy(ACCOUNTANT)).toBe('Priya');
    /* RED WHEN: a roster that does not open with this reader's keys is read as if it had. */
    expect(
      await raisedBy(
        held([
          ['payroll', KEY(1)],
          ['proposals', KEY(2)]
        ])
      )
    ).toBeNull();
  });

  it('REFUSES A LINK WHOSE LABEL OR ADDRESS IS NOT THE ONE THE SERVICE HOLDS FOR THE COMPANY, BEFORE OPENING ANYTHING', async () => {
    /* RED WHEN: a link naming another label or another contract opens the company's records. */
    for (const link of [
      { ...LINK, label: labelOf('d2') },
      { ...LINK, account: addressOf('d0') },
      { ...LINK, id: 'c2' }
    ]) {
      t.answers['/api/accounts/c2'] = account({ id: 'c2' });
      expect(await readReaderCompany(ACCOUNTANT, link)).toEqual({
        of: READER_OF.refused,
        why: READER_REFUSED.notTheCompanys
      });
    }
    expect(t.proposalArgs).toEqual([]);
    /* RED WHEN: a company the service cannot answer for is shown as opened or as not the company's. */
    t.notFound = [ROUTE()];
    expect(await readReaderCompany(ACCOUNTANT, LINK)).toEqual({ of: READER_OF.refused, why: READER_REFUSED.unreached });
  });
});
