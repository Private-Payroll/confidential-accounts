/** A one-off payment out of a company's vault, made in the wallet. */
import { NETWORK } from 'midnight-identity/network';
import { readVaultAddress } from 'midnight-identity/profile/company-label';
import type { AccountGovernance } from 'midnight-identity/profile/records-key';
import type { ActIntent } from 'midnight-identity/profile/request';
import { type AssetId, type AssetRegistry, assets as theAssets, formatAmount } from 'vaults-core/core/assets.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { ONE_OFF_WINDOW_CAP_SECONDS } from 'vaults-core/core/proposal-filing.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';
import { OneOffRefused } from 'vaults-core/midnight/one-off-record.js';
import { periodOf, periodWindowOf } from 'vaults-core/midnight/spending-policy-record.js';
import type { RoundOnChain } from 'vaults-web-shared/governed-call-builder.js';
import {
  askedOfTheChain,
  nothingWasSentBy,
  type RoundOnThePage,
  theRoundAsked
} from 'vaults-web-shared/governed-call-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import { serviceNotReached } from 'vaults-web-shared/hand-over.js';
import { LegNotRaisedHere } from 'vaults-web-shared/leg-raise-doors.js';
import { PersonPaidAlready } from 'vaults-web-shared/line-paid-here.js';
import { oneOffRaisedByHere, refuseAOneOffToAnotherVendorHere } from 'vaults-web-shared/one-off-here.js';
import {
  approveWith,
  chargeWith,
  raiseOneOffWith,
  spendingPolicyWith
} from 'vaults-web-shared/one-off-in-the-wallet.js';
import { oneOffToPayHere } from 'vaults-web-shared/one-off-raised-here.js';
import { OneOffPaidAlready, OneOffRaisedAtAnotherSeat } from 'vaults-web-shared/one-off-under-way.js';
import { NotProvedHere } from 'vaults-web-shared/payment-proved-where-chosen.js';
import { ApprovalNotOwed, notEnoughApprovalsYet } from 'vaults-web-shared/proposal-approved-on-device.js';
import { ChargeNotYetSeen, RunNotChargedHere } from 'vaults-web-shared/run-charged-here.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { payPrivatelyFromCompanyVault } from 'vaults-web-shared/vault-pay-privately-and-merge.js';
import {
  PaymentLandedUnrecorded,
  PaymentNotAsBuilt,
  PaymentNotYetSeen,
  PaymentRefusedOnChain,
  PaymentStillInFlight
} from 'vaults-web-shared/vault-payment-in-flight.js';
import { payPubliclyFromCompanyVault, PublicPaymentNotYetSeen } from 'vaults-web-shared/vault-public-payout.js';
import { StepOvertaken } from 'vaults-web-shared/vault-step-out-refused.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

import {
  type CompanyChain,
  type CompanyReach,
  companyReachFor,
  keptReach,
  RECORDS_UNREACHED
} from './company-reach.js';
import { companyRecordsFor, paidAmongFor, pureCircuits } from './company-records-in-the-wallet.js';
import {
  type ActionDefinition,
  type ActionStep,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import { type Handed } from './hand-over-in-the-wallet.js';
import { HEX64, NEVER_MATCHES, notAsShown, oneOffAskedOf, why } from './one-off-payment-asked.js';
import {
  governedDoorsFor,
  keptPaymentSettled,
  payDoorsFor,
  provedOnShown,
  raiseDoorsFor
} from './one-off-payment-doors.js';
import { paidMeanwhile } from './paid-meanwhile.js';
import {
  type ApprovalStop,
  approveStep,
  type Approving,
  approving,
  atTheBar,
  type ProposalKind,
  type ReadCompany
} from './proposal-kinds.js';
import { saidWhetherProposingApproves } from './proposing-approves.js';
import { ActionStopped } from './run.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';
import { vaultCalled } from './vault-named.js';

/*
 * A ONE-OFF PAYMENT OUT OF A COMPANY'S VAULT, MADE IN THE WALLET: it raises or approves the proposal, files the sealed
 * record, then charges and pays once the chain shows the approvals; every service answer is read again from the chain.
 */

/** What the one-off payment needs beyond the company: the chain and builder the other vault actions use. */
export interface OneOffPaymentReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  readonly now: () => number;
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  /** A test's own company read; the wallet reads it from the saved keys and the chain. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
  /** The currencies a payment may be made in; the product's own unless given. */
  readonly assets?: AssetRegistry;
  /** The network a typed-in address must be on; this wallet's own unless given. */
  readonly network?: NetworkName;
  /** Why nothing at an address answers as a proof server, or null when it does; absent, every payment is proved on this device. */
  readonly proverAnswers?: (at: string, signal: AbortSignal) => Promise<string | null>;
  /** How long and how often the wallet waits for the chain to show the proposal, in milliseconds. */
  readonly waitMs?: number;
  readonly everyMs?: number;
}

