/** A payroll proposal's run, read on this device from the company's own records so it can be made again before approval. */
import type { AccountPaymentFacts } from 'midnight-identity/profile/records-key';
import type { AssetRegistry } from 'vaults-core/core/assets.js';
import { keyOf, type KeysHeld, payKeysHeld } from 'vaults-core/core/company-key.js';
import { fromHex, type Hex, toHex } from 'vaults-core/core/crypto.js';
import {
  CREATED_BEFORE_SIGNED_STATE,
  FOUNDING_KEY_EPOCH,
  foundingStateRefusal,
  openStateRecord,
  stateRecordId
} from 'vaults-core/core/founding-state.js';
import { RefusedBecause } from 'vaults-core/core/refused-because.js';
import { runFilingRefusal } from 'vaults-core/core/run-filing.js';
import {
  assetOfLeg,
  legEmployees,
  legsOfRun,
  openSealedRun,
  payRecordsOf,
  runIdForLeg
} from 'vaults-core/core/run-legs.js';
import type { Account, PayrollRun, RunLeg, RunPayout, SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import {
  payKeyAmong,
  payKeyEpochsRead,
  payKeyHeldAt,
  type PayKeyLinks,
  PayKeyNotOnTheChain,
  payKeysWalkedBack
} from 'vaults-core/midnight/pay-key-epochs.js';
import { type OwnPayKeyOpener, payKeysFromOwnWrap } from 'vaults-core/midnight/pay-key-wraps.js';
import { runEntry } from 'vaults-core/midnight/record-manifest.js';
import { type PayRecord, payRecordNonceOf } from 'vaults-core/midnight/run-keys.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { companyRecordKey } from 'vaults-core/midnight/seat-directory.js';

import { FOUNDING_ASKED, foundingRecordRefusalHere } from './founding-seat-here.js';
import type { RoundOnChain } from './governed-call-builder.js';
import { keysByPurpose } from './keys-by-purpose.js';
import { type OneOffsHere, oneOffsHere } from './one-off-here.js';
import { type OwnRunsEntered, runsListedEntering, type RunsRead } from './own-run-unentered.js';
import { payKeyMadeWith } from './pay-key-made-with.js';
import { knownEntriesOf, paymentEntriesOf } from './payment-entries.js';
import { paymentsReadFor } from './payments-read-here.js';
import type { RoundIdentity } from './payroll-rounds-here.js';
import type { PeopleHere } from './people-on-device.js';
import { proposalRefusalHere } from './proposal-believed-here.js';
import { standingOnChainHere } from './proposal-standing-here.js';
import type { SpendingPoliciesHere } from './spending-policy-read-here.js';
import type { CheckedHeads } from './tree-kept-here.js';
import {
  type DirectoryRead,
  judgeIn,
  kindAsked,
  type Listed,
  listedHere,
  refusedForItsKey,
  withLeftOut
} from './vault-page-doors.js';
import type { VendorsHere } from './vendors-on-device.js';
import type { RaisingHere, RunMadeHere, WalletReadFacts } from './what-this-device-made.js';

export { type ClosedAs, closedAs, standingOnChainHere, statusOfAClose } from './proposal-standing-here.js';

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
  /** What this seat enters again a run it raised with, when its entry was lost; a page has no seat key and is given none. */
  readonly ownRuns?: OwnRunsEntered;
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
    /** Every read within one step answers from one chain read, so the parts of a long ask agree on the chain's facts. */
    readonly read: (entries: readonly string[]) => Promise<AccountPaymentFacts>;
    /** Opens a pay key sealed to this seat on the chain; only the seat's wallet can, so a page is given none. */
    readonly ownPayKey?: OwnPayKeyOpener;
    /** The account's pay-key circuits, where the contract is loaded; a page's refuse, and nothing it does reads them. */
    readonly payKeyCircuits: PayKeyLinks & { readonly assetBlindingOf: (firstPayKey: Uint8Array) => Uint8Array };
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
export function runsListedHere(records: RunsRead): Promise<Listed<SealedRun>> {
  const { proposals, roundsOnChain, directory } = records;
  return runsListedEntering(
    records,
    proposals === undefined ? undefined : () => proposalsListedHere({ proposals, roundsOnChain, directory })
  );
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

/** Why this device could not read a run from the company's records. Nothing is built without it. */
export class RunNotReadHere extends RefusedBecause {
  constructor(why: string, options?: { cause?: unknown }) {
    super(why, 'Nothing was built or sent.', options);
    this.name = 'RunNotReadHere';
  }
}

const IF_AGAIN = 'If it happens again, do not approve it.';

/**
 * The first pay key and the asset blinding from the state the founding seat signed, as the company's first anchor holds
 * it (`foundingRecordRefusalHere`), believed through any later change of seats.
 */
export async function signedStateHere(
  records: Pick<CompanyRecordsHere, 'state' | 'directory'>,
  accountId: string,
  viewingKey: KeysHeld
): Promise<{
  readonly payKey: string;
  readonly assetBlinding: string;
}> {
  const rec = await records.state(stateRecordId(FOUNDING_KEY_EPOCH));
  if (rec === null) throw new RunNotReadHere(CREATED_BEFORE_SIGNED_STATE);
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
  return { payKey, assetBlinding: blinding.assetBlinding };
}

/** The company's pay keys as this device holds them, and the asset blinding its first one makes. */
export interface PayKeysHere {
  /** Every chain epoch's pay key, at its epoch's place, each checked against the chain. */
  readonly payKeys: readonly Hex[];
  readonly assetBlinding: string;
}

const chainFactsHere = async (records: Pick<CompanyRecordsHere, 'payments'>): Promise<AccountPaymentFacts> => {
  let read: AccountPaymentFacts;
  try {
    read = await records.payments.read([]);
  } catch (e) {
    throw new RunNotReadHere(
      `Your wallet could not read the company's pay keys from the network (${messageOf(e)}). Try again in a minute.`,
      { cause: e }
    );
  }
  if (read.payKeyCommitments.length === 0)
    throw new RunNotReadHere('The chain holds no pay key of the company, so no run of it can be checked here.');
  return read;
};

/** Every pay key walked back from the newest this device holds as a copy, or, while the chain holds one key, the founding record's. */
async function payKeysFromHeldCopies(
  records: Pick<CompanyRecordsHere, 'state' | 'directory' | 'payments'>,
  accountId: string,
  viewingKey: KeysHeld,
  read: AccountPaymentFacts
): Promise<readonly Hex[]> {
  const newest = read.payKeyCommitments.length - 1;
  const fields = { payKeyEpochs: payKeyEpochsRead(read.payKeyCommitments, read.payKeyLinks) };
  const key =
    payKeyAmong(fields, records.payments.payKeyCircuits, newest, payKeysHeld(viewingKey)) ??
    (newest === 0 ? ((await signedStateHere(records, accountId, viewingKey)).payKey as Hex) : null);
  if (key === null)
    throw new RunNotReadHere(
      "This device does not hold the company's newest pay key, so it cannot check this run. A signer who holds it " +
        'will share it with you next time they use their wallet.'
    );
  return payKeysWalkedBack(fields, records.payments.payKeyCircuits, { epoch: newest, key });
}

/**
 * Every pay key of the company, walked back through the chain's links from the newest this seat holds: from its own wrap
 * on the chain, else its copy in a change of the key, else, while the chain holds one key, the founding record.
 */
export async function payKeysHere(
  records: Pick<CompanyRecordsHere, 'payments' | 'state' | 'directory'>,
  accountId: string,
  viewingKey: KeysHeld
): Promise<PayKeysHere> {
  const read = await chainFactsHere(records);
  const open = records.payments.ownPayKey;
  let payKeys: readonly Hex[];
  try {
    const own = open === undefined ? [] : await payKeysFromOwnWrap(read, open, records.payments.payKeyCircuits);
    payKeys = own.length > 0 ? own : await payKeysFromHeldCopies(records, accountId, viewingKey, read);
  } catch (e) {
    if (!(e instanceof PayKeyNotOnTheChain)) throw e;
    throw new RunNotReadHere(`This device cannot check a run: ${e.message} ${IF_AGAIN}`, { cause: e });
  }
  const assetBlinding = toHex(records.payments.payKeyCircuits.assetBlindingOf(fromHex(payKeys[0]!)));
  return { payKeys, assetBlinding };
}

/**
 * The company's first pay key and the asset blinding it makes: off the chain where this device opens its seat's wrap,
 * else from the founding record (a page, which holds no seat's sealing secret).
 */
export async function firstPayKeyHere(
  records: Pick<CompanyRecordsHere, 'payments' | 'state' | 'directory'>,
  accountId: string,
  viewingKey: KeysHeld
): Promise<{ readonly payKey: string; readonly assetBlinding: string }> {
  if (records.payments.ownPayKey === undefined) return signedStateHere(records, accountId, viewingKey);
  const { payKeys, assetBlinding } = await payKeysHere(records, accountId, viewingKey);
  return { payKey: payKeys[0]!, assetBlinding };
}

/** The company's asset blinding, as `firstPayKeyHere` reads it. */
export const assetBlindingHere = async (
  records: Pick<CompanyRecordsHere, 'payments' | 'state' | 'directory'>,
  accountId: string,
  viewingKey: KeysHeld
): Promise<string> => (await firstPayKeyHere(records, accountId, viewingKey)).assetBlinding;

/** The pay key of chain epoch `epoch` among `payKeys`, refused by name when this device holds none. */
export const payKeyAt = (payKeys: readonly (Hex | null)[], epoch: number): Hex => {
  try {
    return payKeyHeldAt(payKeys, epoch);
  } catch (e) {
    if (!(e instanceof PayKeyNotOnTheChain)) throw e;
    throw new RunNotReadHere(
      "This device does not hold the company's pay key this run is under, so it cannot check it.",
      { cause: e }
    );
  }
};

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
        readonly payKeyEpoch: number;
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
  const paid = legEmployees(run, leg);
  const window = retry ?? payout;
  const { payKeys } = await payKeysHere(records, accountId, viewingKey);
  const made: RunMadeHere = {
    kind: 'payroll',
    payKeys,
    identity: { accountId, runId: payout.runId, payKeyEpoch: payout.payKeyEpoch },
    facts: [...payout.facts],
    records: payRecordsOf(run, paid),
    asset: assetOfLeg(leg),
    opensAt: String(window.opensAt),
    closesAt: String(window.closesAt),
    required: String(window.required ?? 0n),
    ...(retry === undefined ? {} : { retry: [...retry.originalIndices], retryPayKeyEpoch: retry.payKeyEpoch })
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
    raising: await whatTheRecordsAccountFor(records, accountId, viewingKey, { run, payKeys: made.payKeys }, proposals)
  });
}

