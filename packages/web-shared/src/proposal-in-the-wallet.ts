/* The page's asks of the person's wallet on a company's proposals, approvals, signers, policy, readers, service and roles.
 * A count or an amount is handed on as a whole number in decimal; the wallet checks it against what it opens. */
import type { StepAt } from 'midnight-identity/profile/channel';
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';

import { actOnACompanyInTheWallet } from './keyring.js';
import type { ProposalAct } from './proposal-refusals-in-the-wallet.js';
import { type ProvedHere, provedHere } from './run-acts-in-the-wallet.js';
import { calledIn } from './vault-called.js';
import type { ActOutcome } from './wallet-act.js';
import { walletInThisPage } from './wallet-frame.js';
import type { Openable } from './wallet-sign-in.js';

/** The wallet's name for each kind, and the kinds never offered for withdrawal: both read off the wallet's one list. */
export { NEVER_WITHDRAWN, WALLET_KIND } from './proposal-kinds-in-the-wallet.js';
export {
  partlySent,
  PAY_RUN_WHY,
  payRunPartlyPaid,
  type PayRunWhy,
  payRunWhyOf,
  PROPOSAL_ACT,
  PROPOSAL_WHY,
  type ProposalAct,
  type ProposalWhy,
  proposalWhyOf,
  RAISE_RUN_WHY,
  type RaiseRunWhy,
  raiseRunWhyOf
} from './proposal-refusals-in-the-wallet.js';
export {
  oneOffInTheWallet,
  payRunInTheWallet,
  raiseRunInTheWallet,
  retryRunInTheWallet,
  RUN_FORM,
  RUN_LIST,
  type RunForm,
  type RunList,
  WINDOW_OF,
  WINDOW_PROBLEM,
  type WindowProblem
} from './run-acts-in-the-wallet.js';

/** The field a page's reading of a policy proposal names its kind under: sent to the wallet as the kind, never among the fields. */
export const KIND_FIELD = 'kind';

/** How an act on a proposal ended, as the page tells it. */
export const PROPOSAL_ACTED = { done: 'done', stopped: 'stopped', refused: 'refused' } as const;

/* The wallet tells a count as a number; anything else is no count. */
const count = (v: string | number | undefined): number | null =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;

/** What the wallet told the page when an act on a proposal ended: where the proposal stands, and its count and bar as the chain holds them. */
export function proposalOutcomeOf(ended: ActOutcome): {
  readonly state: string | null;
  readonly approvals: number | null;
  readonly needed: number | null;
} {
  const state = ended.outcome?.['state'];
  return {
    state: typeof state === 'string' ? state : null,
    approvals: count(ended.outcome?.['approvals']),
    needed: count(ended.outcome?.['needed'])
  };
}

/** What the page read of a proposal for the wallet to show and check, under the names the wallet reads them by. */
export type ProposalAsked = Readonly<Record<string, string | number | bigint>>;

/** One act on one proposal, as the page names it: the wallet's name for the act, the company, the proposal and the wallet's name for its kind. */
interface ProposalActAsk {
  readonly act: ProposalAct;
  readonly record: string;
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
  readonly proposal: string;
  readonly kind: string;
  readonly asked?: ProposalAsked;
  readonly called?: string;
  /** Set when the person has this one payment proved on their own device; absent, the company's choice stands. */
  readonly provedOn?: ProvedHere['provedOn'];
}

/** Asks the person's wallet to act on one proposal, over one window; what was read for the wallet goes first so it cannot stand in for the act. */
export function proposalActInTheWallet(
  ask: ProposalActAsk,
  walletOrigin: string,
  opts: { readonly onStep?: (at: StepAt) => void } = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  const carried = Object.fromEntries(
    Object.entries(ask.asked ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v : v.toString()])
  );
  return actOnACompanyInTheWallet(
    {
      ...carried,
      ...calledIn(ask),
      ...provedHere(ask),
      name: ask.act,
      record: ask.record,
      company: ask.company,
      account: ask.account,
      proposal: ask.proposal,
      kind: ask.kind
    },
    walletOrigin,
    { ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }) },
    view
  );
}

