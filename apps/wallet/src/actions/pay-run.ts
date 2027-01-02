/**
 * Pays an approved payroll run's leg or retry from the company's vault in one wallet window, through the one payment path
 * (`payAnApprovedLeg`); paying again pays only the people the chain does not yet show paid.
 */
import { readVaultAddress } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import { assets as theAssets } from 'vaults-core/core/assets.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { legChoiceOf, legOf } from 'vaults-core/core/run-legs.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { nothingWasSentBy, withCompanyKeys } from 'vaults-web-shared/governed-call-on-device.js';
import {
  type LegDoors,
  LegNotPayable,
  type LegPaid,
  LegStopped,
  payAnApprovedLeg
} from 'vaults-web-shared/leg-paid-here.js';
import { NotProvedHere } from 'vaults-web-shared/payment-proved-where-chosen.js';
import { legToPayHere, type PaymentsHereDeps } from 'vaults-web-shared/payments-made-here.js';
import { payrollRoundsHere } from 'vaults-web-shared/payroll-rounds-here.js';
import { notEnoughApprovalsYet } from 'vaults-web-shared/proposal-approved-on-device.js';
import { ChargeNotYetSeen, RunNotChargedHere } from 'vaults-web-shared/run-charged-here.js';
import { keptRunHere, proposalsListedHere } from 'vaults-web-shared/run-rebuilt-here.js';
import {
  PaymentLandedUnrecorded,
  PaymentNotAsBuilt,
  PaymentNotYetSeen,
  PaymentRefusedOnChain,
  PaymentStillInFlight
} from 'vaults-web-shared/vault-payment-in-flight.js';
import { PublicPaymentNotYetSeen } from 'vaults-web-shared/vault-public-payout.js';
import { StepOvertaken } from 'vaults-web-shared/vault-step-out-refused.js';

import { saysAKeyFailed } from '../lib/failure-text.js';
import { type CompanyReach, companyReachFor, keptReach } from './company-reach.js';
import { companyRecordsFor, paidAmongFor, pureCircuits } from './company-records-in-the-wallet.js';
import {
  type ActionDefinition,
  type ActionStep,
  type ShownLine,
  type StepContext,
  type StepEnd,
  StepRefused,
  type Words
} from './definition.js';
import { type Handed } from './hand-over-in-the-wallet.js';
import { keptPaymentSettled, payDoorsFor, provedOnShown } from './one-off-payment-doors.js';
import { paidMeanwhile } from './paid-meanwhile.js';
import { atTheBar, onTheChain, type ReadCompany, stopOfAClose } from './proposal-kinds.js';
import { payrollKind, type RaiseRunReach } from './raise-run.js';
import { ActionStopped } from './run.js';
import { runShownLines, runShownOf } from './run-shown.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.pay-run.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const said = (e: unknown): string => messageOf(e).replace(/\.\s*$/u, '');

/** Where paying the run got to, as the page is told it. */
export const PAY_RUN_STATE = {
  awaitingApprovals: 'awaiting-approvals',
  paid: 'paid',
  partlyPaid: 'partly-paid',
  alreadyPaid: 'already-paid'
} as const;

/** Whether the run was charged to its vault's period here. */
export const PAY_RUN_CHARGE = { charged: 'charged', none: 'none' } as const;

/** What the check step found, carried to the payment step. */
interface Paying {
  round: { readonly id: string; readonly chainId: string } | null;
  short: boolean;
  /** Set when the chain closed the run by its last payment: nothing is left to pay. */
  paid: boolean;
}

/**
 * How many people the run has paid, before this press too, and how many it still owes. A payment known only by the
 * change it left counts as sent; one that may still be landing (`unseen`) is counted apart, never as owed.
 */
const countedOf = (done: LegPaid, payees: number, unseen = 0) => {
  const paid = done.alreadyPaid.length + done.paid.length + done.sentNotNamed.length;
  return { paid, unseen, owed: Math.max(0, payees - paid - unseen) };
};

/**
 * Whether the stop came after a payment was handed over that may still land. Such a payment is looked for again on the
 * chain, and is never made again straight away.
 */
const mayStillLand = (e: unknown): boolean =>
  e instanceof PaymentNotYetSeen ||
  e instanceof PublicPaymentNotYetSeen ||
  e instanceof PaymentStillInFlight ||
  e instanceof PaymentLandedUnrecorded;

/**
 * Whether something was handed over and nobody has said that it was refused. A step the chain refused, or that another
 * step overtook, is over, so it does not count.
 */
const mayBeSent = (e: unknown, handed: Handed): boolean =>
  handed.over && !nothingWasSentBy(e) && !(e instanceof PaymentRefusedOnChain || e instanceof StepOvertaken);

/**
 * The refusal for a run that stopped before it paid anybody, in the words of the step that stopped it. A run that had
 * already paid somebody stops with a `LegStopped` instead.
 */
