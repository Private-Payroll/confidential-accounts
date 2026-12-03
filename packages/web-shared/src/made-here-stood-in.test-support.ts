/* What a device makes from the company's records and the proposal it opens, stood in for by what each case sets. */
import type { LedgerForm } from '../../../src/core/assets.js';
import type { OpenedRound } from './governed-call-builder.js';
import type { RoundOnThePage } from './governed-call-on-device.js';
import type * as MaterialMadeHere from './material-made-here.js';
import type { LegPaymentsOnTheWire, RaiseOrderOnTheWire, RetryOrderOnTheWire } from './payroll-run-on-device.js';
import type * as RetryRaisedHere from './retry-raised-here.js';
import type * as RoundOpenedHere from './round-opened-here.js';
import type * as RunRaisedHere from './run-raised-here.js';

type Which = { asset?: string; form?: LedgerForm };

/** What a raise or a retry is made from on this device, as the page's modules make it. */
export interface MadeHereDoors {
  legPayments(runId: string, viewingKey: string, which?: Which): Promise<LegPaymentsOnTheWire>;
  retryPayments(
    runId: string,
    viewingKey: string,
    indices: readonly number[],
    which?: Which
  ): Promise<LegPaymentsOnTheWire>;
  raiseOrder(runId: string, viewingKey: string, which?: Which): Promise<RaiseOrderOnTheWire>;
  retryOrder(runId: string, viewingKey: string, proposalId: string, which?: Which): Promise<RetryOrderOnTheWire>;
}

/** What each stand-in answers with: set by a case, or by the device it builds. */
export interface Seams {
  made: MadeHereDoors;
  opens: (proposalId: string, viewingKey: string, forARaise: boolean) => Promise<OpenedRound>;
  raiseLeg: () => Promise<RoundOnThePage>;
  raiseRetry: () => Promise<RoundOnThePage>;
  /** The seat whose filing of each proposal the opener believes. */
  filedBy: string;
  /** The deadline the opener reads from each proposal's signed record, in seconds. */
  raiseBy: string | undefined;
}

const notSet = (what: string) => (): never => {
  throw new Error(`no case set what ${what} answers`);
};

export const seams: Seams = {
  made: {
    legPayments: notSet("a leg's payments"),
    retryPayments: notSet("a retry's payments"),
    raiseOrder: notSet("a raise's order"),
    retryOrder: notSet("a retry's order")
  },
  opens: notSet('the opener'),
  raiseLeg: notSet("a leg's raise"),
  raiseRetry: notSet("a retry's raise"),
  filedBy: 'a7'.repeat(32),
  raiseBy: '2000'
};

/** The module that makes a raise from the records, answering from `seams.made`. */
export const madeAsStoodIn = (real: typeof MaterialMadeHere) => ({
  ...real,
  legPaymentsHere: (_r: unknown, _a: string, runId: string, viewingKey: string, which?: Which) =>
    seams.made.legPayments(runId, viewingKey, which),
  retryPaymentsHere: (
    _r: unknown,
    _a: string,
    runId: string,
    viewingKey: string,
    indices: readonly number[],
    which?: Which
  ) => seams.made.retryPayments(runId, viewingKey, indices, which),
  raiseOrderHere: (_r: unknown, _a: string, runId: string, viewingKey: string, which?: Which) =>
    seams.made.raiseOrder(runId, viewingKey, which),
  retryOrderHere: (_r: unknown, _a: string, runId: string, viewingKey: string, proposalId: string, which?: Which) =>
    seams.made.retryOrder(runId, viewingKey, proposalId, which)
});

/** The module that raises a leg from the records, answering with the service's answer a case sets. */
export const raisedAsStoodIn = (real: typeof RunRaisedHere) => ({
  ...real,
  raiseLegHere: () => seams.raiseLeg()
});

/** The module that raises a retry from the records, answering with the service's answer a case sets. */
export const retriedAsStoodIn = (real: typeof RetryRaisedHere) => ({
  ...real,
  raiseRetryHere: () => seams.raiseRetry()
});

/** The opener of a proposal, filed by `seams.filedBy` with `seams.raiseBy` where a case does not say otherwise. */
export const openedAsStoodIn = (real: typeof RoundOpenedHere) => ({
  ...real,
  openTheRoundHere: async (_s: unknown, _a: string, proposalId: string, viewingKey: string, forARaise: boolean) => ({
    filedBy: seams.filedBy,
    ...(seams.raiseBy === undefined ? {} : { raiseBy: seams.raiseBy }),
    ...(await seams.opens(proposalId, viewingKey, forARaise))
  })
});
