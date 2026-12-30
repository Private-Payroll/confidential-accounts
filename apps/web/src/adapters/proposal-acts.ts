import { NETWORK } from 'midnight-identity/network';
import { checkShieldedAddress, checkUnshieldedAddress } from 'midnight-identity/wallet/address-shape';
import { type Asset, type AssetRegistry, assets, parseAmount } from 'vaults-core/core/assets.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';
import { actOnACompanyInTheWallet } from 'vaults-web-shared/keyring.js';
import {
  changeThresholdInTheWallet,
  KIND_FIELD,
  oneOffInTheWallet,
  partlySent,
  PAY_RUN_WHY,
  payRunCountsOf,
  payRunInTheWallet,
  payRunPartlyPaid,
  type PayRunWhy,
  payRunWhyOf,
  PROPOSAL_ACT,
  PROPOSAL_ACTED,
  PROPOSAL_WHY,
  type ProposalAct,
  proposalActInTheWallet,
  proposalOutcomeOf,
  type ProposalWhy,
  proposalWhyOf,
  RAISE_RUN_WHY,
  raiseRunInTheWallet,
  type RaiseRunWhy,
  raiseRunWhyOf,
  refusedTheNumber,
  retryRunInTheWallet,
  RUN_FORM,
  RUN_LIST,
  type RunForm,
  type RunList,
  THRESHOLD_ENDED,
  THRESHOLD_PROBLEM,
  type ThresholdKnown,
  type ThresholdProblem,
  thresholdProblem,
  WINDOW_OF,
  WINDOW_PROBLEM,
  type WindowProblem
} from 'vaults-web-shared/proposal-in-the-wallet.js';
import type { RetryOfALeg } from 'vaults-web-shared/run-acts-in-the-wallet.js';
import type { ActOutcome } from 'vaults-web-shared/wallet-act.js';

import { canApprove, canPay, canWithdraw, oneOffLegOf, walletKindOf } from './company-records.js';
import { type ProposalAsks, type ProposalRow, type RunLeg } from './company-rows.js';
import type { PageView } from './filing-judge.js';
import { namedBefore } from './named-before.js';
import { ACT_REFUSAL, type ActRefusal, refusalOf } from './refusals.js';
import { ACCOUNT_ORIGIN } from './session.js';

/* The proposals' wallet acts: which rows are offered each, what the wallet is asked and what its stops come to. The
   names of the acts and refusals are the shared code's (`proposal-in-the-wallet.ts`); a screen is handed codes, never words. */
export {
  canApprove,
  canPay,
  canWithdraw,
  PAY_RUN_WHY,
  type PayRunWhy,
  PROPOSAL_ACT,
  PROPOSAL_ACTED,
  type ProposalWhy,
  RAISE_RUN_WHY,
  type RaiseRunWhy,
  RUN_FORM,
  RUN_LIST,
  type RunForm,
  type RunList,
  PROPOSAL_WHY as WHY,
  WINDOW_OF,
  WINDOW_PROBLEM,
  type WindowProblem
};

/** An act the wallet was never asked, or whose answer could not be read: the one ending every act shares, whatever else the act returns. */
export type ActRefused = { readonly of: typeof PROPOSAL_ACTED.refused; readonly why: ActRefusal };

export type ProposalActed =
  | {
      readonly of: typeof PROPOSAL_ACTED.done;
      readonly state: string | null;
      readonly approvals: number | null;
      readonly needed: number | null;
    }
  | {
      readonly of: typeof PROPOSAL_ACTED.stopped;
      readonly act: ProposalAct;
      readonly why: ProposalWhy;
      readonly partial: boolean;
      readonly handedOver: boolean;
    }
  | ActRefused;

const refused = (why: ActRefusal): ActRefused => ({ of: PROPOSAL_ACTED.refused, why });

/**
 * How an act ended: done, with where the chain holds the proposal after it; or stopped, with the wallet's reason, whether
 * the wallet says part of it may have gone (`partial`), and whether it handed any transaction over to be sent.
 */