/** Where the payment got to, as the action's end tells the page. */
export const ONE_OFF_STATE = {
  raised: 'raised',
  approved: 'approved',
  awaitingApprovals: 'awaiting-approvals',
  charged: 'charged',
  paid: 'paid',
  alreadyPaid: 'already-paid'
} as const;

/** Whether the payment was charged to the vault's period: charged now, charged already, or none owed because the vault has no policy or it was paid. */
export const ONE_OFF_CHARGE = { charged: 'charged', already: 'already-charged', none: 'none' } as const;

const WINDOW_BEFORE_S = 300n;
const WAIT_MS = 10 * 60_000;
const EVERY_MS = 6_000;

/**
 * The window a one-off is paid inside: from five minutes before now to the earlier of a week from now and the end of
 * the vault's policy period, so a spending policy charges the whole window to one period.
 */
export async function oneOffWindowFor(
  records: CompanyRecordsHere,
  r: Pick<CompanyReach, 'accountId' | 'companyKeys'>,
  payment: { readonly vault: string; readonly asset: AssetId },
  nowMs: number
): Promise<{ readonly opensAt: bigint; readonly closesAt: bigint }> {
  const now = BigInt(Math.floor(nowMs / 1000));
  let opensAt = now - WINDOW_BEFORE_S;
  let closesAt = now + BigInt(ONE_OFF_WINDOW_CAP_SECONDS);
  const standing = await spendingPolicyWith(records, r.accountId, r.companyKeys, payment);
  if (standing.state === 'set') {
    const period = periodOf(standing.policy, { opensAt: now, closesAt: now + 1n });
    if (period !== null) {
      const holding = periodWindowOf(standing.policy, period);
      if (holding.from > opensAt) opensAt = holding.from;
      if (holding.until < closesAt) closesAt = holding.until;
    }
  }
  return { opensAt, closesAt };
}

/**
 * The approvals the account needs before it charges or pays a one-off (`requireApprovedForVault`), counting each signer
 * removed or replaced since the raise; null when the chain shows no hold.
 */
export const oneOffNeeded = (round: RoundOnChain, held: AccountGovernance, vault: string): number | null => {
  if (round.needed === undefined) return null;
  const bar =
    held.vaultThresholds.find((v) => v.vault.toLowerCase() === vault.toLowerCase())?.threshold ?? held.approvals;
  return Math.max(round.needed, bar) + (round.removals ?? 0);
};

/** Polls where the proposal stands on the chain, through this wallet's indexer, until `seen` holds; null when it never does in time. */
function untilTheChainShows(
  ctx: StepContext,
  records: CompanyRecordsHere,
  reach: OneOffPaymentReach,
  chainId: string,
  seen: (r: RoundOnChain) => boolean
): Promise<RoundOnChain | null> {
  const id = chainId.toLowerCase();
  return askedOfTheChain(
    {
      sleep: (ms) => reach.pause(ms, ctx.signal),
      waitMs: reach.waitMs ?? WAIT_MS,
      everyMs: reach.everyMs ?? EVERY_MS
    },
    async () => {
      const now = (await records.roundsOnChain!([id]))[id];
      return now !== undefined && seen(now) ? now : null;
    }
  );
}

/**
 * Throws the refusal in the right words: once something may have been handed over, it says the payment may have been
 * sent; before that, it says nothing was sent.
 */
