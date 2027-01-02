/** A super admin's own device signing the change that brings the company's contracts to its committee: only to the one
 * holding the account on the chain, or the super admins' own change in progress. The wallet signs inside itself. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { whyNotInstallable } from 'midnight-identity/profile/request';
import { sameCommittee, sameCommitteeKey } from 'vaults-core/midnight/vault-committee.js';

import type { SuperAdminChangeInProgress } from './committee-here.js';

type Key = { tag: string; value: string };
type CommitteeValue = { committee: Key[]; threshold: number };

/** What the service says about the change owed, as the settings screen reads it. */
export interface CommitteeChangeView {
  /** The address of the company's account, the contract every change here reaches first. */
  readonly company: string | null;
  /** The company's label, from the same record: what the wallet derives the key it signs with from, and reads back
   * off the account above before it signs. Null for a company created without one, which no wallet can sign for. */
  readonly label: string | null;
  readonly to: CommitteeValue | null;
  readonly why: string | null;
  readonly contracts: readonly {
    readonly contract: 'account' | 'vault';
    readonly address: string;
    readonly counter: string;
    readonly now: CommitteeValue;
    /** The places on the committee holding the contract now whose signatures the service keeps. */
    readonly signedIndexes: readonly number[];
    readonly required: number;
  }[];
  readonly notChangeable: readonly {
    readonly contract: 'account' | 'vault';
    readonly address: string;
    readonly why: string;
  }[];
}

/** The only committees a change may bring the contracts to: the one holding the account, as this person's own wallet reads
 * it off the chain, or the super admins' own change in progress. */
export interface CommitteeTarget {
  readonly account: { readonly committee: readonly Key[]; readonly threshold: number };
  readonly inProgress: SuperAdminChangeInProgress | null;
}

/** The contracts this person can still sign the change for: their key holds a place on the committee, and that place has not signed. */
export function contractsForMe(view: CommitteeChangeView, mine: Key): CommitteeChangeView['contracts'] {
  return view.contracts.filter((c) =>
    c.now.committee.some((k, i) => sameCommitteeKey(k, mine) && !c.signedIndexes.includes(i))
  );
}

/**
 * Why this person has nothing to sign, as one of two reasons: they hold no seat on any contract that is behind, or they
 * have already signed for every one where they do.
 */
export function nothingForMe(view: CommitteeChangeView, mine: Key): string {
  const holdsASeat = view.contracts.some((c) => c.now.committee.some((k) => sameCommitteeKey(k, mine)));
  return holdsASeat
    ? 'you have signed the change on every contract you hold a seat on. The rest need the other super admins who hold ' +
        'those contracts now.'
    : 'you do not hold a seat on any contract that needs this change, so there is nothing for you to sign. The super ' +
        'admins who hold those contracts now sign it.';
}

/**
 * The kind of refusal, as a code a screen can compare: either this person has nothing to sign, which is not a fault, or
 * something stops the change being signed from here.
 */
export const COMMITTEE_CHANGE_REFUSAL = { nothingToSign: 'nothing-to-sign', refused: 'refused' } as const;
export type CommitteeChangeRefusalCode = (typeof COMMITTEE_CHANGE_REFUSAL)[keyof typeof COMMITTEE_CHANGE_REFUSAL];

/** Why this device will not ask its wallet to sign the change the service describes, with its kind as a code, or null when it
 * may: the committee must be exactly `target`'s, and this person's key must hold a place not yet signed. */
