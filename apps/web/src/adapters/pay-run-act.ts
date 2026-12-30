/* Paying one leg of an approved run through the person's wallet. */
import {
  heldByAServiceOf,
  PAY_RUN_WHY,
  payRunCountsOf,
  payRunInTheWallet,
  payRunPartlyPaid,
  type PayRunWhy,
  payRunWhyOf,
  PROPOSAL_ACTED,
  proposalOutcomeOf,
  type RunForm,
  type RunList
} from 'vaults-web-shared/proposal-in-the-wallet.js';

import type { PageView } from './filing-judge.js';
import { namedBefore } from './named-before.js';
import { ACT_REFUSAL, type ActRefused, refusalOf, refused } from './refusals.js';
import { ACCOUNT_ORIGIN, stepsTo } from './session.js';

export { PAY_RUN_WHY, type PayRunWhy };

/** The leg of a run the page shows, as the wallet's pay-run act is asked to pay it. `form` is the leg's own (`shielded` pays privately). */
interface PayRunLeg {
  readonly proposal: string;
  readonly run: string;
  readonly period: string;
  readonly list: RunList;
  readonly vault: string;
  readonly token: string;
  readonly form: RunForm | null;
  readonly payees: number;
  readonly total: bigint;
  /** Set when the person has this payment proved on their own device. */
  readonly provedOn?: 'device';
}

/** Where a pay-run came to, with the people paid, still owed and possibly still landing where the wallet told them (null where it did not). */
export type PayRunActed =
  | {
      readonly of: typeof PROPOSAL_ACTED.done;
      readonly state: string | null;
      readonly paid: number | null;
      readonly owed: number | null;
      readonly unseen: number | null;
      /** Set while a proving service holds a payment not seen landed and could still send it. */
      readonly held?: true;
    }
  | {
      readonly of: typeof PROPOSAL_ACTED.stopped;
      readonly why: PayRunWhy;
      readonly partial: boolean;
      readonly handedOver: boolean;
      readonly paid: number | null;
      readonly owed: number | null;
      readonly unseen: number | null;
      readonly held?: true;
    }
  | ActRefused;

/** Asks the person's wallet to pay one leg of an approved run, once, as the run shows it; what the wallet would refuse is
 * refused here first, and the wallet pays nothing unless its own count of the run's people and total agrees. */
export async function payRun(
  personId: string,
  view: PageView,
  leg: PayRunLeg,
  onStep?: (step: number, steps: number) => void
): Promise<PayRunActed> {
  if (
    leg.form === null ||
    leg.proposal === '' ||
    leg.run === '' ||
    !/^[0-9]{4}-(0[1-9]|1[0-2])$/u.test(leg.period) ||
    !Number.isSafeInteger(leg.payees) ||
    leg.payees < 1 ||
    leg.total < 1n
  )
    return refused(ACT_REFUSAL.didNotFinish);
  try {
    const named = await namedBefore(personId, view, leg.vault);
    if (typeof named === 'string') return refused(named);
    const ended = await payRunInTheWallet(
      {
        ...named,
        proposal: leg.proposal,
        run: leg.run,
        period: leg.period,
        list: leg.list,
        vault: leg.vault,
        token: leg.token,
        form: leg.form,
        payees: leg.payees,
        total: leg.total,
        ...(leg.provedOn === undefined ? {} : { provedOn: leg.provedOn })
      },
      ACCOUNT_ORIGIN,
      stepsTo(onStep)
    );
    const held = heldByAServiceOf(ended) ? ({ held: true } as const) : {};
    if (ended.of === PROPOSAL_ACTED.done)
      return { of: PROPOSAL_ACTED.done, state: proposalOutcomeOf(ended).state, ...payRunCountsOf(ended), ...held };
    const why = payRunWhyOf(ended.refused);
    return {
      of: PROPOSAL_ACTED.stopped,
      why,
      partial: payRunPartlyPaid(why),
      handedOver: ended.unconfirmed > 0,
      ...payRunCountsOf(ended),
      ...held
    };
  } catch (e) {
    return refused(refusalOf(e));
  }
}