/** The wallet's name for the act that changes the approvals the company's account needs, and the reason it gives when its own check of every vault refuses the number. */
const CHANGE_THRESHOLD = 'change-threshold';
const CHANGE_THRESHOLD_REFUSED = `act.${CHANGE_THRESHOLD}.why.refused`;

/** How a change of the approvals needed ended when it is not an act on a proposal: the page saw the number was wrong before asking, or the wallet refused it. */
export const THRESHOLD_ENDED = { problem: 'problem', walletRefused: 'wallet-refused' } as const;

/** What the page can see is wrong with a number before it asks: not a whole number of at least one, more than the signers seated, the one in force already, or the counts it needs unread. */
export const THRESHOLD_PROBLEM = {
  notWhole: 'not-whole',
  tooHigh: 'too-high',
  same: 'same',
  unread: 'unread'
} as const;
export type ThresholdProblem = (typeof THRESHOLD_PROBLEM)[keyof typeof THRESHOLD_PROBLEM];

/** What the page has read: the approvals the company asks for now and the signers its account seats; null while unread. */
export interface ThresholdKnown {
  readonly now: number | null;
  readonly seated: number | null;
}

/** The refusals of the wallet's own check that the page can see from the counts it has read, so such a number never opens a window. */
export function thresholdProblem(
  wanted: number,
  known: ThresholdKnown
): { readonly problem: ThresholdProblem; readonly most?: number } | null {
  if (!Number.isSafeInteger(wanted) || wanted < 1) return { problem: THRESHOLD_PROBLEM.notWhole };
  if (known.now === null || known.seated === null) return { problem: THRESHOLD_PROBLEM.unread };
  if (wanted > known.seated) return { problem: THRESHOLD_PROBLEM.tooHigh, most: known.seated };
  if (wanted === known.now) return { problem: THRESHOLD_PROBLEM.same };
  return null;
}

/** Whether the wallet stopped because its own check of every vault refused the number. */
export const refusedTheNumber = (ended: ActOutcome): boolean =>
  ended.of === 'stopped' && ended.refused === CHANGE_THRESHOLD_REFUSED;

/** Asks the person's wallet to change the approvals the account needs to `threshold`, or with `vault` those that one vault's runs need. */
export function changeThresholdInTheWallet(
  ask: {
    readonly record: string;
    readonly company: CompanyLabel;
    readonly account: AccountAddress;
    readonly threshold: number;
    readonly vault?: string;
    readonly called?: string;
  },
  walletOrigin: string,
  opts: { readonly onStep?: (at: StepAt) => void } = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  return actOnACompanyInTheWallet(
    {
      name: CHANGE_THRESHOLD,
      record: ask.record,
      company: ask.company,
      account: ask.account,
      threshold: ask.threshold.toString(),
      ...(ask.vault === undefined ? {} : { vault: ask.vault, ...calledIn(ask) })
    },
    walletOrigin,
    { ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }) },
    view
  );
}

/** Whether a proving service holds a payment not seen landed and could still send it itself, as an act that pays tells it. */
export const heldByAServiceOf = (ended: ActOutcome): boolean => ended.outcome?.['heldByAService'] === 1;

/** The people paid, still owed and possibly still landing, as the wallet's pay-run act tells them (null where it did not). */
export function payRunCountsOf(ended: ActOutcome): {
  readonly paid: number | null;
  readonly owed: number | null;
  readonly unseen: number | null;
} {
  return {
    paid: count(ended.outcome?.['paid']),
    owed: count(ended.outcome?.['owed']),
    unseen: count(ended.outcome?.['unseen'])
  };
}

/** The wallet's names for removing a signer and for changing the company's vault secrets after one leaves. */
export const REMOVE_SIGNER = 'remove-signer';
export const ROTATE_VAULT_SECRETS = 'rotate-vault-secrets';
const SET_SPENDING_POLICY = 'set-spending-policy';
const SET_POLICY_BAR = 'set-policy-bar';