export function committeeChangeRefusal(
  view: CommitteeChangeView,
  mine: Key,
  target: CommitteeTarget
): { code: CommitteeChangeRefusalCode; why: string } | null {
  const refused = (why: string) => ({ code: COMMITTEE_CHANGE_REFUSAL.refused, why });
  if (view.to === null || view.company === null) return refused(view.why ?? 'this company has no committee yet.');
  if (readCompanyLabel(view.label) === null || readAccountAddress(view.company) === null) {
    return refused(
      'the service did not say which company this is in a way a wallet can check - its label, and the ' +
        'account that carries it - so no change is signed from here.'
    );
  }
  /* The same rule every door that installs a committee asks, so a wallet is never asked to sign what the service refuses. */
  const notInstallable = whyNotInstallable(view.to);
  if (notInstallable !== null) return refused(`no change is signed from here: ${notInstallable}`);
  const must = target.inProgress ?? target.account;
  if (!sameCommittee(view.to, must)) {
    return refused(
      target.inProgress === null
        ? "the service asks for a change to a committee other than the one holding the company's account on the chain, as " +
            "your wallet reads it, and no change of the super admins is in progress. Who holds the company's contracts " +
            "changes only by the super admins' own change, never because a signer joined or left. No change is signed from here."
        : "the service asks for a change to a committee other than the one the super admins' change in progress installs. " +
            'No change is signed from here.'
    );
  }
  if (view.contracts.length === 0)
    return refused('every contract of this company is already held by its committee as it stands now.');
  if (contractsForMe(view, mine).length === 0)
    return { code: COMMITTEE_CHANGE_REFUSAL.nothingToSign, why: nothingForMe(view, mine) };
  return null;
}

export interface CommitteeChangeDoors {
  /** What the service says is owed now. */
  readonly view: () => Promise<CommitteeChangeView>;
  /** This person's committee key for the company, as their wallet gives it. */
  readonly walletKey: () => Promise<Key>;
  /** The committees a change may bring the contracts to, read from the chain at this person's own wallet. */
  readonly target: () => Promise<CommitteeTarget>;
  /** Asks the wallet to sign; resolves with what it signed. */
  readonly askWallet: (ask: {
    company: CompanyLabel;
    account: AccountAddress;
    to: CommitteeValue;
    contracts: { contract: 'account' | 'vault'; address: string; counter: string; now: CommitteeValue }[];
  }) => Promise<{
    signer: Key;
    signatures: readonly { address: string; counter: string; seat: number; signature: Key }[];
  }>;
  /** Hands the signatures to the service to keep; each result says how many verify and how many the contract needs. */
  readonly send: (body: {
    to: CommitteeValue;
    signatures: { address: string; counter: string; index: number; signature: Key }[];
  }) => Promise<{ results: readonly Record<string, unknown>[] }>;
}

/** Nothing was wrong: there is simply nothing for this person to sign. The wallet was not asked. */
export class NothingToSign extends Error {
  readonly code = COMMITTEE_CHANGE_REFUSAL.nothingToSign;
  constructor(message: string) {
    super(message);
    this.name = 'NothingToSign';
  }
}

/** Signs the change on every contract this person can, and hands the signatures to the service to keep; sends nothing.
 * Returns what the service said of each. */
export async function signCommitteeChangeOnDevice(
  doors: CommitteeChangeDoors
): Promise<{ results: readonly Record<string, unknown>[] }> {
  const view = await doors.view();
  const mine = await doors.walletKey();
  const refused = committeeChangeRefusal(view, mine, await doors.target());
  if (refused !== null) {
    throw refused.code === COMMITTEE_CHANGE_REFUSAL.nothingToSign
      ? new NothingToSign(refused.why)
      : new Error(refused.why);
  }
  const to = view.to!;
  const contracts = contractsForMe(view, mine).map((c) => ({
    contract: c.contract,
    address: c.address,
    counter: c.counter,
    now: c.now
  }));
  const signed = await doors.askWallet({
    company: readCompanyLabel(view.label)!,
    account: readAccountAddress(view.company)!,
    to,
    contracts
  });
  if (!sameCommitteeKey(signed.signer, mine)) {
    throw new Error(
      'the wallet signed with a key other than the one it gives for this company, so nothing was handed on.'
    );
  }
  const kept = await doors.send({
    to,
    signatures: signed.signatures.map((s) => ({
      address: s.address,
      counter: s.counter,
      index: s.seat,
      signature: s.signature
    }))
  });
  return kept;
}
