import type { StepAt } from 'midnight-identity/profile/channel';
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';

import { actOnACompanyInTheWallet } from './keyring.js';
import { PAY_RUN } from './proposal-refusals-in-the-wallet.js';
import { calledIn } from './vault-called.js';
import type { ActOutcome } from './wallet-act.js';
import { walletInThisPage } from './wallet-frame.js';
import type { Openable } from './wallet-sign-in.js';

/* The acts that pay a run's leg, raise a run or its retry and raise a one-off payment, asked of the person's wallet. */

/** The company and its record that every act below names. */
interface CompanyNamed {
  readonly record: string;
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
  /** The name the page gives the vault the act names, when it has one. */
  readonly called?: string;
}

/** A press that can pay may have this one payment proved on the person's own device. */
export interface ProvedHere {
  readonly provedOn?: 'device';
}

export const provedHere = ({ provedOn }: ProvedHere): Readonly<Record<string, string>> =>
  provedOn === undefined ? {} : { provedOn };

type ActOptions = { readonly onStep?: (at: StepAt) => void };

const askedOfTheWallet = (
  name: string,
  ask: CompanyNamed,
  fields: Readonly<Record<string, string>>,
  walletOrigin: string,
  opts: ActOptions,
  view: Openable
): Promise<ActOutcome> =>
  actOnACompanyInTheWallet(
    { name, record: ask.record, company: ask.company, account: ask.account, ...calledIn(ask), ...fields },
    walletOrigin,
    { ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }) },
    view
  );

/** The forms a run's leg is paid in, as a run keys them, and the lists a run pays: what the page compares and the wallet is told. */
export const RUN_FORM = { shielded: 'shielded', unshielded: 'unshielded' } as const;
export const RUN_LIST = { employees: 'employees', vendors: 'vendors' } as const;
export type RunForm = (typeof RUN_FORM)[keyof typeof RUN_FORM];
export type RunList = (typeof RUN_LIST)[keyof typeof RUN_LIST];

const walletFormOf = (form: RunForm): string => (form === RUN_FORM.shielded ? 'private' : 'public');

/** The leg of a run the page shows, as the pay-run act takes it: the wallet compares each of these with the run it opens, and pays nothing unless they agree. */
interface PayRunAsk extends CompanyNamed, ProvedHere {
  readonly proposal: string;
  readonly run: string;
  readonly period: string;
  readonly list: RunList;
  readonly vault: string;
  readonly token: string;
  readonly form: RunForm;
  readonly payees: number;
  readonly total: bigint;
}

/** Asks the person's wallet to pay an approved run's leg from its vault; the wallet pays nothing unless the run it opens is exactly the leg shown. */
export function payRunInTheWallet(
  ask: PayRunAsk,
  walletOrigin: string,
  opts: ActOptions = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  const fields = {
    proposal: ask.proposal,
    run: ask.run,
    period: ask.period,
    list: ask.list,
    vault: ask.vault,
    token: ask.token,
    form: walletFormOf(ask.form),
    payees: ask.payees.toString(),
    total: ask.total.toString(),
    ...provedHere(ask)
  };
  return askedOfTheWallet(PAY_RUN, ask, fields, walletOrigin, opts, view);
}

const RAISE_RUN = 'raise-run';

/** What is wrong with a payment window the person typed, and what a reading of it is: a window given, or a problem. */
export const WINDOW_PROBLEM = { missing: 'missing', past: 'past', order: 'order' } as const;
export type WindowProblem = (typeof WINDOW_PROBLEM)[keyof typeof WINDOW_PROBLEM];
export const WINDOW_OF = { given: 'given', problem: 'problem' } as const;

/** What names a run for the wallet to draw: the month, whom it pays, the vault, the currency and the form, and the window it may be paid in. It names no people and no total: the wallet draws and shows those itself. */
interface RaiseRunAsk extends CompanyNamed {
  readonly period: string;
  readonly list: RunList;
  readonly vault: string;
  readonly token: string;
  readonly form: RunForm;
  readonly opensAt: bigint;
  readonly closesAt: bigint;
}

/** Asks the person's wallet to draw and raise a payroll run; the ask names no run, people or total, which the wallet draws and shows itself. */
export function raiseRunInTheWallet(
  ask: RaiseRunAsk,
  walletOrigin: string,
  opts: ActOptions = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  const fields = {
    period: ask.period,
    list: ask.list,
    vault: ask.vault,
    token: ask.token,
    form: walletFormOf(ask.form),
    opensAt: ask.opensAt.toString(),
    closesAt: ask.closesAt.toString()
  };
  return askedOfTheWallet(RAISE_RUN, ask, fields, walletOrigin, opts, view);
}

/** Names a retry of some of a run's people: the leg, their places in its leaves and their total, which the wallet checks against the run's record. */
export interface RetryOfALeg {
  readonly run: string;
  readonly period: string;
  readonly list: RunList;
  readonly vault: string;
  readonly token: string;
  readonly form: RunForm;
  readonly indices: readonly number[];
  readonly total: bigint;
  readonly opensAt: bigint;
  readonly closesAt: bigint;
}

/** Asks the person's wallet to raise a retry of the people of one leg the chain shows unpaid; the wallet raises it only when the person confirms there. */
export function retryRunInTheWallet(
  ask: CompanyNamed & RetryOfALeg,
  walletOrigin: string,
  opts: ActOptions = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  const fields = {
    run: ask.run,
    period: ask.period,
    list: ask.list,
    vault: ask.vault,
    token: ask.token,
    form: walletFormOf(ask.form),
    payees: ask.indices.length.toString(),
    total: ask.total.toString(),
    indices: ask.indices.join(','),
    opensAt: ask.opensAt.toString(),
    closesAt: ask.closesAt.toString()
  };
  return askedOfTheWallet(RAISE_RUN, ask, fields, walletOrigin, opts, view);
}

const ONE_OFF = 'one-off-payment';

interface OneOffAsk extends CompanyNamed, ProvedHere {
  readonly vault: string;
  readonly token: string;
  readonly amount: bigint;
  readonly payee: string;
  readonly reason: string;
  /** A name the person gives a payee typed as an address; a vendor's own name is the wallet's to read from the vendor list. */
  readonly payeeName?: string;
  /** The vendor entry the payee is, when the person chose one: the wallet checks the address against that entry's. */
  readonly vendor?: string;
}

/** Asks the person's wallet to propose a one-off payment from exactly what the person gave; the wallet validates every field again and draws the window itself. */
export function oneOffInTheWallet(
  ask: OneOffAsk,
  walletOrigin: string,
  opts: ActOptions = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  const fields = {
    vault: ask.vault,
    token: ask.token,
    amount: ask.amount.toString(),
    payee: ask.payee,
    reason: ask.reason,
    ...(ask.payeeName === undefined ? {} : { payeeName: ask.payeeName }),
    ...(ask.vendor === undefined ? {} : { vendor: ask.vendor }),
    ...provedHere(ask)
  };
  return askedOfTheWallet(ONE_OFF, ask, fields, walletOrigin, opts, view);
}