/** How many vaults ended in each state on a press of the wallet's vault secret change, as it counts them; a vault that owed nothing is in none. */
export interface VaultsTold {
  readonly rotated: number;
  readonly awaiting: number;
  readonly owed: number;
  readonly waiting: number;
  readonly notChanged: number;
}

/** The five counts together, or null where the wallet told none (a removal not yet carried out) or told only some. */
function vaultsTold(ended: ActOutcome): VaultsTold | null {
  const c = [
    count(ended.outcome?.['vaultsRotated']),
    count(ended.outcome?.['vaultsAwaiting']),
    count(ended.outcome?.['vaultsOwed']),
    count(ended.outcome?.['vaultsWaiting']),
    count(ended.outcome?.['vaultsNotChanged'])
  ];
  return c.some((n) => n === null)
    ? null
    : { rotated: c[0]!, awaiting: c[1]!, owed: c[2]!, waiting: c[3]!, notChanged: c[4]! };
}

/** What the wallet told the page when a removal ended: where it stands, its approvals and bar, the company key's change and the vault secrets' (a code, or counts). */
export function removalOutcomeOf(ended: ActOutcome): {
  readonly state: string | null;
  readonly approvals: number | null;
  readonly needed: number | null;
  readonly rotation: string | null;
  readonly vaultSecrets: string | null;
  readonly vaultSecretsWhy: string | null;
  readonly vaults: VaultsTold | null;
} {
  const code = (k: string): string | null => {
    const v = ended.outcome?.[k];
    return typeof v === 'string' ? v : null;
  };
  return {
    ...proposalOutcomeOf(ended),
    rotation: code('rotation'),
    vaultSecrets: code('vaultSecrets'),
    vaultSecretsWhy: code('vaultSecretsWhy'),
    vaults: vaultsTold(ended)
  };
}

/** What the wallet told the page when the vault secrets' change ended: `done`, or `partial` where some vault still owes its change, and the counts. */
export function rotationOutcomeOf(ended: ActOutcome): {
  readonly state: string | null;
  readonly vaults: VaultsTold | null;
} {
  const state = ended.outcome?.['state'];
  return { state: typeof state === 'string' ? state : null, vaults: vaultsTold(ended) };
}

/** Asks the person's wallet to remove the signer at `leaf`, and with `threshold` to change the approvals the account asks for once they are gone. */
export function removeSignerInTheWallet(
  ask: {
    readonly record: string;
    readonly company: CompanyLabel;
    readonly account: AccountAddress;
    readonly leaf: string;
    readonly threshold?: number;
  },
  walletOrigin: string,
  opts: { readonly onStep?: (at: StepAt) => void } = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  return actOnACompanyInTheWallet(
    {
      name: REMOVE_SIGNER,
      record: ask.record,
      company: ask.company,
      account: ask.account,
      leaf: ask.leaf,
      ...(ask.threshold === undefined ? {} : { threshold: ask.threshold.toString() })
    },
    walletOrigin,
    { ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }) },
    view
  );
}

/** Asks the person's wallet to change the company's vault secrets after a signer left, from a signer who stays, for every
 * vault whose change is owed; with `vault`, for that one though nothing is owed, where a change already open is refused. */
export function rotateVaultSecretsInTheWallet(
  ask: {
    readonly record: string;
    readonly company: CompanyLabel;
    readonly account: AccountAddress;
    readonly vault?: string;
    readonly called?: string;
  },
  walletOrigin: string,
  opts: { readonly onStep?: (at: StepAt) => void } = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  return actOnACompanyInTheWallet(
    {
      name: ROTATE_VAULT_SECRETS,
      record: ask.record,
      company: ask.company,
      account: ask.account,
      ...(ask.vault === undefined ? {} : { ...calledIn(ask), vault: ask.vault, asked: 'yes' })
    },
    walletOrigin,
    { ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }) },
    view
  );
}