const refusedAfter = (e: unknown, handed: Handed, nothingSent: string, maybeSent: string): never => {
  if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
  throw new StepRefused(why(!handed.over || nothingWasSentBy(e) ? nothingSent : maybeSent, { says: messageOf(e) }));
};

/** The one-off's words for each stop of the one approval. */
const oneOffWhy = (stop: ApprovalStop, values?: Readonly<Record<string, string | number>>): Words =>
  why(
    (
      {
        'not-raised': 'raise-not-seen',
        'may-be-sent': 'approval-may-be-sent',
        withdrawn: 'closed',
        counted: 'closed'
      } as Record<string, string>
    )[stop] ?? stop,
    values
  );

/** The lines of what the one-off pays, as the page names it. */
const paymentShown = (intent: ActIntent, network: NetworkName, registry: AssetRegistry): ShownLine[] => {
  const f = intent.fields;
  const asked = oneOffAskedOf(intent, network, registry);
  const form = 'key' in asked ? null : asked.form;
  const asset = f['token'] === undefined || !HEX64.test(f['token']) ? null : registry.find(f['token'] as AssetId);
  const raw = { amount: f['amount'] ?? '', token: f['token'] ?? '' };
  return [
    asset === null || !/^[0-9]+$/u.test(raw.amount)
      ? { key: 'act.one-off-payment.shown.amount-raw', values: raw, from: 'page' as const }
      : {
          key: 'act.one-off-payment.shown.amount',
          values: { shown: formatAmount(BigInt(raw.amount), asset), symbol: asset.symbol, name: asset.name, ...raw },
          from: 'page' as const
        },
    { key: 'act.one-off-payment.shown.payee', values: { payee: f['payee'] ?? '' }, from: 'page' as const },
    ...(f['vendor'] === undefined
      ? []
      : [{ key: 'act.one-off-payment.shown.vendor', values: { vendor: f['vendor'] }, from: 'page' as const }]),
    ...(f['payeeName'] === undefined
      ? []
      : [{ key: 'act.one-off-payment.shown.name', values: { name: f['payeeName'] }, from: 'page' as const }]),
    { key: 'act.one-off-payment.shown.reason', values: { reason: f['reason'] ?? '' }, from: 'page' as const },
    vaultCalled(intent),
    ...(form === null ? [] : [{ key: `act.one-off-payment.shown.${form}`, from: 'action' as const }]),
    ...provedOnShown(intent)
  ];
};

/**
 * Charges the approved one-off to its vault's period (when the vault has a spending policy), then pays it, once the
 * chain shows it at the approvals the account needs; short of them it says so and sends nothing.
 */
