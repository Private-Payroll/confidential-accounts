/** A payroll proposal's run, read on this device from the company's own records so it can be made again before approval. */
import type { AccountPaymentFacts } from 'midnight-identity/profile/records-key';
import { MOST_ENTRIES_ASKED } from 'midnight-identity/profile/request';

import type { AssetRegistry } from '../../../src/core/assets.js';
import { keyOf, type KeysHeld, rotationSeedsOf } from '../../../src/core/company-key.js';
import type { Hex } from '../../../src/core/crypto.js';
import {
  CREATED_BEFORE_SIGNED_STATE,
  FOUNDING_KEY_EPOCH,
  foundingStateRefusal,
  openStateRecord,
  stateRecordId
} from '../../../src/core/founding-state.js';
import { runFilingRefusal } from '../../../src/core/run-filing.js';
import {
  assetOfLeg,
  legEmployees,
  legsOfRun,
  openSealedRun,
  payRecordsOf,
  runIdForLeg
} from '../../../src/core/run-legs.js';
import type { Account, PayrollRun, RunLeg, SealedProposal, SealedRun, StateBlinding } from '../../../src/core/types.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { runEntry } from '../../../src/midnight/record-manifest.js';
import { payRecordNonceOf } from '../../../src/midnight/run-keys.js';
import type { SealedCompanyRecord } from '../../../src/midnight/sealed-record-wire.js';
import { companyRecordKey } from '../../../src/midnight/seat-directory.js';
import type { RoundOnChain } from './governed-call-builder.js';
import { keysByPurpose } from './keys-by-purpose.js';
import { type OneOffsHere, oneOffsHere } from './one-off-here.js';
import { knownEntriesOf, paymentEntriesOf } from './payment-entries.js';
import type { RoundIdentity } from './payroll-rounds-here.js';
import type { PeopleHere } from './people-on-device.js';
import { proposalRefusalHere } from './proposal-believed-here.js';
import type { SpendingPoliciesHere } from './spending-policy-read-here.js';
import type { CheckedHeads } from './tree-kept-here.js';
import {
  type DirectoryRead,
  FOUNDING_ASKED,
  foundingRecordRefusalHere,
  judgeIn,
  kindAsked,
  type Listed,
  listedHere,
  refusedForItsKey,
  withLeftOut
} from './vault-page-doors.js';
import type { VendorsHere } from './vendors-on-device.js';
import type { RaisingHere } from './what-this-device-made.js';
import type { RunMadeHere, WalletReadFacts } from './what-this-device-made.js';

/** The company's records this device reads a run from. */
export interface CompanyRecordsHere {
  /** The company's seat directory as this device believes it, with the account's holders as the person's own wallet read them. */
  readonly directory: DirectoryRead;
  /** The company's people, opened and judged on this device (`readPeopleHere`). */
  readonly people: () => Promise<PeopleHere>;
  /**
   * The company's vendors, opened and judged on this device (`readVendorsHere`), for a run that pays them. A page
   * without it checks no vendor run.
   */
  readonly vendors?: () => Promise<VendorsHere>;
  /** The company's state record at one key epoch, as filed, or null when none is. */
  readonly state: (id: string) => Promise<SealedCompanyRecord | null>;
  /** The company's runs, sealed as they are stored. */
  readonly runs: () => Promise<readonly SealedRun[]>;
  /** The company's proposals, sealed as they are stored. Read where a raise or a retry is made here. */
  readonly proposals?: () => Promise<readonly SealedProposal[]>;
  /** Where each proposal stands on the chain, read only at the indexer the person's own wallet names. */
  readonly roundsOnChain?: (chainIds: readonly string[]) => Promise<Readonly<Record<string, RoundOnChain>>>;
  /**
   * The heads of the company's records this device checked itself (`treeKeptHere`): a raiser seals its latest, and an
   * approver approves only over one of them.
   */
  readonly checked?: () => Promise<CheckedHeads | null>;
  /**
   * The account's record of payments as the person's own wallet reads it (`read`), and the account's own circuits an
   * entry is made with; required, so nothing that raises or approves a run is wired without it.
   */
  readonly payments: {
    readonly paidOnceOf: (nonce: Uint8Array) => Uint8Array;
    readonly paidMovementOf: (leaf: Uint8Array) => Uint8Array;
    readonly read: (entries: readonly string[]) => Promise<AccountPaymentFacts>;
  };
  /** The account's own functions a payroll round's identity on chain is made with: what a round's own window is checked against (`roundClosesAtHere`). */
  readonly roundIdentity: RoundIdentity;
  /** The company's own ceilings, opened from its sealed policy record. */
  readonly policy: () => Promise<Account['policy']>;
  readonly registry?: AssetRegistry;
  /** A vault's spending policies, and what the chain holds for them (`spending-policy-here.ts`). */
  readonly spendingPolicies?: SpendingPoliciesHere;
  /** The company's one-off payments from its vaults, read beside payroll's records and never among them (`one-off-here.ts`). */
  readonly oneOffs: OneOffsHere;
}

