import { readFileSync } from 'node:fs';

import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountPaymentFacts } from 'midnight-identity/profile/records-key';
import { describe, expect, it, vi } from 'vitest';

import type * as PeopleReadHereModule from '../../../../packages/web-shared/src/people-read-here.js';
import { type CheckedHeads, treeKeptInMemory } from '../../../../packages/web-shared/src/tree-kept-here.js';
import { fromHex, toHex } from '../../../../src/core/crypto.js';
import { ONE_OFF_KIND, ONE_OFF_VERSION } from '../../../../src/midnight/one-off-kind.js';
import type { SealedCompanyRecord } from '../../../../src/midnight/sealed-record-wire.js';
import { aWorkerAnswering } from '../../../../src/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { acmeAccountOf } from '../../../../src/testing/acme-account-of-signers.js';
import { accountAddressFrom } from '../../../../src/testing/branded-ids.js';
import { VIEWING_KEY_FIELD } from '../../scripts/viewing-key-tripwire.mjs';
import {
  aChainServing,
  aCompanyKeyHere,
  aCompanyOfOneSeat,
  aDirectoryWith,
  judgesServing
} from './a-company-reach.test-support.js';
import { NO_VIEW_OPENED } from './step-views.test-support.js';

/*
 * A one-off payment and a payroll run read the company's records through the same door (`companyRecordsFor`), so a
 * payment decides on what is read one way. Pinned: what each part reads, and that no payment action builds its own door.
 */
const t = vi.hoisted(() => ({ readers: [] as Parameters<typeof PeopleReadHereModule.readPeopleHere>[0][] }));
vi.mock('../../../../packages/web-shared/src/people-read-here.js', async (real) => ({
  ...(await real<typeof PeopleReadHereModule>()),
  readPeopleHere: async (d: Parameters<typeof PeopleReadHereModule.readPeopleHere>[0]) => {
    t.readers.push(d);
    return { people: [], notBelieved: [], notPayable: [] };
  }
}));

const { companyRecordsFor, paidAmongFor, pureCircuits } = await import('./company-records-in-the-wallet.js');

const LABEL = drawCompanyLabel();
const ACCOUNT = accountAddressFrom('c0'.repeat(32));
const KEYS = aCompanyKeyHere();
const POLICY = { threshold: 2, limitsByRole: { admin: {} } };
const DIRECTORY = await aDirectoryWith('acc_1', []);
const PURE = await pureCircuits();
const HEAD = 'ab'.repeat(32);
const A_POLICY: SealedCompanyRecord = {
  company: 'acc_1',
  kind: 'spending-policy',
  id: 'p1',
  version: 1,
  keyEpoch: 0,
  sealed: { iv: '', tag: '', body: '' },
  wrapped: []
};
const entryOf = (leaf: string) => toHex(PURE.account.paidMovementOf(fromHex(leaf))).toLowerCase();

/* The step's view, as the people and vendors are read through it: only its reads, each logged. */
const viewOf = (log: string[]) => ({
  ...NO_VIEW_OPENED.current(),
  company: 'acc_1',
  list: async (kind: string) => {
    log.push(`view list ${kind}`);
    return {};
  },
  records: async (asked: readonly unknown[]) => {
    log.push(`view records ${asked.length}`);
    return asked.map(() => ({}));
  },
  vendorHandovers: async (vendors: readonly string[]) => vendors.map(() => ({ inbox: null }))
});

const reachOf = (log: string[], view: ReturnType<typeof viewOf>) =>
  aCompanyOfOneSeat({
    stepView: { current: () => view, again: () => view },
    label: LABEL,
    account: ACCOUNT,
    leaf: 'aa'.repeat(32),
    judges: judgesServing({
      directoryHereFor: () => async () => DIRECTORY,
      filingJudgeFor: () => async () => () => null
    }),
    companyKeys: KEYS,
    roster: async () => ({
      ...acmeAccountOf('acc_1', [], ACCOUNT, LABEL),
      policy: POLICY,
      notBelieved: [],
      refused: []
    }),
    builder: aWorkerAnswering({
      roundsOnChain: async (q) => {
        log.push(`rounds seat=${q.seat} ${JSON.stringify(q.indexer)}`);
        return {};
      }
    }),
    chain: aChainServing({
      indexer: { indexerUri: 'https://indexer.wallet.example', indexerWsUri: 'wss://indexer.wallet.example' },
      payments: async () => {
        log.push('payments read');
        return (entries: readonly string[]): AccountPaymentFacts => {
          log.push(`payments asked ${entries.join(',')}`);
          return {
            payKeyCommitments: [],
            payKeyLinks: [],
            payKeyWraps: [],
            held: [entries[1]!],
            heldBefore: [],
            openRounds: [],
            entries: entries.length
          };
        };
      }
    })
  });
