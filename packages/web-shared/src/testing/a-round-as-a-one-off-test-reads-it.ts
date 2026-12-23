import type { PayrollRun } from 'vaults-core/core/types.js';
import type { OpenedRound } from 'vaults-web-shared/governed-call-wire.js';
import type { FactsHere } from 'vaults-web-shared/raise-checks-here.js';
import type { OneOffMadeHere, RunMadeHere } from 'vaults-web-shared/what-this-device-made.js';

/** The one-off a device opened a `transfer` proposal as; throws when it opened anything else. */
export const oneOffMadeOf = (opened: OpenedRound): OneOffMadeHere => {
  if (opened.made?.kind !== 'transfer') throw new Error('this proposal was not opened as a one-off payment');
  return opened.made;
};

/** A payroll run of a month with no people and nothing paid. */
export const anEmptyRun = (accountId: string, period: string): PayrollRun => ({
  id: 'run_x',
  accountId,
  period,
  employees: [],
  payslips: [],
  totals: {},
  status: 'draft',
  proposalIds: {}
});

/** A payroll round made here from no payments, for an asset and a company. */
export const nothingPaidOf = (accountId: string, asset: string): Omit<RunMadeHere, 'raising' | 'wallet'> => ({
  kind: 'payroll',
  payKeys: ['00'.repeat(32)],
  identity: { accountId, runId: 'run_x', payKeyEpoch: 0 },
  facts: [],
  records: [],
  asset,
  opensAt: '0',
  closesAt: '1',
  required: '0'
});

const notRead = (what: string) => new Error(`the check under test reads no ${what}`);
/** The facts a check reads, of which only the payments are served: every other read refuses by name. */
export const factsReadingOnly = (circuits: FactsHere['circuits']): FactsHere => ({
  circuits,
  get people(): FactsHere['people'] {
    throw notRead('people');
  },
  get directory(): FactsHere['directory'] {
    throw notRead('directory');
  },
  get policy(): FactsHere['policy'] {
    throw notRead('policy');
  },
  get others(): FactsHere['others'] {
    throw notRead('other runs');
  },
  get live(): FactsHere['live'] {
    throw notRead('live runs');
  },
  get registry(): FactsHere['registry'] {
    throw notRead('assets');
  },
  get rounds(): FactsHere['rounds'] {
    throw notRead('rounds');
  },
  standingOf: () => {
    throw notRead('standing of a proposal');
  },
  get nowInSeconds(): FactsHere['nowInSeconds'] {
    throw notRead('clock');
  },
  get spendingPolicy(): FactsHere['spendingPolicy'] {
    throw notRead('spending policy');
  }
});
