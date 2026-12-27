/** One approval, for every kind of proposal, in the wallet: opened from the company's own records, read on the chain
 * through this wallet's own indexer, and approved or carried out only while it is owed. */
import type { AccountGovernance } from 'midnight-identity/profile/records-key';
import type { ActIntent } from 'midnight-identity/profile/request';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { RoundOnChain } from 'vaults-web-shared/governed-call-builder.js';
import { nothingWasSentBy } from 'vaults-web-shared/governed-call-on-device.js';
import { ApprovalNotOwed, WithdrawnWhileSent } from 'vaults-web-shared/proposal-approved-on-device.js';
import { closedAs, closedAsPaid } from 'vaults-web-shared/proposal-standing-here.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

import { addSignerKind, type AddSignerReach } from './add-signer-kind.js';
import { thresholdKind } from './change-threshold.js';
import type { CompanyChain, CompanyReach } from './company-reach.js';
import {
  type ActionStep,
  codeOfError,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import type { Handed } from './hand-over-in-the-wallet.js';
import { carriedCall, type CarryMoves, movesWhoHoldsByCircuit } from './holders-moved-here.js';
import { oneOffKind, type OneOffPaymentReach } from './one-off-payment.js';
import { policyBarKind, spendingPolicyKind } from './policy-kinds.js';
import { payrollKind } from './raise-run.js';
import { recoveryKind, type RecoveryReach } from './recovery.js';
import { removalKind, type RemoveSignerReach } from './remove-signer.js';
import { retireVaultKind, type RetireVaultReach } from './retire-vault.js';
import { ActionStopped } from './run.js';
import { adoptVaultKind, type StartKindsReach, vaultSecretKind } from './start-kinds.js';
import type { upkeepSteps } from './upkeep.js';

/** A proposal as this wallet opened it from the company's records: its id, its identity on the chain, and for a kind that
 * reads first what it read and the lines the window shows. */
export interface OpenedRound {
  readonly id: string;
  readonly chainId: string;
  /** What the seat approves, read once with its keys: handed to the approval and the carrying out exactly as it was shown. */
  readonly read?: unknown;
  /** The lines the window shows of what was read, for the person to confirm before anything is sent. */
  readonly confirm?: readonly Words[];
}

/** The proposal the approval and the carrying out act on: its id, its identity on the chain, and what was read of it. */
export type RoundHere = { readonly id: string; readonly chainId: string; readonly read?: unknown };

/** What every step of one approval shares: the proposal as first opened, where the chain last showed it, and its bar. */
export interface Approving {
  round: RoundHere | null;
  opened: OpenedRound | null;
  standing: RoundOnChain | null;
  needed: number | null;
  short: boolean;
  paid: boolean;
}

export const approving = (): Approving => ({
  round: null,
  opened: null,
  standing: null,
  needed: null,
  short: false,
  paid: false
});

/** The company as the steps read it, once per action (`keptReach`). */
export interface ReadCompany {
  readonly at: (ctx: StepContext) => Promise<CompanyReach>;
  readonly renew: () => void;
}

/** Why an approval stopped, in words every kind says its own way. */
export type ApprovalStop =
  | 'not-approved'
  | 'may-be-sent'
  | 'withdrawn'
  | 'closed'
  | 'unsaid'
  | 'paid'
  | 'counted'
  | 'not-raised'
  | 'outrun'
  | 'expired'
  | 'not-carried';

/** What one kind of proposal brings to the one approval. */
export interface ProposalKind {
  /** The intent's fields this kind needs, besides the company and the proposal. */
  readonly fields: readonly string[];
  /** Whether it changes the company, so a removal since its raise means the account never carries it out (`requireApproved`). */
  readonly changesTheCompany: boolean;
  /** Set when what is approved opens only with the seat's keys or must be compared by the person: the proposal is then
   * opened and confirmed in the first step, before anything is sent. */
  readonly readsFirst?: true | ((intent: ActIntent) => boolean);
  /** The lines the window shows for it, before the upkeep's. */
  shown(intent: ActIntent): Promise<readonly ShownLine[]>;
  /** A check of the intent's own fields, before anything is read: the words of the refusal, or null. */
  check(intent: ActIntent): Words | null;
  /** Opens the proposal named from the company's records and checks it as this kind requires, before anything is built;
   * it reads and sends nothing else. */
  opened(ctx: StepContext, r: CompanyReach, intent: ActIntent): Promise<OpenedRound>;
  /** The approvals the account needs to carry it out, from where the chain shows it and the account as the chain holds it; null when not known. */
  needed(round: RoundOnChain, held: AccountGovernance, intent: ActIntent): number | null;
  /** Its own checks against the chain, then this seat's approval. `handed.over` is set once anything is handed over to be sent. */
  approve(ctx: StepContext, r: CompanyReach, intent: ActIntent, round: RoundHere, handed: Handed): Promise<void>;
  /** What the page is told it is at: once at its bar, or short of it. */
  stateAt(atItsBar: boolean, approvedNow: boolean, outrun: boolean): string | null;
  /** The steps that carry it out once approved, sharing `here`; absent when another carries it out (the invitee, for a seat). */
  carry?(here: Approving, read: ReadCompany, intent: ActIntent): readonly ActionStep[];
  /** For a kind whose carrying out moves who holds the company (`CARRIED_BY`), how; absent, the carry step sends no call
   * that does straight to the chain. */
  carries?(intent: ActIntent, round: RoundHere): CarryMoves;
  /** What is still owed once the chain closed it other than by a withdrawal, done here: the state the page is told, or
   * null to refuse it as closed. Absent, a closed proposal is refused. */
  afterClosed?(ctx: StepContext, r: CompanyReach, intent: ActIntent, round: RoundHere): Promise<string | null>;
  /** What the upkeep keeps beside the company for it (the coins a payment keeps in flight), when anything. */
  readonly upkeep?: Parameters<typeof upkeepSteps>[1];
  /** The words of each stop. */
  why(stop: ApprovalStop, values?: Readonly<Record<string, string | number>>): Words;
}

/** How a proposal the chain closed is said: withdrawn, past its time and never carried out, or, for one that pays, paid;
 * unsaid (a payment's own closed) where the close does not say whether it was carried out. */
export const stopOfAClose = (kind: Pick<ProposalKind, 'changesTheCompany'>, round: RoundOnChain): ApprovalStop => {
  const by = round.closedBy ?? [];
  const as = closedAs(by);
  if (as === 'cancelled') return 'withdrawn';
  if (as === 'expired') return 'expired';
  if (kind.changesTheCompany) return as === 'executed' ? 'closed' : 'unsaid';
  return closedAsPaid(by) === 'paid' ? 'paid' : 'closed';
};

/** What an error says, as the words of a refusal carry it. */
export const said = messageOf;

/** Where the proposal stands, read from the chain through this wallet's own indexer. */
export const onTheChain = async (r: CompanyReach, chainId: string): Promise<RoundOnChain | undefined> =>
  (await r.builder.roundsOnChain({ account: r.account, indexer: r.chain.indexer, chainIds: [chainId] }))[
    chainId.toLowerCase()
  ];

/** At its bar: open (or cleared, for a run charged to its period) and given at least the approvals the account needs. */
export const atTheBar = (round: RoundOnChain | null, needed: number | null): boolean =>
  round !== null && (round.held === 'open' || round.held === 'cleared') && needed !== null && round.approvals >= needed;

/** Whether `kind` reads `intent`'s proposal first, for the person to confirm (`readsFirst`). */
export const readsFirstFor = (kind: ProposalKind, intent: ActIntent): boolean =>
  kind.readsFirst === true || (typeof kind.readsFirst === 'function' && kind.readsFirst(intent));

/** What the person confirms before anything is sent, for a kind that reads first: the proposal opened with the seat's
 * keys, kept in `here`, and the person's Confirm of its lines awaited. */
export async function confirmFirst(
  kind: ProposalKind,
  intent: ActIntent,
  r: CompanyReach,
  here: Approving,
  ctx: StepContext
): Promise<void> {
  if (!readsFirstFor(kind, intent)) return;
  const named = await kind.opened(ctx, r, intent);
  if (named.confirm === undefined || named.confirm.length === 0) throw new ActionStopped('step-failed');
  here.opened = named;
  await ctx.confirm(named.confirm);
}

/** The one approve step: refuses a proposal never held, closed, outrun or expired before anything is built, builds
 * nothing at its bar, and otherwise has the kind check and approve it. */
export function approveStep(
  kind: ProposalKind,
  intent: ActIntent,
  read: ReadCompany,
  here: Approving,
  title: Words
): ActionStep {
  return {
    title,
    run: async (ctx) => {
      const r = await read.at(ctx);
      const named = here.opened ?? (await kind.opened(ctx, r, intent));
      here.round = {
        id: named.id,
        chainId: named.chainId.toLowerCase(),
        ...(named.read === undefined ? {} : { read: named.read })
      };
      const before = await onTheChain(r, here.round.chainId);
      if (before === undefined || before.held === 'never') throw new StepRefused(kind.why('not-raised'));
      if (before.held === 'closed') {
        const stop = stopOfAClose(kind, before);
        const owed =
          stop !== 'closed' || kind.afterClosed === undefined
            ? null
            : await kind.afterClosed(ctx, r, intent, here.round);
        if (owed === null) throw new StepRefused(kind.why(stop));
        /* Finished here: no carry step runs after it. */
        here.round = null;
        ctx.tell({
          state: owed,
          approvals: before.approvals,
          ...(before.needed === undefined ? {} : { needed: before.needed })
        });
        return 'not-needed';
      }
      if (kind.changesTheCompany && before.outrun === true) throw new StepRefused(kind.why('outrun'));
      if (before.expired === true) throw new StepRefused(kind.why('expired'));
      const held = await r.holders();
      let counted = false;
      let approvedNow = false;
      if (!atTheBar(before, kind.needed(before, held, intent))) {
        const handed: Handed = { over: false };
        try {
          await kind.approve(ctx, r, intent, here.round, handed);
          approvedNow = true;
        } catch (e) {
          if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
          const code = codeOfError(e);
          if (e instanceof ApprovalNotOwed && e.why === 'carried-out') throw new StepRefused(kind.why('closed'), code);
          if (e instanceof WithdrawnWhileSent) throw new StepRefused(kind.why('withdrawn'), code);
          if (e instanceof ApprovalNotOwed) counted = true;
          else
            throw new StepRefused(
              kind.why(!handed.over || nothingWasSentBy(e) ? 'not-approved' : 'may-be-sent', { says: said(e) }),
              code
            );
        }
      }
      if (counted && kind.carry === undefined) throw new StepRefused(kind.why('counted'), 'approval-not-owed');
      const after = approvedNow ? ((await onTheChain(r, here.round.chainId)) ?? before) : before;
      here.standing = after;
      here.needed = kind.needed(after, await r.holders(), intent);
      const state = kind.stateAt(atTheBar(after, here.needed), approvedNow, after.outrun === true);
      ctx.tell({
        ...(state === null ? {} : { state }),
        approvals: after.approvals,
        ...(here.needed === null ? {} : { needed: here.needed })
      });
      return approvedNow ? 'done' : 'not-needed';
    }
  };
}

/** Carries out one change at its bar, setting `handed.over` once anything is handed over; answers the state the page is
 * told where carrying it out waits on more than approvals. */
export type CarryOut = (
  ctx: StepContext,
  r: CompanyReach,
  intent: ActIntent,
  round: RoundHere,
  handed: Handed,
  /** The company read again from the chain and its records, for what runs after a carrying out that changed it. */
  renewed: () => Promise<CompanyReach>
) => Promise<void | { readonly state: string }>;

/** What the page is told the carry step got to. */
export const CARRY_STATE = { waiting: 'waiting-for-approvals', carried: 'carried-out' } as const;

/* The carry step's context: the move its kind names is declared with its own chain call, just before that call is sent. */
const carrying = (
  ctx: StepContext,
  kind: ProposalKind,
  intent: ActIntent,
  round: RoundHere,
  account: () => string
): StepContext => {
  const moves = kind.carries?.(intent, round);
  return {
    ...ctx,
    sendStraight: (send, into, calls = [], readAgain) => {
      const moving = calls.filter((c) => movesWhoHoldsByCircuit(c.circuit));
      if (moving.length > 0) {
        const own = moves === undefined ? null : carriedCall(moves, account());
        const stranger = moving.find(
          (c) => own === null || own.circuit !== c.circuit || own.contract !== c.contract.toLowerCase()
        );
        if (stranger !== undefined) {
          return Promise.reject(
            Object.assign(
              new Error(
                `the call ${stranger.circuit} is not what carries this proposal out, so this wallet sent nothing.`
              ),
              { nothingWasSent: true, thisSendNotSent: true }
            )
          );
        }
        ctx.movesWhoHolds([own!], moves!.move);
      }
      return ctx.sendStraight(send, into, calls, readAgain);
    }
  };
};

/** The one carry step: carries out the change `here` names once the chain, read through this wallet's own indexer, counts
 * its bar; a change never held, closed, outrun or expired is refused before anything is built. */
export function carryStep(
  kind: ProposalKind,
  intent: ActIntent,
  read: ReadCompany,
  here: Approving,
  title: Words,
  carryOut: CarryOut
): ActionStep {
  return {
    title,
    run: async (outer) => {
      if (here.round === null) return 'not-needed';
      const round = here.round;
      let account = '';
      const ctx = carrying(outer, kind, intent, round, () => account);
      const r = await read.at(ctx);
      account = r.account;
      const now = await onTheChain(r, round.chainId);
      if (now === undefined || now.held === 'never') throw new StepRefused(kind.why('not-raised'));
      if (now.held === 'closed') throw new StepRefused(kind.why(stopOfAClose(kind, now)));
      if (kind.changesTheCompany && now.outrun === true) throw new StepRefused(kind.why('outrun'));
      if (now.expired === true) throw new StepRefused(kind.why('expired'));
      const needed = kind.needed(now, await r.holders(), intent);
      here.standing = now;
      here.needed = needed;
      const told = { approvals: now.approvals, ...(needed === null ? {} : { needed }) };
      if (!atTheBar(now, needed)) {
        ctx.tell({ state: CARRY_STATE.waiting, ...told });
        return 'needs-approvals';
      }
      const handed: Handed = { over: false };
      let carried: void | { readonly state: string };
      try {
        carried = await carryOut(ctx, r, intent, round, handed, async () => {
          read.renew();
          return read.at(ctx);
        });
      } catch (e) {
        if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
        /* A call somebody may still hold, or that is on the chain, is never said as not carried. */
        const mayBeSent = handed.over && !nothingWasSentBy(e);
        throw new StepRefused(kind.why(mayBeSent ? 'may-be-sent' : 'not-carried', { says: said(e) }), codeOfError(e));
      }
      ctx.tell({ state: carried?.state ?? CARRY_STATE.carried, ...told });
      return carried?.state === undefined ? 'done' : 'needs-approvals';
    }
  };
}

/** Everything the kinds read: the company's chain and builder, the wallet's clock and pause, and each kind's own. */
export type ProposalKindsReach = AddSignerReach &
  OneOffPaymentReach &
  Pick<RemoveSignerReach, 'afterCarried' | 'beforeCarried'> & {
    readonly chain: () => CompanyChain;
    readonly builder: () => VaultBuilderClient;
    /** The chain, the heads this device kept and the person's own wallet, for a recovery; absent, a recovery is refused. */
    readonly recovery?: RecoveryReach;
  } & Pick<StartKindsReach, 'indexerHttp'> &
  Pick<RetireVaultReach, 'inFlight'>;

/** A kind approved on the chain and the person's own wallet alone: its own lines and steps, asking nothing of the
 * company's service and keeping none of its records. */
export interface ChainOnlyKind {
  readonly chainOnly: true;
  readonly fields: readonly string[];
  /** What it checks after the passkey, as the window lists it: its own, never the shared steps'. */
  readonly checks: readonly Words[];
  shown(intent: ActIntent): Promise<readonly ShownLine[]>;
  check(intent: ActIntent): Words | null;
  steps(intent: ActIntent): readonly ActionStep[];
}

/** True of a kind that runs on the chain and the person's own wallet alone. */
export const isChainOnly = (kind: ProposalKind | ChainOnlyKind): kind is ChainOnlyKind =>
  'chainOnly' in kind && kind.chainOnly === true;

/** **THE KINDS THE ONE APPROVAL KNOWS**, by the name the page gives in the intent's `kind`. */
export const proposalKinds = (reach: ProposalKindsReach): Readonly<Record<string, ProposalKind | ChainOnlyKind>> =>
  Object.freeze({
    'add-signer': addSignerKind(reach),
    'one-off': oneOffKind(reach),
    threshold: thresholdKind(reach, 'threshold'),
    'vault-threshold': thresholdKind(reach, 'vault-threshold'),
    removal: removalKind(reach),
    payroll: payrollKind(reach),
    recovery: recoveryKind(reach.recovery),
    'spending-policy': spendingPolicyKind(reach),
    'policy-bar': policyBarKind(reach),
    'adopt-vault': adoptVaultKind(reach),
    'vault-secret': vaultSecretKind(reach),
    'retire-vault': retireVaultKind(reach)
  });