const CHOOSE_COMPANY_PROVER = 'choose-company-prover';

/** Where an admin asks for payments to be proved: each person's device, the company's own server, or a hosted service. */
export type ProverAsked =
  | { readonly prover: 'device' }
  | { readonly prover: 'own'; readonly at: string }
  | { readonly prover: 'hosted'; readonly service: string };

/** Files the company's choice of where payments are proved through the wallet, which seals it to every seated signer. */
export function chooseProverInTheWallet(
  ask: { readonly record: string; readonly company: CompanyLabel; readonly account: AccountAddress } & ProverAsked,
  walletOrigin: string,
  opts: { readonly onStep?: (at: StepAt) => void } = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  const named = {
    name: CHOOSE_COMPANY_PROVER,
    record: ask.record,
    company: ask.company,
    account: ask.account,
    prover: ask.prover
  };
  return actOnACompanyInTheWallet(
    ask.prover === 'own'
      ? { ...named, at: ask.at }
      : ask.prover === 'hosted'
        ? { ...named, service: ask.service }
        : named,
    walletOrigin,
    { ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }) },
    view
  );
}

/** Asks the person's wallet to set a vault's spending policy for one currency: the bands go as `ceiling:approvals` pairs, the rest as whole numbers in decimal. */
export function setSpendingPolicyInTheWallet(
  ask: {
    readonly record: string;
    readonly company: CompanyLabel;
    readonly account: AccountAddress;
    readonly vault: string;
    readonly called?: string;
    readonly token: string;
    readonly periodLimit: bigint;
    readonly periodStart: bigint;
    readonly periodLength: bigint;
    readonly bands: readonly { readonly ceiling: bigint; readonly approvals: number }[];
  },
  walletOrigin: string,
  opts: { readonly onStep?: (at: StepAt) => void } = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  return actOnACompanyInTheWallet(
    {
      name: SET_SPENDING_POLICY,
      record: ask.record,
      company: ask.company,
      account: ask.account,
      vault: ask.vault,
      ...calledIn(ask),
      token: ask.token,
      periodLimit: ask.periodLimit.toString(),
      periodStart: ask.periodStart.toString(),
      periodLength: ask.periodLength.toString(),
      bands: ask.bands.map((b) => `${b.ceiling}:${b.approvals}`).join(',')
    },
    walletOrigin,
    { ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }) },
    view
  );
}

/** Asks the person's wallet to change the policy bar, the approvals any change to a spending policy needs and the least a change of who is seated needs. */
export function setPolicyBarInTheWallet(
  ask: {
    readonly record: string;
    readonly company: CompanyLabel;
    readonly account: AccountAddress;
    readonly bar: number;
  },
  walletOrigin: string,
  opts: { readonly onStep?: (at: StepAt) => void } = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  return actOnACompanyInTheWallet(
    {
      name: SET_POLICY_BAR,
      record: ask.record,
      company: ask.company,
      account: ask.account,
      bar: ask.bar.toString()
    },
    walletOrigin,
    { ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }) },
    view
  );
}

/** A count a policy holds as a whole number of any size, as the plain number a page counts with; refused when it is too big to be one. */
export function countOf(whole: bigint): number {
  if (whole < 0n || whole > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError('that count is too big to be a number of approvals');
  return Number(whole);
}

const GRANT_READ = 'grant-read';

/** Where a change of read access stands once the wallet has signed it: in force, or waiting for more signers. */
export const GRANT_STATE = { inForce: 'in-force', waiting: 'waiting-for-signers' } as const;

/** What a change of read access asks: a reader's code and the role to give, or the key of the reader whose access ends. */
export type GrantAsked = { readonly code: string; readonly role: string } | { readonly takeAway: string };

/** Asks the person's wallet to give a reader access by the reader's signed code, which never carries a key, or to take it away by the reader's key. */
export function grantReadInTheWallet(
  ask: { readonly record: string; readonly company: CompanyLabel; readonly account: AccountAddress } & GrantAsked,
  walletOrigin: string,
  opts: { readonly onStep?: (at: StepAt) => void } = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  const named = { name: GRANT_READ, record: ask.record, company: ask.company, account: ask.account };
  return actOnACompanyInTheWallet(
    'takeAway' in ask
      ? { ...named, recipient: ask.takeAway, away: 'yes' }
      : { ...named, code: ask.code, role: ask.role },
    walletOrigin,
    { ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }) },
    view
  );
}