function actedOf(act: ProposalAct, ended: ActOutcome): ProposalActed {
  if (ended.of === PROPOSAL_ACTED.done) return { of: PROPOSAL_ACTED.done, ...proposalOutcomeOf(ended) };
  const why = proposalWhyOf(act, ended.refused);
  return {
    of: PROPOSAL_ACTED.stopped,
    act,
    why,
    partial: partlySent(why),
    handedOver: ended.unconfirmed > 0
  };
}

/** What the row carries for the wallet to show, without the name of the kind, which is sent on its own. */
const approvalFields = (row: ProposalRow): ProposalAsks =>
  Object.fromEntries(Object.entries(row.asks ?? {}).filter(([k]) => k !== KIND_FIELD));

/** The vault the row's proposal is for, where it names one. */
const vaultIn = (row: ProposalRow): string | undefined => {
  const { vault }: { readonly vault?: unknown } = row.asks ?? {};
  return typeof vault === 'string' ? vault : undefined;
};

async function ask(
  act: ProposalAct,
  personId: string,
  view: PageView,
  row: ProposalRow,
  onStep?: (step: number, steps: number) => void
): Promise<ProposalActed> {
  try {
    const kind = walletKindOf(row);
    if (kind === undefined) return refused(ACT_REFUSAL.didNotFinish);
    const named = await namedBefore(personId, view, act === PROPOSAL_ACT.approve ? vaultIn(row) : undefined);
    if (typeof named === 'string') return refused(named);
    const ended = await proposalActInTheWallet(
      {
        act,
        ...named,
        proposal: row.id,
        kind,
        ...(act === PROPOSAL_ACT.approve ? { asked: approvalFields(row) } : {})
      },
      ACCOUNT_ORIGIN,
      onStep === undefined ? {} : { onStep: (at) => onStep(at.step, at.steps) }
    );
    return actedOf(act, ended);
  } catch (e) {
    return refused(refusalOf(e));
  }
}

/** Ask the person's wallet to approve this proposal, by its id and kind. Nothing is asked of a row the list does not offer Approve on. */
export function approveProposal(
  personId: string,
  view: PageView,
  row: ProposalRow,
  onStep?: (step: number, steps: number) => void
): Promise<ProposalActed> {
  return canApprove(row)
    ? ask(PROPOSAL_ACT.approve, personId, view, row, onStep)
    : Promise.resolve(refused(ACT_REFUSAL.didNotFinish));
}

/** Ask the person's wallet to withdraw this proposal, by its id and kind. The wallet decides who may; the list only offers it to those it expects. */
export function withdrawProposal(
  personId: string,
  view: PageView,
  row: ProposalRow,
  onStep?: (step: number, steps: number) => void
): Promise<ProposalActed> {
  return ask(PROPOSAL_ACT.withdraw, personId, view, row, onStep);
}

export const THRESHOLD_ACTED = { ...PROPOSAL_ACTED, ...THRESHOLD_ENDED } as const;
export { THRESHOLD_PROBLEM, type ThresholdProblem };

export type ThresholdActed =
  | ProposalActed
  | { readonly of: typeof THRESHOLD_ACTED.problem; readonly problem: ThresholdProblem; readonly most?: number }
  | { readonly of: typeof THRESHOLD_ACTED.walletRefused };

/** Asks the person's wallet to change the approvals the account needs to `wanted`, or with `vault` that vault's runs need
 * (`known.now` is then that vault's number); a number the wallet would refuse is told back without opening it. */
export async function changeThreshold(
  personId: string,
  view: PageView,
  wanted: number,
  known: ThresholdKnown,
  onStep?: (step: number, steps: number) => void,
  vault?: string
): Promise<ThresholdActed> {
  const wrong = thresholdProblem(wanted, known);
  if (wrong !== null) return { of: THRESHOLD_ACTED.problem, ...wrong };
  try {
    const named = await namedBefore(personId, view, vault);
    if (typeof named === 'string') return refused(named);
    const ended = await changeThresholdInTheWallet(
      { ...named, threshold: wanted, ...(vault === undefined ? {} : { vault }) },
      ACCOUNT_ORIGIN,
      onStep === undefined ? {} : { onStep: (at) => onStep(at.step, at.steps) }
    );
    return refusedTheNumber(ended) ? { of: THRESHOLD_ACTED.walletRefused } : actedOf(PROPOSAL_ACT.approve, ended);
  } catch (e) {
    return refused(refusalOf(e));
  }
}