const refusalOf = (e: unknown, handed: Handed): Words => {
  if (e instanceof LegNotPayable) return why('not-payable', { says: said(e) });
  if (e instanceof NotProvedHere) return why('not-proved', { says: said(e) });
  if (e instanceof ChargeNotYetSeen) return why('charge-not-seen');
  if (e instanceof RunNotChargedHere) return why('not-charged', { says: said(e) });
  if (e instanceof PaymentNotYetSeen || e instanceof PublicPaymentNotYetSeen)
    return why('payment-not-seen', { says: said(e) });
  if (e instanceof PaymentLandedUnrecorded) return why('payment-not-recorded', { says: said(e) });
  if (e instanceof PaymentStillInFlight) return why('payment-on-its-way', { says: said(e) });
  if (e instanceof PaymentNotAsBuilt) return why('payment-not-as-built', { says: said(e) });
  return why(mayBeSent(e, handed) ? 'may-be-sent' : 'not-paid', { says: said(e) });
};

/** Says the run is paid and nothing was sent now. */
const toldAsPaid = (ctx: StepContext): StepEnd => {
  ctx.show({ key: 'act.pay-run.already-paid' });
  ctx.tell({ state: PAY_RUN_STATE.alreadyPaid, paid: 0, owed: 0, charge: PAY_RUN_CHARGE.none });
  return 'not-needed';
};

/** Opens the run's proposal through the payroll kind, and reads from the chain whether it may be paid now. */
function checkStep(reach: RaiseRunReach, read: ReadCompany, intent: ActIntent, here: Paying): ActionStep {
  const kind = payrollKind(reach);
  return {
    title: { key: 'act.pay-run.step.check' },
    run: async (ctx) => {
      const r = await read.at(ctx);
      let named: { readonly id: string; readonly chainId: string };
      try {
        named = await kind.opened(ctx, r, intent);
      } catch (e) {
        if (e instanceof StepRefused && e.words.key.startsWith('act.approve-proposal.why.')) {
          throw new StepRefused(why(e.words.key.slice('act.approve-proposal.why.'.length), e.words.values));
        }
        throw e;
      }
      here.round = { id: named.id, chainId: named.chainId.toLowerCase() };
      const now = await onTheChain(r, here.round.chainId);
      if (now === undefined || now.held === 'never') throw new StepRefused(why('not-raised'));
      if (now.held === 'closed') {
        const stop = stopOfAClose(kind, now);
        if (stop !== 'paid') throw new StepRefused(why(stop === 'expired' ? 'window-closed' : stop));
        here.paid = true;
        const vault = readVaultAddress(intent.fields['vault']);
        if (vault !== null) await keptPaymentSettled(ctx, r, reach, vault);
        toldAsPaid(ctx);
        return;
      }
      const needed = kind.needed(now, await r.holders(), intent);
      ctx.tell({ approvals: now.approvals, ...(needed === null ? {} : { needed }) });
      if (!atTheBar(now, needed)) {
        here.short = true;
        ctx.tell({ state: PAY_RUN_STATE.awaitingApprovals });
      }
    }
  };
}

/** Tells the page how far a leg stopped part way got, and the refusal saying so, for `cause`. */
function stoppedPartWay(ctx: StepContext, e: LegStopped, handed: Handed, cause = e.cause): StepRefused {
  /*
   * Once one step of this press is known to have been sent, `handed` no longer tells whether the step that stopped was
   * sent.
   */
  const landing = mayStillLand(cause) || (e.done.steps.length === 0 && mayBeSent(cause, handed));
  const counted = countedOf(e.done, e.done.payees, landing ? 1 : 0);
  ctx.tell({
    state: PAY_RUN_STATE.partlyPaid,
    ...counted,
    charge: e.done.steps.some((s) => s.kind === 'charge') ? PAY_RUN_CHARGE.charged : PAY_RUN_CHARGE.none
  });
  const says = said(cause);
  const stop = landing ? 'stopped-unseen' : saysAKeyFailed(says) ? 'stopped-no-key' : 'stopped';
  return new StepRefused(why(stop, { paid: counted.paid, payees: e.done.payees, says }));
}