const code = (file: string): string =>
  readFileSync(new URL(file, import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/^\s*\/\/.*$/gmu, '');

describe("ONE RECORDS DOOR SERVES EVERY PAYMENT ACTION, FROM THIS WALLET'S OWN READS", () => {
  it('reads the people, the ceilings, the checked heads, the payments and where proposals stand where this wallet reads them', async () => {
    const log: string[] = [];
    const view = viewOf(log);
    const r = reachOf(log, view);
    const tree = treeKeptInMemory();
    const heads: CheckedHeads = {
      latest: { seq: 3, head: HEAD, root: '0c'.repeat(32), dirVersion: 0 },
      fromZero: null,
      heads: [HEAD]
    };
    await tree.checked.write('acc_1', heads);
    const records = companyRecordsFor(r, { treeKept: () => tree }, PURE);
    /* RED WHEN: a run is drawn or raised over people this wallet did not read and judge itself, with the company's own keys. */
    await records.people();
    const reader = t.readers[0]!;
    expect(reader.company.id).toBe('acc_1');
    expect(Reflect.get(reader.company, VIEWING_KEY_FIELD)).toBe(KEYS);
    /* RED WHEN: the people are read around the step's view, by a request of the reader's own, or through anything that can write. */
    expect('send' in reader).toBe(false);
    expect(reader.view).toBe(view);
    /* RED WHEN: the company's ceilings come from anything but the roster this wallet opens. */
    expect(await records.policy()).toEqual(POLICY);
    /* RED WHEN: the head a raise vouches for is not one this wallet checked itself. */
    expect(await records.checked!()).toEqual(heads);
    /* RED WHEN: what the account records as paid, or where a proposal stands, is read from anything but this wallet's indexer with this seat. */
    const paid = await paidAmongFor(records, PURE)(['00'.repeat(32), '02'.repeat(32)]);
    expect(paid).toEqual({ known: true, paid: ['02'.repeat(32)] });
    await records.roundsOnChain!([HEAD]);
    /* RED WHEN: a second question of the same step reads the account's record of payments from the chain again. */
    await records.payments.read(['04'.repeat(32)]);
    expect(log).toEqual([
      'payments read',
      `payments asked ${entryOf('00'.repeat(32))},${entryOf('02'.repeat(32))}`,
      `rounds seat=${r.seat.signingSecret} ${JSON.stringify(r.chain.indexer)}`,
      `payments asked ${'04'.repeat(32)}`
    ]);
    /* RED WHEN: a one-off's record is read around the step's view, by a request of the store's own. */
    log.length = 0;
    await expect(records.oneOffs.at(ONE_OFF_KIND, 'o1', ONE_OFF_VERSION)).rejects.toThrow(/could not be read/u);
    expect(log).toEqual(['view records 1']);
    /* RED WHEN: a payment can file a spending policy through the records it reads. */
    await expect(records.spendingPolicies!.file(A_POLICY)).rejects.toThrow(/files no spending policy/u);
  });

  it('no payment action builds a records door of its own beside the one door', () => {
    for (const file of ['./one-off-payment.ts', './raise-run.ts']) {
      const text = code(file);
      /* RED WHEN: a payment action reads the company's records through a door it builds itself, so two doors read them two ways. */
      expect(text, file).toMatch(/\bcompanyRecordsFor\(/u);
      for (const own of [
        /\bpaidMovementOf:\s*\(/u,
        /\bspendingPolicies:\s*\{/u,
        /\bchainReadThroughTheWallet\(/u,
        /\bimport\('[./]*contracts\/managed\/contract\/index\.js'\)/u
      ]) {
        expect(text, `${file} ${own}`).not.toMatch(own);
      }
    }
  });
});