/**
 * The company's runs as the service lists them, refused as withheld when one the records name is left out (`listedHere`);
 * a run sealed under a key older than the one in force at its entry is left out by name.
 */
export async function runsListedHere(
  records: Pick<CompanyRecordsHere, 'runs' | 'directory'>
): Promise<Listed<SealedRun>> {
  const [runs, here] = await Promise.all([records.runs(), records.directory(kindAsked('run'))]);
  return listedHere(here, 'run', runs, 'payroll run');
}

/**
 * The company's proposals as the service lists them, judged as runs are (`runsListedHere`), each standing where the
 * chain says (`standingOnChainHere`). `served` is a list already read for this decision.
 */
export async function proposalsListedHere(
  records: Pick<CompanyRecordsHere, 'directory' | 'roundsOnChain'> & {
    readonly proposals: () => Promise<readonly SealedProposal[]>;
  },
  served?: readonly SealedProposal[]
): Promise<Listed<SealedProposal>> {
  const [proposals, here] = await Promise.all([
    served ?? records.proposals(),
    records.directory(kindAsked('proposal'))
  ]);
  const listed = listedHere(here, 'proposal', proposals, 'proposal');
  return withLeftOut<SealedProposal>(await standingOnChainHere(records, listed), listed.leftOut, listed.setAside);
}

/** The calls that close a round without carrying it out: withdrawing it, and closing one whose window has closed. */
const CLOSED_UNPAID = new Set(['cancel', 'closeExpiredRun']);

/**
 * How the chain closed a proposal from the calls that closed it: `closed` when none was read or they were a mix, since
 * then nobody can be said to have withdrawn it.
 */
export type ClosedAs = 'executed' | 'cancelled' | 'expired' | 'closed';
export function closedAs(closedBy: readonly string[]): ClosedAs {
  if (closedBy.length === 0) return 'closed';
  if (closedBy.every((c) => c === 'cancel')) return 'cancelled';
  if (closedBy.every((c) => c === 'closeExpiredRun')) return 'expired';
  return closedBy.some((c) => CLOSED_UNPAID.has(c)) ? 'closed' : 'executed';
}

/** A closed proposal's status: `executed` when it was carried out, and `cancelled` however else it closed (`closedAs`). */
export const statusOfAClose = (closedBy: readonly string[]): 'executed' | 'cancelled' =>
  closedAs(closedBy) === 'executed' ? 'executed' : 'cancelled';

/** Where a proposal stands as the chain says it does (`standingOnChainHere`). */
interface StandingOnChain {
  readonly status: 'open' | 'executed' | 'cancelled';
  readonly approvalCount: number;
  readonly raisedAt?: string;
  readonly txRef?: string;
  readonly approvedHere?: boolean;
  readonly outrun?: true;
}

/**
 * Where each proposal stands as the chain says, never the service's fields: one never held reads `open`, since its proof
 * may still be sent. Refused, saying what resolves it, when the page cannot read the chain.
 */
export async function standingOnChainHere<
  P extends {
    readonly id: string;
    readonly chainId: string;
    readonly status: string;
    readonly approvalCount?: number;
    readonly raisedAt?: string;
    readonly txRef?: string;
    readonly executedAt?: string;
    readonly approvedHere?: boolean;
    readonly outrun?: true;
  }
