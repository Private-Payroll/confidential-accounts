/* A signer's device's records and service in a test: what the test serves answers, and any other read throws by name. */
import type { GovernedCallService } from 'vaults-web-shared/governed-call-on-device.js';
import type { LegRaiseDoors } from 'vaults-web-shared/leg-raise-doors.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';

import { noOneOffsHere } from './no-one-offs.js';

const neverWorkedOut = (what: string) => (): never => {
  throw new Error(`this test's device never works out ${what}`);
};
const neverRead = (what: string) => async (): Promise<never> => {
  throw new Error(`this test's device never reads ${what}`);
};
const neverAsked = (what: string) => async (): Promise<never> => {
  throw new Error(`this test's device never asks the service to ${what}`);
};

/** The company's records as a device reads them, answering with `served` and refusing every other read by name. */
export const recordsHereServing = <T extends Partial<CompanyRecordsHere>>(served: T): CompanyRecordsHere & T => ({
  directory: neverRead("the company's directory"),
  people: neverRead("the company's people"),
  state: neverRead("the company's state"),
  runs: neverRead("the company's runs"),
  policy: neverRead("the company's policy"),
  roundIdentity: {
    runPayload: neverWorkedOut("a run's payload"),
    proposalIdOf: neverWorkedOut("a proposal's identity")
  },
  payments: {
    paidOnceOf: neverWorkedOut("a payment's paid-once key"),
    paidMovementOf: neverWorkedOut("a payment's movement key"),
    read: neverRead("the account's record of payments")
  },
  oneOffs: noOneOffsHere(),
  ...served
});

/** The service that keeps a company's proposals, answering with `served` and refusing every other ask by name. */
export const serviceServing = (served: Partial<GovernedCallService>): GovernedCallService => ({
  callState: neverAsked("read the account's state on the chain"),
  standing: neverAsked('read where a proposal stands'),
  ...served
});

const neverOpened = (door: string): never => {
  throw new Error(`this test's device never opens ${door}`);
};

/** A device's doors for raising a run's leg, opening those `served` holds and refusing every other door by name. */
export const legRaiseDoorsServing = (served: Partial<LegRaiseDoors>): LegRaiseDoors => ({
  get service(): LegRaiseDoors['service'] {
    return neverOpened('the service');
  },
  get builder(): LegRaiseDoors['builder'] {
    return neverOpened('its vault worker');
  },
  get material(): LegRaiseDoors['material'] {
    return neverOpened("its seat's signing material");
  },
  get accountId(): string {
    return neverOpened("the company's account");
  },
  get holdings(): LegRaiseDoors['holdings'] {
    return neverOpened("a vault's holdings");
  },
  get records(): LegRaiseDoors['records'] {
    return neverOpened("the company's records");
  },
  get filing(): LegRaiseDoors['filing'] {
    return neverOpened("its seat's filing");
  },
  get company(): LegRaiseDoors['company'] {
    return neverOpened("the company's account and label");
  },
  get runs(): LegRaiseDoors['runs'] {
    return neverOpened("a run's identity");
  },
  get handOver(): LegRaiseDoors['handOver'] {
    return neverOpened('the way a finished call goes');
  },
  get recorded(): LegRaiseDoors['recorded'] {
    return neverOpened("the company's records entered and anchored");
  },
  ...served
});