/** The wallet's act that retires a vault. */
const RETIRE_VAULT_ACT = 'retire-vault';

/** Retires `vault` of `companyId` in the person's wallet, which reads it empty on the chain, raises the retire with this
 * seat's approval and carries it out once the threshold is met; it stops for the reasons an approval does. */
export async function retireVault(
  personId: string,
  view: PageView,
  vault: string,
  onStep?: (step: number, steps: number) => void
): Promise<ProposalActed> {
  try {
    const named = await namedBefore(personId, view, vault);
    if (typeof named === 'string') return refused(named);
    const ended = await actOnACompanyInTheWallet(
      { name: RETIRE_VAULT_ACT, ...named, vault: vault.toLowerCase() },
      ACCOUNT_ORIGIN,
      onStep === undefined ? {} : { onStep: (at) => onStep(at.step, at.steps) }
    );
    return actedOf(PROPOSAL_ACT.approve, ended);
  } catch (e) {
    return refused(refusalOf(e));
  }
}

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
}

/** Where a pay-run came to, with the people paid, still owed and possibly still landing where the wallet told them (null where it did not). */
export type PayRunActed =
  | {
      readonly of: typeof PROPOSAL_ACTED.done;
      readonly state: string | null;
      readonly paid: number | null;
      readonly owed: number | null;
      readonly unseen: number | null;
    }
  | {
      readonly of: typeof PROPOSAL_ACTED.stopped;
      readonly why: PayRunWhy;
      readonly partial: boolean;
      readonly handedOver: boolean;
      readonly paid: number | null;
      readonly owed: number | null;
      readonly unseen: number | null;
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
        total: leg.total
      },
      ACCOUNT_ORIGIN,
      onStep === undefined ? {} : { onStep: (at) => onStep(at.step, at.steps) }
    );
    if (ended.of === PROPOSAL_ACTED.done)
      return { of: PROPOSAL_ACTED.done, state: proposalOutcomeOf(ended).state, ...payRunCountsOf(ended) };
    const why = payRunWhyOf(ended.refused);
    return {
      of: PROPOSAL_ACTED.stopped,
      why,
      partial: payRunPartlyPaid(why),
      handedOver: ended.unconfirmed > 0,
      ...payRunCountsOf(ended)
    };
  } catch (e) {
    return refused(refusalOf(e));
  }
}

/** What names a run for the wallet to draw: the page passes no people and no total. */
interface RunToRaise {
  readonly period: string;
  readonly list: RunList;
  readonly vault: string;
  readonly token: string;
  readonly form: RunForm;
  /** When payments open and close, in seconds since the epoch, as the person gave them. */
  readonly opensAt: bigint;
  readonly closesAt: bigint;
}

/**
 * The payment window the person typed, each end as a local date and time, in the wallet's units (seconds since the epoch). There is no
 * default: an end not filled in is `missing`, an opening at or before `nowMs` is `past`, and a closing at or before the opening is `order`.
 */
export function paymentWindow(
  opens: string,
  closes: string,
  nowMs: number
):
  | { readonly of: typeof WINDOW_OF.given; readonly opensAt: bigint; readonly closesAt: bigint }
  | { readonly of: typeof WINDOW_OF.problem; readonly problem: WindowProblem } {
  const from = opens === '' ? NaN : new Date(opens).getTime();
  const to = closes === '' ? NaN : new Date(closes).getTime();
  if (Number.isNaN(from) || Number.isNaN(to)) return { of: WINDOW_OF.problem, problem: WINDOW_PROBLEM.missing };
  const opensAt = BigInt(Math.floor(from / 1000));
  const closesAt = BigInt(Math.floor(to / 1000));
  if (opensAt <= BigInt(Math.floor(nowMs / 1000))) return { of: WINDOW_OF.problem, problem: WINDOW_PROBLEM.past };
  if (closesAt <= opensAt) return { of: WINDOW_OF.problem, problem: WINDOW_PROBLEM.order };
  return { of: WINDOW_OF.given, opensAt, closesAt };
}