>(
  records: Pick<CompanyRecordsHere, 'roundsOnChain'>,
  proposals: readonly P[]
): Promise<(Omit<P, keyof StandingOnChain | 'executedAt'> & StandingOnChain)[]> {
  if (proposals.length === 0) return [];
  if (records.roundsOnChain === undefined) {
    throw new Error(
      "this page cannot read where the company's proposals stand on the chain, so it decides nothing from them. " +
        'Reload the page to get the current version'
    );
  }
  const rounds = await records.roundsOnChain([...new Set(proposals.map((p) => String(p.chainId).toLowerCase()))]);
  return proposals.map((p) => {
    const r = rounds[String(p.chainId).toLowerCase()];
    if (r === undefined) {
      throw new Error(
        `where proposal ${p.id} stands on the chain was not read, so nothing is decided from it. Reload the page`
      );
    }
    const {
      raisedAt: _r,
      txRef: _t,
      executedAt: _e,
      approvedHere: _a,
      outrun: _o,
      status: _s,
      approvalCount: _c,
      ...rest
    } = p;
    const status = r.held !== 'closed' ? 'open' : statusOfAClose(r.closedBy ?? []);
    return {
      ...rest,
      status,
      approvalCount: r.approvals,
      ...(r.raisedAt === undefined ? {} : { raisedAt: new Date(r.raisedAt).toISOString() }),
      ...(r.txRef === undefined ? {} : { txRef: r.txRef }),
      ...(r.approvedHere === undefined ? {} : { approvedHere: r.approvedHere }),
      ...(r.held !== 'closed' && r.outrun === true ? { outrun: true as const } : {})
    };
  });
}

/** Why this device could not read a run from the company's records. Nothing is built without it. */
export class RunNotReadHere extends Error {
  constructor(why: string, options?: { cause?: unknown }) {
    super(`${why} Nothing was built or sent.`, options);
    this.name = 'RunNotReadHere';
  }
}

const IF_AGAIN = 'If it happens again, do not approve it.';

/**
 * The first state's payout seeds, then every seed a believed change of the key carried. Refused when a change reuses a
 * first-state seed: two epochs paying from one seed would make their runs' payments one another's.
 */
export const seedsOfEveryEpoch = (
  first: NonNullable<StateBlinding['payoutSeeds']>,
  keys: KeysHeld
): NonNullable<StateBlinding['payoutSeeds']> => {
  const later = rotationSeedsOf(keys);
  const reused = later.find((s) => first.some((f) => String(f.seed).toLowerCase() === String(s.seed).toLowerCase()));
  if (reused !== undefined) {
    throw new RunNotReadHere(
      `The change of the company's key at epoch ${reused.epoch} carries a payout seed the company's first state ` +
        `already had, so no run of it is checked here. Tell the company's other signers. ${IF_AGAIN}`
    );
  }
  return [...first, ...later.map((s) => ({ epoch: s.epoch, seed: s.seed }))] as NonNullable<
    StateBlinding['payoutSeeds']
  >;
};

/**
 * The payout seeds and pay-record key from the state the founding seat signed, as the company's first anchor holds it
 * (`foundingRecordRefusalHere`), believed through any later change of seats.
 */
export async function signedStateHere(
  records: CompanyRecordsHere,
  accountId: string,
  viewingKey: KeysHeld
): Promise<{
  readonly seeds: NonNullable<StateBlinding['payoutSeeds']>;
  readonly payKey: string;
  readonly assetBlinding: string;
}> {
  const rec = await records.state(stateRecordId(FOUNDING_KEY_EPOCH));
  if (rec === null)
    throw new RunNotReadHere(CREATED_BEFORE_SIGNED_STATE.replace(/ Nothing was approved or sent\./u, ''));
  const refused = foundingRecordRefusalHere(await records.directory(FOUNDING_ASKED), rec, (key) =>
    foundingStateRefusal(rec, accountId, key)
  );
  if (refused !== null) {
    throw new RunNotReadHere(
      `This device does not believe the company state it was given (${refused}), so it cannot check ` +
        `what this proposal pays. Reload the page and try again. ${IF_AGAIN}`
    );
  }
  let blinding;
  try {
    ({ blinding } = openStateRecord(rec, keyOf(viewingKey, FOUNDING_KEY_EPOCH)));
  } catch (e) {
    throw new RunNotReadHere(
      `This device cannot open the company's state with the key it holds, so it cannot check what ` +
        `this proposal pays. Reload the page and try again. ${IF_AGAIN}`,
      { cause: e }
    );
  }
  const payKey = String(blinding.payRecordKey ?? '');
  if (!/^[0-9a-f]{64}$/u.test(payKey)) {
    throw new RunNotReadHere("The company's state carries no pay-record key, so no run of it can be checked here.");
  }
  return {
    seeds: seedsOfEveryEpoch(blinding.payoutSeeds ?? [], viewingKey),
    payKey,
    assetBlinding: blinding.assetBlinding
  };
}