function oneOffCarry(reach: OneOffPaymentReach, read: ReadCompany, here: Approving): readonly ActionStep[] {
  const charge: ActionStep = {
    title: { key: 'act.one-off-payment.step.charge' },
    run: async (ctx) => {
      if (here.round === null || here.standing === null) throw new StepRefused(why('closed'));
      if (!atTheBar(here.standing, here.needed)) {
        here.short = true;
        ctx.tell({ state: ONE_OFF_STATE.awaitingApprovals });
        return 'needs-approvals';
      }
      const r = await read.at(ctx);
      const pure = await pureCircuits();
      const records = companyRecordsFor(r, reach, pure);
      const handed: Handed = { over: false };
      const standing = here.standing;
      let vault: Hex | null = null;
      try {
        const toPay = await oneOffToPayHere(records, r.accountId, r.companyKeys, here.round.id, {
          runPayload: pure.account.runPayload,
          proposalIdOf: pure.account.proposalIdOf,
          retrySaltOf: pure.account.retrySaltOf,
          paidAmong: paidAmongFor(records, pure)
        });
        vault = toPay.order.vault;
        if (toPay.order.payments[0]?.paid === true) {
          await keptPaymentSettled(ctx, r, reach, toPay.order.vault);
          here.paid = true;
          ctx.tell({ charge: ONE_OFF_CHARGE.none });
          return 'not-needed';
        }
        const charged = await chargeWith(
          { ...payDoorsFor(ctx, r, reach, handed), records, accountId: r.accountId },
          r.companyKeys,
          toPay
        );
        if (charged.state === 'charged') ctx.tell({ state: ONE_OFF_STATE.charged, charge: ONE_OFF_CHARGE.charged });
        else ctx.tell({ charge: charged.state === 'no-policy' ? ONE_OFF_CHARGE.none : ONE_OFF_CHARGE.already });
        return charged.state === 'no-policy' ? 'not-needed' : 'done';
      } catch (e) {
        if (e instanceof LegNotRaisedHere) throw new StepRefused(why('not-found', { says: e.message }));
        if (e instanceof ChargeNotYetSeen) throw new StepRefused(why('charge-not-seen'));
        /* Another window may have paid it since it was read, and then there is nothing left to charge. */
        if (e instanceof RunNotChargedHere && vault !== null) {
          const since = await paidMeanwhile(ctx, r, reach, { proposal: here.round.chainId, vault });
          if (since === 'paid') {
            here.paid = true;
            ctx.tell({ charge: ONE_OFF_CHARGE.none });
            return 'not-needed';
          }
          if (since !== null) throw new StepRefused(why('payment-on-its-way', { says: since.message }));
        }
        if (!handed.over && notEnoughApprovalsYet(e)) {
          here.short = true;
          if (standing.outrun === true && standing.removals === undefined) throw new StepRefused(why('outrun'));
          ctx.tell({ state: ONE_OFF_STATE.awaitingApprovals });
          return 'needs-approvals';
        }
        if (handed.over && !(e instanceof StepRefused || e instanceof ActionStopped)) {
          /* A charge refused after it was handed over: a proposal the chain shows closed meanwhile is not charged again. */
          const id = here.round.chainId.toLowerCase();
          const now = (await records.roundsOnChain!([id]).catch(() => ({}) as Record<string, RoundOnChain>))[id];
          if (now?.held === 'closed') throw new StepRefused(why('closed'));
        }
        return refusedAfter(e, handed, 'not-charged', 'charge-may-be-sent');
      }
    }
  };

  const pay: ActionStep = {
    title: { key: 'act.one-off-payment.step.pay' },
    run: async (ctx) => {
      if (here.round === null || here.standing === null || here.short || !atTheBar(here.standing, here.needed))
        return 'needs-approvals';
      if (here.paid) {
        ctx.tell({ state: ONE_OFF_STATE.alreadyPaid });
        return 'not-needed';
      }
      const r = await read.at(ctx);
      const pure = await pureCircuits();
      const records = companyRecordsFor(r, reach, pure);
      const paidAmong = paidAmongFor(records, pure);
      const handed: Handed = { over: false };
      try {
        const { order } = await oneOffToPayHere(records, r.accountId, r.companyKeys, here.round.id, {
          runPayload: pure.account.runPayload,
          proposalIdOf: pure.account.proposalIdOf,
          retrySaltOf: pure.account.retrySaltOf,
          paidAmong
        });
        const payment = order.payments[0]!;
        if (payment.paid === true) {
          await keptPaymentSettled(ctx, r, reach, order.vault);
          ctx.tell({ state: ONE_OFF_STATE.alreadyPaid });
          return 'not-needed';
        }
        const doors = payDoorsFor(ctx, r, reach, handed);
        if (order.form === 'shielded') await payPrivatelyFromCompanyVault(doors, { order, payment });
        else await payPubliclyFromCompanyVault(doors, { order, payment });
        ctx.tell({ state: ONE_OFF_STATE.paid });
        return 'done';
      } catch (e) {
        if (e instanceof LegNotRaisedHere) throw new StepRefused(why('not-found', { says: e.message }));
        if (e instanceof PersonPaidAlready) {
          ctx.tell({ state: ONE_OFF_STATE.alreadyPaid });
          return 'not-needed';
        }
        if (e instanceof NotProvedHere) throw new StepRefused(why('not-proved', { says: e.message }));
        if (e instanceof PaymentNotYetSeen || e instanceof PublicPaymentNotYetSeen)
          throw new StepRefused(why('payment-not-seen', { says: e.message }));
        if (e instanceof PaymentLandedUnrecorded)
          throw new StepRefused(why('payment-not-recorded', { says: e.message }));
        if (e instanceof PaymentStillInFlight) throw new StepRefused(why('payment-on-its-way', { says: e.message }));
        if (e instanceof PaymentNotAsBuilt) throw new StepRefused(why('payment-not-as-built', { says: e.message }));
        /* Over, whatever was handed over: the chain refused it, or another step spent its note first. */
        if (e instanceof PaymentRefusedOnChain || e instanceof StepOvertaken)
          throw new StepRefused(why('not-paid', { says: e.message }));
        if (!handed.over && notEnoughApprovalsYet(e)) {
          if (here.standing.outrun === true && here.standing.removals === undefined)
            throw new StepRefused(why('outrun'));
          ctx.tell({ state: ONE_OFF_STATE.awaitingApprovals });
          return 'needs-approvals';
        }
        return refusedAfter(e, handed, 'not-paid', 'payment-not-seen');
      }
    }
  };
  return [charge, pay];
}