/** A run made here with what the person's own wallet read about its payments and the chain (`paymentsReadFor`). */
export async function withWhatTheWalletRead(records: CompanyRecordsHere, made: RunMadeHere): Promise<RunMadeHere> {
  const own = paymentEntriesOf(made, records.payments.paidOnceOf);
  const known = made.raising === undefined ? [] : knownEntriesOf(made.raising, records.payments);
  const asked = [...new Set([...own, ...known])];
  let read: AccountPaymentFacts | null;
  try {
    read = await paymentsReadFor(records.payments, asked);
  } catch (e) {
    throw new RunNotReadHere(
      `Your wallet could not read from the network whether the people on this run were already paid ` +
        `(${messageOf(e)}). Try again in a minute.`,
      { cause: e }
    );
  }
  if (read === null) return made;
  const wallet: WalletReadFacts = {
    payKeyCommitments: [...read.payKeyCommitments],
    asked,
    held: [...read.held],
    heldBefore: [...read.heldBefore],
    openRounds: [...read.openRounds],
    entries: read.entries
  };
  return { ...made, wallet };
}

const legNoncesOf = (leg: RunPayout, payKeys: readonly (string | null)[]): string[] => {
  const records = leg.records ?? [];
  const under = (epoch: number, rec: PayRecord): string =>
    payRecordNonceOf(payKeyMadeWith({ payKeys }, epoch), rec).toLowerCase();
  return [
    ...records.map((rec) => under(leg.payKeyEpoch, rec)),
    ...(leg.retries ?? []).flatMap((r) =>
      r.originalIndices.flatMap((i) => (records[i] === undefined ? [] : [under(r.payKeyEpoch, records[i])]))
    )
  ];
};

/**
 * What the company's records account for on the chain for a raise of `run`: every proposal, leaf and payment nonce they
 * hold, and the one-offs this device reads, from records opened here and never the service's answer.
 */
async function whatTheRecordsAccountFor(
  records: CompanyRecordsHere,
  accountId: string,
  viewingKey: KeysHeld,
  { run, payKeys }: { readonly run: PayrollRun; readonly payKeys: readonly (string | null)[] },
  read?: readonly SealedProposal[]
): Promise<RaisingHere> {
  const readProposals = records.proposals;
  if (readProposals === undefined) {
    throw new RunNotReadHere(
      "This page cannot read the company's proposals, so it cannot raise a run. Reload the page to get " +
        'the current version.'
    );
  }
  const [proposals, runs, oneOffs] = await Promise.all([
    proposalsListedHere({ ...records, proposals: readProposals }, read),
    runsListedHere(records),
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
    knownNonces: legs.flatMap((l) => legNoncesOf(l, payKeys)),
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