/** A run of the company opened here with the key of the epoch it was sealed at, or refused by name. */
const openedHere = (sealed: SealedRun, viewingKey: KeysHeld, what: string): PayrollRun => {
  try {
    return openSealedRun(sealed, keysByPurpose(viewingKey).at(sealed.keyEpoch));
  } catch (e) {
    throw new RunNotReadHere(`This device cannot open ${what}. Reload the page and try again. ${IF_AGAIN}`, {
      cause: e
    });
  }
};

/**
 * Refuses a run unless a seat this device believes may file runs signed exactly these bytes for this company, and the
 * company's records hold them as its newest version.
 */
export async function refuseARunNoSeatFiled(
  records: Pick<CompanyRecordsHere, 'directory'>,
  accountId: string,
  sealed: SealedRun
): Promise<void> {
  const read = { store: 'run' as const, kind: 'run', id: sealed.id, digest: runEntry(accountId, sealed, 1).digest };
  const why =
    runFilingRefusal(accountId, sealed) ??
    judgeIn(await records.directory({ records: [read] }))(
      sealed.filedBy!.publicKey.toLowerCase() as Hex,
      'run',
      companyRecordKey('run', sealed.id),
      read,
      true,
      sealed.keyEpoch
    );
  if (why !== null) {
    throw new RunNotReadHere(
      `This device does not believe the company's record of this payroll run (${why}). Do not act on it. ` + IF_AGAIN
    );
  }
}

/** One of the company's runs, opened here by its id; refused when the company holds none by it or it is another company's. */
export async function openedRunHere(
  records: CompanyRecordsHere,
  accountId: string,
  runId: string,
  viewingKey: KeysHeld
): Promise<PayrollRun> {
  return (await keptRunHere(records, accountId, runId, viewingKey)).run;
}

/** The run as the company keeps it, sealed, and as this device opened it, once a believed seat is shown to have filed it. */
export async function keptRunHere(
  records: CompanyRecordsHere,
  accountId: string,
  runId: string,
  viewingKey: KeysHeld
): Promise<{ readonly sealed: SealedRun; readonly run: PayrollRun }> {
  const listed = await runsListedHere(records);
  const sealed = listed.find((r) => r.id === runId);
  if (sealed === undefined) refusedForItsKey(listed, runId, 'payroll run');
  if (sealed === undefined || sealed.accountId !== accountId) {
    throw new RunNotReadHere(
      `This company's records hold no payroll run by that name. Reload the page to see its runs.`
    );
  }
  await refuseARunNoSeatFiled(records, accountId, sealed);
  const run = openedHere(sealed, viewingKey, 'this payroll run');
  if (run.id !== runId || run.accountId !== accountId) {
    throw new RunNotReadHere(
      `The payroll run this company's records hold under that name was built for another run or another company. ${IF_AGAIN}`
    );
  }
  return { sealed, run };
}

/** The identity on chain of every proposal this device believes (`proposalRefusalHere`), by the company's name for it. */
export async function believedProposalIdsOnChainHere(
  records: CompanyRecordsHere,
  accountId: string
): Promise<ReadonlyMap<string, string>> {
  const judge = judgeIn(await records.directory(kindAsked('proposal')));
  const ids = new Map<string, string>();
  const readProposals = records.proposals;
  for (const p of readProposals === undefined
    ? []
    : await proposalsListedHere({ ...records, proposals: readProposals })) {
    if (p.accountId !== accountId || proposalRefusalHere(judge, accountId, p) !== null) continue;
    ids.set(p.id, p.chainId.toLowerCase());
  }
  return ids;
}