/** Pays the leg, or the retry, the proposal raised, through the one payment path. */
function payStep(reach: RaiseRunReach, read: ReadCompany, here: Paying): ActionStep {
  return {
    title: { key: 'act.pay-run.step.pay' },
    run: async (ctx) => {
      if (here.paid) return 'not-needed';
      if (here.round === null || here.short) return 'needs-approvals';
      const r: CompanyReach = await read.at(ctx);
      const pure = await pureCircuits();
      const records = companyRecordsFor(r, reach, pure);
      const registry = reach.assets ?? theAssets;
      const paidAmong = paidAmongFor(records, pure);
      const deps: PaymentsHereDeps = {
        detailsOf: pure.details,
        runPayload: pure.account.runPayload,
        proposalIdOf: pure.account.proposalIdOf,
        paidAmong
      };
      const handed: Handed = { over: false };
      const named = here.round.id;
      let vault: Hex | null = null;
      try {
        const round = payrollRoundsHere(await proposalsListedHere(records), r.accountId, r.companyKeys, {
          identity: records.roundIdentity,
          nowInSeconds: BigInt(Math.floor(reach.now() / 1000))
        }).find((x) => x.id === named);
        if (round === undefined)
          throw new StepRefused(
            why('not-a-run', { says: 'the company holds no payroll proposal by that name that this wallet can open' })
          );
        const which = { asset: round.asset, form: round.form ?? 'shielded' } as const;
        const { run } = await keptRunHere(records, r.accountId, round.runId, r.companyKeys);
        const leg = legOf(run, legChoiceOf(which), registry);
        const retry = run.proposalIds?.[leg] === named ? undefined : named;
        const { order } = await legToPayHere(records, r.accountId, round.runId, r.companyKeys, deps, which, retry);
        vault = order.vault;
        const nowS = BigInt(Math.floor(reach.now() / 1000));
        if (nowS < BigInt(order.opensAt)) {
          throw new StepRefused(why('not-open-yet', { opensAt: new Date(Number(order.opensAt) * 1000).toISOString() }));
        }
        if (nowS >= BigInt(order.closesAt)) throw new StepRefused(why('window-closed'));
        if (order.payments.every((p) => p.paid === true)) {
          await keptPaymentSettled(ctx, r, reach, order.vault);
          return toldAsPaid(ctx);
        }
        const pay = payDoorsFor(ctx, r, reach, handed);
        const doors: LegDoors = {
          ...pay
        };
        const done = await payAnApprovedLeg(
          doors,
          withCompanyKeys(
            {
              records,
              accountId: r.accountId,
              runId: round.runId,
              deps,
              which,
              ...(retry === undefined ? {} : { retry })
            },
            r.companyKeys
          )
        );
        const counted = countedOf(done, order.payments.length);
        ctx.tell({
          state: counted.owed === 0 ? PAY_RUN_STATE.paid : PAY_RUN_STATE.partlyPaid,
          ...counted,
          charge: done.steps.some((s) => s.kind === 'charge') ? PAY_RUN_CHARGE.charged : PAY_RUN_CHARGE.none
        });
        return counted.owed === 0 ? 'done' : 'not-finished';
      } catch (thrown) {
        if (thrown instanceof LegStopped && thrown.done.steps.length > 0) throw stoppedPartWay(ctx, thrown, handed);
        const e = thrown instanceof LegStopped ? thrown.cause : thrown;
        if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
        if (!handed.over && notEnoughApprovalsYet(e)) {
          ctx.tell({ state: PAY_RUN_STATE.awaitingApprovals });
          return 'needs-approvals';
        }
        /* Another window may have paid it since it was read above, and then there is nothing left to charge. */
        const since =
          e instanceof RunNotChargedHere && vault !== null
            ? await paidMeanwhile(ctx, r, reach, { proposal: here.round.chainId, vault })
            : null;
        if (since === 'paid') return toldAsPaid(ctx);
        if (thrown instanceof LegStopped) throw stoppedPartWay(ctx, thrown, handed, since ?? e);
        throw new StepRefused(refusalOf(since ?? e, handed));
      }
    }
  };
}

/** The `pay-run` action: one window, one passkey, for an approved run's leg or retry. */
export function payRunAction(reach: RaiseRunReach): ActionDefinition {
  const registry = reach.assets ?? theAssets;
  return Object.freeze({
    headline: 'act.pay-run.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      {
        key: 'act.pay-run.shown.proposal',
        values: { proposal: intent.fields['proposal'] ?? '' },
        from: 'page' as const
      },
      ...runShownLines(intent, registry, 'act.pay-run.shown'),
      ...provedOnShown(intent),
      { key: 'act.pay-run.shown.matched', from: 'action' as const },
      { key: 'act.pay-run.shown.pay', from: 'action' as const },
      { key: 'act.pay-run.shown.merge', from: 'action' as const },
      { key: 'act.pay-run.shown.again', from: 'action' as const },
      ...upkeepShown(),
      { key: 'act.pay-run.shown.nothing-else', from: 'action' as const }
    ],
    checks: [
      { key: 'act.pay-run.check.seat' },
      { key: 'act.pay-run.check.run' },
      { key: 'act.pay-run.check.chain' },
      { key: 'act.pay-run.check.window' },
      UPKEEP_CHECK
    ],
    check: async (intent) => {
      if (intent.fields['record'] === undefined) return why('not-a-company');
      if ((intent.fields['proposal'] ?? '') === '') return why('not-a-run', { says: 'it names no proposal to pay' });
      const shown = runShownOf(intent);
      return 'key' in shown ? why('not-a-run', shown.values) : null;
    },
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const here: Paying = { round: null, short: false, paid: false };
      const seat: ActionStep = {
        title: { key: 'act.pay-run.step.seat' },
        run: async (ctx) => {
          await read.at(ctx);
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      return [seat, upkeep.first, checkStep(reach, read, intent, here), payStep(reach, read, here), upkeep.last];
    }
  } satisfies ActionDefinition);
}