/** Where the change stands and how many signers have signed it of how many it needs, as the wallet told them; null for any it did not tell. */
export function grantOutcomeOf(ended: ActOutcome): {
  readonly state: string | null;
  readonly signed: number | null;
  readonly needed: number | null;
} {
  const state = ended.outcome?.['state'];
  return {
    state: typeof state === 'string' ? state : null,
    signed: count(ended.outcome?.['filed']),
    needed: count(ended.outcome?.['needed'])
  };
}

const CHOOSE_COMPANY_SERVICE = 'choose-company-service';

/** Where the company's choice of service stands once filed, as the wallet's act tells it. */
export const SERVICE_STATE = { inForce: 'in-force', waiting: 'waiting-for-signers' } as const;

/** The company's choice of service: ours, none, or its own at one https address. */
export type ServiceAsked = { readonly service: 'ours' | 'none' } | { readonly service: 'own'; readonly at: string };

/** Files the company's choice of service through the wallet, which seals it to every seated signer and counts who has filed it. */
export function chooseServiceInTheWallet(
  ask: { readonly record: string; readonly company: CompanyLabel; readonly account: AccountAddress } & ServiceAsked,
  walletOrigin: string,
  opts: { readonly onStep?: (at: StepAt) => void } = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  const named = {
    name: CHOOSE_COMPANY_SERVICE,
    record: ask.record,
    company: ask.company,
    account: ask.account,
    service: ask.service
  };
  return actOnACompanyInTheWallet(
    ask.service === 'own' ? { ...named, at: ask.at } : named,
    walletOrigin,
    { ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }) },
    view
  );
}

/** Where the choice stands and how many signers have filed it of how many it needs, as the wallet told them; null for any it did not tell. */
export function serviceOutcomeOf(ended: ActOutcome): {
  readonly state: string | null;
  readonly filed: number | null;
  readonly needed: number | null;
} {
  const state = ended.outcome?.['state'];
  return {
    state: typeof state === 'string' ? state : null,
    filed: count(ended.outcome?.['filed']),
    needed: count(ended.outcome?.['needed'])
  };
}

const CHANGE_ROLE = 'change-role';

/** The step a change of role has reached when the wallet tells: the seat's removal raised, or the person invited again at the new role. */
export const ROLE_STAGE = { remove: 'remove', invite: 'invite' } as const;

/** Asks the person's wallet to change a signer's role in two steps, the seat's removal and then an invitation at the new role: the same ask is made for both. */
export function changeRoleInTheWallet(
  ask: {
    readonly record: string;
    readonly company: CompanyLabel;
    readonly account: AccountAddress;
    readonly leaf: string;
    readonly role: string;
    readonly address: string;
    readonly personName: string;
  },
  walletOrigin: string,
  opts: { readonly onStep?: (at: StepAt) => void } = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  return actOnACompanyInTheWallet(
    {
      name: CHANGE_ROLE,
      record: ask.record,
      company: ask.company,
      account: ask.account,
      leaf: ask.leaf,
      role: ask.role,
      address: ask.address,
      personName: ask.personName
    },
    walletOrigin,
    { ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }) },
    view
  );
}

/** Which step ran, and where the approvals stand as the wallet told them; null for any it did not tell. */
export function changeRoleOutcomeOf(ended: ActOutcome): {
  readonly stage: string | null;
  readonly state: string | null;
  readonly approvals: number | null;
  readonly needed: number | null;
} {
  const stage = ended.outcome?.['stage'];
  return { stage: typeof stage === 'string' ? stage : null, ...proposalOutcomeOf(ended) };
}