/**
 * The one-off payment as a kind of proposal (`ProposalKind`). It is approved only when its record pays exactly what the
 * page shows (`notAsShown`), and is charged and paid once it has the approvals it needs.
 */
export function oneOffKind(reach: OneOffPaymentReach): ProposalKind {
  const network = reach.network ?? NETWORK;
  const registry = reach.assets ?? theAssets;
  return {
    fields: ['vault', 'token', 'amount', 'payee', 'reason'],
    changesTheCompany: false,
    shown: async (intent) => [
      {
        key: 'act.one-off-payment.shown.proposal',
        values: { proposal: intent.fields['proposal'] ?? '' },
        from: 'page' as const
      },
      ...paymentShown(intent, network, registry),
      { key: 'act.one-off-payment.shown.matched', from: 'action' as const },
      { key: 'act.one-off-payment.shown.approve', from: 'action' as const },
      { key: 'act.one-off-payment.shown.carry-out', from: 'action' as const }
    ],
    check: (intent) => {
      const asked = oneOffAskedOf(intent, network, registry);
      return 'key' in asked ? asked : null;
    },
    opened: async (_ctx, r, intent) => {
      const named = intent.fields['proposal']!;
      const asked = oneOffAskedOf(intent, network, registry);
      if ('key' in asked) throw new StepRefused(asked);
      const records = companyRecordsFor(r, reach, await pureCircuits());
      try {
        const found = await oneOffRaisedByHere(records, r.accountId, r.companyKeys, named);
        if (found === null) throw new StepRefused(why('not-a-one-off'));
        const differs = notAsShown(asked, found.oneOff);
        if (differs !== null) throw new StepRefused(why('not-as-shown', { says: differs }));
        await refuseAOneOffToAnotherVendorHere(records, found.oneOff);
        return { id: named, chainId: found.oneOff.proposal.chainId };
      } catch (e) {
        if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
        if (serviceNotReached(e)) throw new StepRefused(RECORDS_UNREACHED);
        if (e instanceof OneOffRefused && NEVER_MATCHES.test(e.message))
          throw new StepRefused(why('not-as-shown', { says: messageOf(e).replace(/\.$/u, '') }));
        throw new StepRefused(why('not-found', { says: messageOf(e) }));
      }
    },
    needed: (round, held, intent) => oneOffNeeded(round, held, readVaultAddress(intent.fields['vault']) ?? ''),
    approve: async (ctx, r, _intent, round, handed) => {
      const records = companyRecordsFor(r, reach, await pureCircuits());
      try {
        const served = theRoundAsked(
          await governedCallServiceThrough(r.stepView).standing(round.id),
          round.id,
          round.chainId
        );
        await approveWith(
          governedDoorsFor(ctx, r, reach, records, handed),
          { ...served, id: round.id, chainId: round.chainId },
          r.companyKeys
        );
      } catch (e) {
        if (e instanceof ApprovalNotOwed && e.why === 'counted') throw e;
        if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
        refusedAfter(e, handed, 'not-approved', 'approval-may-be-sent');
      }
    },
    stateAt: (_atItsBar, approvedNow) => (approvedNow ? ONE_OFF_STATE.approved : null),
    carry: (here, read) => oneOffCarry(reach, read, here),
    upkeep: {},
    why: oneOffWhy
  };
}