export type RaiseRunActed =
  | {
      readonly of: typeof PROPOSAL_ACTED.done;
      readonly state: string | null;
      readonly approvals: number | null;
      readonly needed: number | null;
    }
  | { readonly of: typeof PROPOSAL_ACTED.stopped; readonly why: RaiseRunWhy; readonly handedOver: boolean }
  | ActRefused;

/** The currencies a run can be paid in, as the company's pay can be. */
export const runCurrencies = (): readonly Pick<Asset, 'code' | 'symbol' | 'name'>[] =>
  assets.enabled().map((a) => ({ code: a.code, symbol: a.symbol, name: a.name }));

/** Whether a run may be on its way after its act stopped, by the wallet's own word or its silence. */
export const runMayBeSent = (result: RaiseRunActed | null): boolean =>
  result?.of === PROPOSAL_ACTED.stopped && (result.handedOver || result.why === RAISE_RUN_WHY.mayBeSent);

/** Asks the wallet to draw and raise a run over the window the person gave, which the wallet shows the people and total of;
 * nothing is asked for a window that is missing, opens at or before `nowMs`, or closes at or before it opens. */
export async function raiseRun(
  personId: string,
  view: PageView,
  run: RunToRaise,
  onStep?: (step: number, steps: number) => void,
  nowMs: number = Date.now()
): Promise<RaiseRunActed> {
  if (
    !/^[0-9]{4}-(0[1-9]|1[0-2])$/u.test(run.period) ||
    run.vault === '' ||
    run.token === '' ||
    run.opensAt <= BigInt(Math.floor(nowMs / 1000)) ||
    run.closesAt <= run.opensAt
  )
    return refused(ACT_REFUSAL.didNotFinish);
  try {
    const named = await namedBefore(personId, view, run.vault);
    if (typeof named === 'string') return refused(named);
    const ended = await raiseRunInTheWallet(
      {
        ...named,
        period: run.period,
        list: run.list,
        vault: run.vault,
        token: run.token,
        form: run.form,
        opensAt: run.opensAt,
        closesAt: run.closesAt
      },
      ACCOUNT_ORIGIN,
      onStep === undefined ? {} : { onStep: (at) => onStep(at.step, at.steps) }
    );
    if (ended.of === PROPOSAL_ACTED.done) return { of: PROPOSAL_ACTED.done, ...proposalOutcomeOf(ended) };
    return {
      of: PROPOSAL_ACTED.stopped,
      why: raiseRunWhyOf(ended.refused),
      handedOver: ended.unconfirmed > 0
    };
  } catch (e) {
    return refused(refusalOf(e));
  }
}

/** Asks the wallet to raise a retry of some of a run's people, which it checks and raises on the person's Confirm; refused
 * first when it names nobody or a place twice, totals below one, or its window is not ahead and in order. */
export async function retryRun(
  personId: string,
  view: PageView,
  retry: RetryOfALeg,
  onStep?: (step: number, steps: number) => void,
  nowMs: number = Date.now()
): Promise<RaiseRunActed> {
  const places = new Set(retry.indices);
  if (
    retry.run === '' ||
    !/^[0-9]{4}-(0[1-9]|1[0-2])$/u.test(retry.period) ||
    retry.vault === '' ||
    retry.token === '' ||
    retry.indices.length === 0 ||
    places.size !== retry.indices.length ||
    retry.indices.some((i) => !Number.isSafeInteger(i) || i < 0) ||
    retry.total < 1n ||
    retry.opensAt <= BigInt(Math.floor(nowMs / 1000)) ||
    retry.closesAt <= retry.opensAt
  )
    return refused(ACT_REFUSAL.didNotFinish);
  try {
    const named = await namedBefore(personId, view, retry.vault);
    if (typeof named === 'string') return refused(named);
    const ended = await retryRunInTheWallet(
      {
        ...named,
        run: retry.run,
        period: retry.period,
        list: retry.list,
        vault: retry.vault,
        token: retry.token,
        form: retry.form,
        indices: [...retry.indices].sort((a, b) => a - b),
        total: retry.total,
        opensAt: retry.opensAt,
        closesAt: retry.closesAt
      },
      ACCOUNT_ORIGIN,
      onStep === undefined ? {} : { onStep: (at) => onStep(at.step, at.steps) }
    );
    if (ended.of === PROPOSAL_ACTED.done) return { of: PROPOSAL_ACTED.done, ...proposalOutcomeOf(ended) };
    return {
      of: PROPOSAL_ACTED.stopped,
      why: raiseRunWhyOf(ended.refused),
      handedOver: ended.unconfirmed > 0
    };
  } catch (e) {
    return refused(refusalOf(e));
  }
}