/**
 * Every run of the company this device believes and can open; any other is passed over, so a sum that must open a
 * commitment on the chain comes up short and is refused rather than believed.
 */
export async function believedRunsHere(
  records: CompanyRecordsHere,
  accountId: string,
  viewingKey: KeysHeld
): Promise<readonly PayrollRun[]> {
  const believed: PayrollRun[] = [];
  for (const sealed of await runsListedHere(records)) {
    if (sealed.accountId !== accountId) continue;
    try {
      await refuseARunNoSeatFiled(records, accountId, sealed);
      const run = openedHere(sealed, viewingKey, "one of the company's payroll runs");
      if (run.id === sealed.id && run.accountId === accountId) believed.push(run);
    } catch (e) {
      if (!(e instanceof RunNotReadHere)) throw e;
    }
  }
  return believed;
}

/**
 * The run a payroll proposal raised, with its leg and the run made here from it, by the company's name for the proposal.
 * Refused by name when no run of the company raised it or its state is not one this device believes.
 */
export async function runRebuiltHere(
  records: CompanyRecordsHere,
  accountId: string,
  proposalId: string,
  viewingKey: KeysHeld
): Promise<{ readonly run: PayrollRun; readonly leg: RunLeg; readonly made: RunMadeHere }> {
  const listed = await runsListedHere(records);
  const raisedIt = (r: SealedRun) => r.accountId === accountId && (r.proposalIds ?? []).includes(proposalId);
  const sealed = listed.find(raisedIt);
  const aside = sealed === undefined ? listed.setAside.find(raisedIt) : undefined;
  if (aside !== undefined) refusedForItsKey(listed, aside.id, 'payroll run');
  if (sealed === undefined) {
    throw new RunNotReadHere(
      'No payroll run of this company raised this proposal, so this device has nothing to check it ' +
        `against. ${IF_AGAIN}`
    );
  }
  await refuseARunNoSeatFiled(records, accountId, sealed);
  const run = openedHere(sealed, viewingKey, 'the payroll run this proposal raised');
  let leg = legsOfRun(run).find((l) => run.proposalIds[l] === proposalId);
  let retry:
    | {
        readonly originalIndices: readonly number[];
        readonly opensAt: bigint;
        readonly closesAt: bigint;
        readonly required?: bigint;
      }
    | undefined;
  if (leg === undefined) {
    for (const l of legsOfRun(run)) {
      const found = run.payout?.[l]?.retries?.find((r) => r.proposalId === proposalId);
      if (found !== undefined) {
        leg = l;
        retry = found;
        break;
      }
    }
  }
  const payout = leg === undefined ? undefined : run.payout?.[leg];
  if (leg === undefined || payout === undefined) {
    throw new RunNotReadHere(
      `The payroll run this proposal names does not say which of its payments it raised. ${IF_AGAIN}`
    );
  }
  if (payout.runId !== runIdForLeg(run, leg) || run.accountId !== accountId) {
    throw new RunNotReadHere(
      `The payroll run this proposal names was built for another run or another company. ${IF_AGAIN}`
    );
  }
  const state = await signedStateHere(records, accountId, viewingKey);
  const paid = legEmployees(run, leg);
  const window = retry ?? payout;
  const made: RunMadeHere = {
    kind: 'payroll',
    seeds: state.seeds,
    payKey: state.payKey,
    identity: { accountId, runId: payout.runId, epoch: payout.epoch },
    facts: [...payout.facts],
    records: payRecordsOf(run, paid),
    asset: assetOfLeg(leg),
    opensAt: String(window.opensAt),
    closesAt: String(window.closesAt),
    required: String(window.required ?? 0n),
    ...(retry === undefined ? {} : { retry: [...retry.originalIndices] })
  };
  return { run, leg, made: await checkedAgainstTheRecordsAndTheWallet(records, accountId, run, viewingKey, made) };
}

/** A run made here beside what it is checked against: what the company's records account for, and what the wallet read. */
export async function checkedAgainstTheRecordsAndTheWallet(
  records: CompanyRecordsHere,
  accountId: string,
  run: PayrollRun,
  viewingKey: KeysHeld,
  made: Omit<RunMadeHere, 'raising' | 'wallet'>,
  proposals?: readonly SealedProposal[]
): Promise<RunMadeHere> {
  return withWhatTheWalletRead(records, {
    ...made,
    raising: await whatTheRecordsAccountFor(records, accountId, run, viewingKey, proposals)
  });
}