/** The one-off payment action, raised here or, named by its proposal, approved through the one approval and paid. */
export function oneOffPaymentAction(reach: OneOffPaymentReach): ActionDefinition {
  const network = reach.network ?? NETWORK;
  const registry = reach.assets ?? theAssets;
  const kind = oneOffKind(reach);
  return Object.freeze({
    headline: 'act.one-off-payment.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => {
      if (intent.fields['proposal'] !== undefined) {
        return [
          ...(await kind.shown(intent)),
          ...upkeepShown(),
          { key: 'act.one-off-payment.shown.nothing-else', from: 'action' as const }
        ];
      }
      return [
        ...paymentShown(intent, network, registry),
        { key: 'act.one-off-payment.shown.window', from: 'action' as const },
        { key: 'act.one-off-payment.shown.record', from: 'action' as const },
        { key: 'act.one-off-payment.shown.carry-out', from: 'action' as const },
        ...upkeepShown(),
        { key: 'act.one-off-payment.shown.nothing-else', from: 'action' as const }
      ];
    },
    checks: [
      { key: 'act.one-off-payment.check.seat' },
      { key: 'act.one-off-payment.check.payment' },
      { key: 'act.one-off-payment.check.vault' },
      { key: 'act.one-off-payment.check.policy' },
      { key: 'act.one-off-payment.check.chain' },
      UPKEEP_CHECK
    ],
    check: async (intent) => {
      if (intent.fields['record'] === undefined) return why('not-a-company');
      return kind.check(intent);
    },
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const here = approving();
      const seat: ActionStep = {
        title: { key: 'act.one-off-payment.step.seat' },
        run: async (ctx) => {
          saidWhetherProposingApproves(ctx, (await read.at(ctx)).seat, intent);
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, kind.upkeep ?? {});
      const raise: ActionStep =
        intent.fields['proposal'] !== undefined
          ? approveStep(kind, intent, read, here, { key: 'act.one-off-payment.step.approve' })
          : {
              title: { key: 'act.one-off-payment.step.raise' },
              run: async (ctx) => {
                const r = await read.at(ctx);
                const pure = await pureCircuits();
                const records = companyRecordsFor(r, reach, pure);
                const asked = oneOffAskedOf(intent, network, registry);
                if ('key' in asked) throw new StepRefused(asked);
                let window: { readonly opensAt: bigint; readonly closesAt: bigint };
                try {
                  window = await oneOffWindowFor(records, r, asked, reach.now());
                } catch (e) {
                  if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
                  throw new StepRefused(why('not-raised', { says: messageOf(e) }));
                }
                let round: RoundOnThePage;
                const handed: Handed = { over: false };
                try {
                  round = await raiseOneOffWith(
                    raiseDoorsFor(ctx, r, reach, records, pure, handed),
                    { ...asked, ...window },
                    r.companyKeys
                  );
                } catch (e) {
                  if (e instanceof OneOffPaidAlready) {
                    await keptPaymentSettled(ctx, r, reach, asked.vault);
                    throw new StepRefused(why('paid-already', { says: e.message }));
                  }
                  if (e instanceof OneOffRaisedAtAnotherSeat)
                    throw new StepRefused(why('raised-at-another-seat', { proposal: e.proposal }));
                  return refusedAfter(e, handed, 'not-raised', 'raise-may-be-sent');
                }
                ctx.tell({ state: ONE_OFF_STATE.raised });
                if (round.carriedOn === true) ctx.show({ key: 'act.one-off-payment.carried-on' });
                here.round = { id: round.id, chainId: round.chainId.toLowerCase() };
                const standing = await untilTheChainShows(
                  ctx,
                  records,
                  reach,
                  round.chainId,
                  (s) => s.held !== 'never'
                );
                if (standing === null) throw new StepRefused(why('raise-not-seen'));
                if (standing.held === 'closed' || standing.held === 'never') throw new StepRefused(why('closed'));
                here.standing = standing;
                here.needed = oneOffNeeded(standing, await r.holders(), asked.vault);
                ctx.tell({ approvals: standing.approvals, ...(here.needed === null ? {} : { needed: here.needed }) });
              }
            };
      return [seat, upkeep.first, raise, ...oneOffCarry(reach, read, here), upkeep.last];
    }
  } satisfies ActionDefinition);
}