/** The fields of the one-off payment form a refusal is about. */
export const ONE_OFF_FIELD = { amount: 0, payee: 1, reason: 2, name: 3, vault: 4 } as const;
export type OneOffField = (typeof ONE_OFF_FIELD)[keyof typeof ONE_OFF_FIELD];

/** What is wrong with a one-off payment as typed, found on the page before the wallet is opened. */
export const ONE_OFF_PROBLEM = {
  noAsset: 0,
  noAmount: 1,
  badAmount: 2,
  zeroAmount: 3,
  tooManyDecimals: 4,
  noAddress: 5,
  badAddress: 6,
  noReason: 7,
  reasonTooLong: 8,
  nameTooLong: 9,
  noVault: 10
} as const;
export type OneOffProblem = (typeof ONE_OFF_PROBLEM)[keyof typeof ONE_OFF_PROBLEM];

/** The longest reason and payee name the wallet files, and the largest amount a payment can carry (a 128-bit whole number). */
export const ONE_OFF_REASON_MOST = 500;
export const ONE_OFF_NAME_MOST = 128;
const AMOUNT_MOST = 1n << 128n;

/** What the person typed for a one-off payment, every field as text, plus the vendor entry when the payee was chosen from the vendor list. */
export interface OneOffDraft {
  readonly vault: string;
  readonly token: string;
  readonly amount: string;
  readonly payee: string;
  readonly payeeName: string;
  readonly reason: string;
  readonly vendor: string | null;
}

const characters = (s: string): number => [...s].length;
const AMOUNT_TEXT = /^(\d+)(?:\.(\d*))?$/u;

/** The kind of an address as typed, `null` when it is neither a private nor a public address of this network. */
function formOfAddress(
  entry: string,
  network: NetworkName
): typeof RUN_FORM.shielded | typeof RUN_FORM.unshielded | null {
  const text = entry.trim();
  try {
    checkShieldedAddress(text, network);
    return RUN_FORM.shielded;
  } catch {
    /* not a private address: try a public one */
  }
  try {
    checkUnshieldedAddress(text, network);
    return RUN_FORM.unshielded;
  } catch {
    return null;
  }
}

/** Whether a typed address pays privately (`shielded`) or publicly (`unshielded`); `null` when it is not an address of this network. */
export const oneOffForm = (payee: string, network: NetworkName = NETWORK as NetworkName): RunForm | null =>
  formOfAddress(payee, network);

type Wrong = { readonly field: OneOffField; readonly problem: OneOffProblem };
type Typed = { readonly units: bigint; readonly asset: Asset; readonly problem?: undefined } | Wrong;
const isWrong = (t: Typed): t is Wrong => t.problem !== undefined;

function amountTyped(draft: OneOffDraft, registry: AssetRegistry): Typed {
  const asset = draft.token === '' ? null : registry.find(draft.token);
  if (asset === null) return { field: ONE_OFF_FIELD.amount, problem: ONE_OFF_PROBLEM.noAsset };
  const text = draft.amount.trim();
  if (text === '') return { field: ONE_OFF_FIELD.amount, problem: ONE_OFF_PROBLEM.noAmount };
  const m = AMOUNT_TEXT.exec(text);
  if (m === null) return { field: ONE_OFF_FIELD.amount, problem: ONE_OFF_PROBLEM.badAmount };
  if ((m[2] ?? '').replace(/0+$/u, '').length > asset.decimals)
    return { field: ONE_OFF_FIELD.amount, problem: ONE_OFF_PROBLEM.tooManyDecimals };
  const units = parseAmount(text.replace(/\.$/u, ''), asset);
  if (units <= 0n) return { field: ONE_OFF_FIELD.amount, problem: ONE_OFF_PROBLEM.zeroAmount };
  return units >= AMOUNT_MOST ? { field: ONE_OFF_FIELD.amount, problem: ONE_OFF_PROBLEM.badAmount } : { units, asset };
}