/**
 * A run made here with what the person's own wallet read about its payments and the chain, asked `MOST_ENTRIES_ASKED`
 * entries at a time; every part must find the chain as the first did, or none is taken.
 */
export async function withWhatTheWalletRead(records: CompanyRecordsHere, made: RunMadeHere): Promise<RunMadeHere> {
  const own = paymentEntriesOf(made, records.payments.paidOnceOf);
  const known = made.raising === undefined ? [] : knownEntriesOf(made.raising, records.payments);
  const asked = [...new Set([...own, ...known])];
  const reads: AccountPaymentFacts[] = [];
  try {
    for (let at = 0; at < asked.length; at += MOST_ENTRIES_ASKED)
      reads.push(await records.payments.read(asked.slice(at, at + MOST_ENTRIES_ASKED)));
  } catch (e) {
    throw new RunNotReadHere(
      `Your wallet could not read from the network whether the people on this run were already paid ` +
        `(${messageOf(e)}). Try again in a minute.`,
      { cause: e }
    );
  }
  const first = reads[0];
  if (first === undefined) return made;
  const same = (r: AccountPaymentFacts): boolean =>
    r.payKeyCommitment === first.payKeyCommitment &&
    r.entries === first.entries &&
    r.openRounds.length === first.openRounds.length &&
    r.openRounds.every((x, i) => x === first.openRounds[i]);
  if (!reads.every(same)) {
    throw new RunNotReadHere(
      'The chain changed while your wallet was reading it, so what it read cannot be taken as one ' +
        'reading. Try again in a minute.'
    );
  }
  const wallet: WalletReadFacts = {
    payKeyCommitment: first.payKeyCommitment,
    asked,
    held: reads.flatMap((r) => [...r.held]),
    openRounds: [...first.openRounds],
    entries: first.entries
  };
  return { ...made, wallet };
}

/**
 * What the company's records account for on the chain for a raise of `run`: every proposal, leaf and payment nonce they
 * hold, and the one-offs this device reads, from records opened here and never the service's answer.
 */
async function whatTheRecordsAccountFor(
  records: CompanyRecordsHere,
  accountId: string,
  run: PayrollRun,
  viewingKey: KeysHeld,
  read?: readonly SealedProposal[]
): Promise<RaisingHere> {
  const readProposals = records.proposals;
  if (readProposals === undefined) {
    throw new RunNotReadHere(
      "This page cannot read the company's proposals, so it cannot raise a run. Reload the page to get " +
        'the current version.'
    );
  }
  const [proposals, runs, state, oneOffs] = await Promise.all([
    proposalsListedHere({ ...records, proposals: readProposals }, read),
    runsListedHere(records),
    signedStateHere(records, accountId, viewingKey),
    oneOffsHere(records, accountId)
  ]);
  const opened = runs
    .filter((r) => r.accountId === accountId)
    .map((r) => openedHere(r, viewingKey, "one of the company's payroll runs"));
  const legs = opened.flatMap((r) => Object.values(r.payout ?? {}));
  return {
    period: run.period,
    knownRounds: proposals.filter((p: SealedProposal) => p.accountId === accountId).map((p) => p.chainId.toLowerCase()),
    knownLeaves: legs.flatMap((l) => l.leaves.map((x) => x.toLowerCase())),
    knownNonces: legs.flatMap((l) =>
      (l.records ?? []).map((rec) => payRecordNonceOf(state.payKey as Hex, rec).toLowerCase())
    ),
    ...(oneOffs.believed.length === 0
      ? {}
      : {
          oneOffs: {
            leaves: oneOffs.believed.map((o) => o.tree.tree.leaves[0]!.toLowerCase()),
            nonces: oneOffs.believed.map((o) => o.secrets.nonce.toLowerCase())
          }
        }),
    ...(run.repeats === undefined
      ? {}
      : {
          confirmed: {
            of: [...run.repeats.of],
            ...(run.repeats.chainPayments === undefined ? {} : { chainPayments: run.repeats.chainPayments })
          }
        })
  };
}