/** What stops a one-off payment before the wallet is asked, in the order the form is read, or `null`; the wallet checks the
 * same again, so this only spares the person a window that would refuse. */
export function oneOffProblem(
  draft: OneOffDraft,
  registry: AssetRegistry = assets,
  network: NetworkName = NETWORK as NetworkName
): { readonly field: OneOffField; readonly problem: OneOffProblem } | null {
  if (draft.vault === '') return { field: ONE_OFF_FIELD.vault, problem: ONE_OFF_PROBLEM.noVault };
  const amount = amountTyped(draft, registry);
  if (isWrong(amount)) return amount;
  if (draft.payee.trim() === '') return { field: ONE_OFF_FIELD.payee, problem: ONE_OFF_PROBLEM.noAddress };
  if (formOfAddress(draft.payee, network) === null)
    return { field: ONE_OFF_FIELD.payee, problem: ONE_OFF_PROBLEM.badAddress };
  const name = draft.payeeName.trim();
  if (characters(name) > ONE_OFF_NAME_MOST) return { field: ONE_OFF_FIELD.name, problem: ONE_OFF_PROBLEM.nameTooLong };
  const reason = draft.reason.trim();
  if (reason === '') return { field: ONE_OFF_FIELD.reason, problem: ONE_OFF_PROBLEM.noReason };
  if (characters(reason) > ONE_OFF_REASON_MOST)
    return { field: ONE_OFF_FIELD.reason, problem: ONE_OFF_PROBLEM.reasonTooLong };
  return null;
}

/** Raises a one-off payment through the wallet once, with exactly what the person typed; one the page finds wrong is refused
 * as not finished without opening the wallet. Whether the wallet also approves and pays it is the wallet's to decide. */
export async function raiseOneOff(
  personId: string,
  view: PageView,
  draft: OneOffDraft,
  onStep?: (step: number, steps: number) => void,
  registry: AssetRegistry = assets,
  network: NetworkName = NETWORK as NetworkName
): Promise<ProposalActed> {
  const typed = amountTyped(draft, registry);
  if (draft.vault === '' || isWrong(typed) || oneOffProblem(draft, registry, network) !== null)
    return refused(ACT_REFUSAL.didNotFinish);
  try {
    const named = await namedBefore(personId, view, draft.vault);
    if (typeof named === 'string') return refused(named);
    const name = draft.payeeName.trim();
    const ended = await oneOffInTheWallet(
      {
        ...named,
        vault: draft.vault,
        token: draft.token,
        amount: typed.units,
        payee: draft.payee.trim(),
        reason: draft.reason.trim(),
        ...(name === '' ? {} : { payeeName: name }),
        ...(draft.vendor === null ? {} : { vendor: draft.vendor })
      },
      ACCOUNT_ORIGIN,
      onStep === undefined ? {} : { onStep: (at) => onStep(at.step, at.steps) }
    );
    return actedOf(PROPOSAL_ACT.approve, ended);
  } catch (e) {
    return refused(refusalOf(e));
  }
}

/**
 * The payment being typed as the public-facts block reads it, or `null` while the amount or the address is not yet one the page can
 * place, so nothing is said about what it makes public until it can be said truly.
 */
export function oneOffLeg(
  draft: OneOffDraft,
  registry: AssetRegistry = assets,
  network: NetworkName = NETWORK as NetworkName
): RunLeg | null {
  const typed = amountTyped(draft, registry);
  if (isWrong(typed) || formOfAddress(draft.payee, network) === null) return null;
  return oneOffLegOf(
    {
      vault: draft.vault,
      token: draft.token,
      units: typed.units,
      address: draft.payee.trim(),
      name: draft.payeeName.trim()
    },
    registry
  );
}
