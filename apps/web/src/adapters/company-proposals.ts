import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import type { WalletIndexer } from 'midnight-identity/profile/unlock';
import type { CompanyKeys } from 'vaults-core/core/company-key.js';
import type {
  Account,
  PayrollRun,
  Proposal,
  ProposalStatus,
  SealedAccount,
  SealedProposal,
  SealedRun
} from 'vaults-core/core/types.js';
import { CompanyRecordRead } from 'vaults-web-shared/company-record-read.js';
import type { RoundOnChain } from 'vaults-web-shared/governed-call-builder.js';
import { type HeldForReading, keysByPurpose } from 'vaults-web-shared/keys-by-purpose.js';
import { oneOffHere } from 'vaults-web-shared/one-off-here.js';
import type { OneOffHere } from 'vaults-web-shared/proposal-asks-here.js';
import { seatsTakenAsked } from 'vaults-web-shared/seat-not-read-on-the-chain.js';
import type { DirectoryRead } from 'vaults-web-shared/vault-page-doors.js';

import { FAULT, Fault } from '../faults.js';
import {
  PAID_STATE,
  type PaidState,
  type ProposalRow,
  type RunLeg,
  type RunLegRetry,
  type RunRow,
  SERVICE,
  UNREADABLE
} from './company-rows.js';
import { filingJudgeFor, type PageView, rosterReadsIn, storeReachIn, walletIndexerIn } from './filing-judge.js';
import { type ClosingRead, type ProposalStanding, shownStatus, statusOnChain } from './proposal-standing-on-chain.js';
import { alone, READ, type Read } from './reads.js';
import { runRow, unreadRunRow } from './records-as-rows.js';
import { openProposal } from './runs-and-proposals-opened.js';
import { theVaultBuilder } from './vault-builder.js';

/*
 * A company's proposals and runs as the chain holds them: read by this device's own vault worker at the wallet's indexer,
 * and believed here. What cannot be believed or read is listed as unread, never as paid or unpaid.
 */

/** Whose proposals and payments are read on the chain, and the indexer they are read at: the one the person's own wallet named, or null when it named none. */
export interface ChainReadAt {
  readonly company: string;
  readonly indexer: () => Promise<WalletIndexer | null>;
}

/** The chain as a member's page reads it for the company of `view`: at the indexer the wallet named when the view asked it who holds the company. */
export const chainReadIn = (view: PageView): ChainReadAt => ({
  company: view.company,
  indexer: () => walletIndexerIn(view)
});

/**
 * How much of some payments the chain shows paid, from the answer to `paidLeaves`; undefined when a leaf is not answered
 * for. `none` is only "not seen in the newest state the indexer holds".
 */
function paidStateOf(
  leaves: readonly string[] | undefined,
  paid: Readonly<Record<string, boolean>>
): PaidState | undefined {
  if (leaves === undefined || leaves.length === 0 || leaves.some((l) => typeof paid[l] !== 'boolean')) return undefined;
  const seen = leaves.filter((l) => paid[l] === true).length;
  return seen === leaves.length ? PAID_STATE.all : seen === 0 ? PAID_STATE.none : PAID_STATE.some;
}

const allOf = (states: readonly (PaidState | undefined)[]): PaidState | undefined => {
  if (states.length === 0 || states.some((x) => x === undefined)) return undefined;
  return states.every((x) => x === PAID_STATE.all)
    ? PAID_STATE.all
    : states.every((x) => x === PAID_STATE.none)
      ? PAID_STATE.none
      : PAID_STATE.some;
};

/** The runs with what the chain shows paid of each leg, retry and run, from the answer to `paidLeaves`. Nothing a run's record or the service says of it is used. */
function runsPaidOnChain(runs: readonly RunRow[], paid: Readonly<Record<string, boolean>>): RunRow[] {
  return runs.map((run) => {
    const legs = run.legs.map((leg): RunLeg => {
      const retries = leg.retries?.map((r): RunLegRetry => ({ ...r, paidOnChain: paidStateOf(r.leaves, paid) }));
      const paidOnChain = paidStateOf(leg.leaves, paid);
      const unpaid =
        paidOnChain === undefined ? undefined : (leg.leaves ?? []).flatMap((l, i) => (paid[l] === true ? [] : [i]));
      return {
        ...leg,
        ...(retries === undefined ? {} : { retries }),
        paidOnChain,
        ...(unpaid === undefined ? {} : { unpaid })
      };
    });
    return { ...run, legs, paidOnChain: allOf(legs.map((l) => l.paidOnChain)) };
  });
}

/**
 * Which of a company's payments the chain shows paid, asked of this device's own worker. When it cannot be read, the runs
 * come back unread, never as unpaid and never as paid.
 */
export async function runsPaidFromTheChain(
  at: ChainReadAt,
  sealed: Pick<SealedAccount, 'companyLabel' | 'contractAddress'>,
  runs: readonly RunRow[]
): Promise<RunRow[]> {
  const label = sealed.companyLabel ?? null;
  const address = sealed.contractAddress ?? null;
  const leaves = [
    ...new Set(
      runs.flatMap((r) =>
        r.legs.flatMap((l) => [...(l.leaves ?? []), ...(l.retries ?? []).flatMap((x) => x.leaves ?? [])])
      )
    )
  ];
  if (label === null || address === null || leaves.length === 0) return [...runs];
  try {
    const indexer = await at.indexer();
    if (indexer === null) return [...runs];
    return runsPaidOnChain(runs, await (await theVaultBuilder()).paidLeaves({ account: address, indexer, leaves }));
  } catch {
    return [...runs];
  }
}

/**
 * Whether the chain shows each approved one-off paid, by the payment leaf the worker built from its record (`leaves`, by
 * proposal). A leaf not answered for, or a read that fails, leaves the row without `paidOnChain`.
 */
export async function oneOffsPaidFromTheChain(
  at: ChainReadAt,
  sealed: Pick<SealedAccount, 'companyLabel' | 'contractAddress'>,
  rows: readonly ProposalRow[],
  leaves: ReadonlyMap<string, string>
): Promise<ProposalRow[]> {
  const label = sealed.companyLabel ?? null;
  const address = sealed.contractAddress ?? null;
  if (label === null || address === null || leaves.size === 0) return [...rows];
  try {
    const indexer = await at.indexer();
    if (indexer === null) return [...rows];
    const paid = await (
      await theVaultBuilder()
    ).paidLeaves({ account: address, indexer, leaves: [...new Set(leaves.values())] });
    return rows.map((r) => {
      const leaf = leaves.get(r.id);
      const shown = leaf === undefined ? undefined : paid[leaf];
      return typeof shown === 'boolean' ? { ...r, paidOnChain: shown } : r;
    });
  } catch {
    return [...rows];
  }
}

/** A run this device does not believe or cannot open, or was not given: its month only where a seat signed it. */
interface RunUnread {
  readonly id: string;
  readonly period: string | null;
}

/** The company's runs this device believes and opened, and every other one its records name or the service gave. */
export interface RunsHere {
  readonly opened: readonly PayrollRun[];
  readonly unread: readonly RunUnread[];
}

/**
 * The company's runs as its records name them and its seats filed them: each believed whole, then opened. One the service
 * left out, serves otherwise or this device cannot open is listed as unread. @throws when the records cannot be read.
 */
export async function runsHere(
  company: string,
  served: readonly SealedRun[],
  directory: DirectoryRead | null,
  readWith: HeldForReading
): Promise<RunsHere> {
  if (directory === null) throw new Fault(FAULT.noAccountToReadRunsFrom);
  const [{ refuseARunNoSeatFiled }, { kindAsked, namedHere }, { openSealedRun }, { RUN_ID }] = await Promise.all([
    import('vaults-web-shared/run-rebuilt-here.js'),
    import('vaults-web-shared/vault-page-doors.js'),
    import('vaults-core/core/run-legs.js'),
    import('vaults-core/core/run-filing.js')
  ]);
  /* Every run's record is proven in this one read of the kind, and each run's filer is judged against it. */
  const ofTheKind = await directory(kindAsked(SERVICE.runKind));
  const named = new Set(namedHere(ofTheKind, SERVICE.runKind, SERVICE.runKind));
  const opened = new Map<string, PayrollRun>();
  /* One that carries no run's name has no page to open, so however many there are they are one row with no name. */
  const nameOf = (id: string): string => (RUN_ID.test(id) ? id : '');
  const unread = new Map<string, RunUnread>([...named].map((id) => [nameOf(id), { id: nameOf(id), period: null }]));
  for (const rec of served) {
    if (opened.has(rec.id)) continue;
    const id = nameOf(rec.id);
    if (!unread.has(id)) unread.set(id, { id, period: null });
    if (id === '' || !named.has(id)) continue;
    try {
      await refuseARunNoSeatFiled({ directory: async () => ofTheKind }, company, rec);
      unread.set(id, { id, period: rec.period });
      const run = openSealedRun(rec, keysByPurpose(readWith).at(rec.keyEpoch));
      /* What is sealed inside may not name another run or company than the seat signed for. */
      if (run.id !== id || run.accountId !== company || run.period !== rec.period) continue;
      opened.set(id, run);
      unread.delete(id);
    } catch {
      /* Not believed, or not opened with the keys held here: it stays listed as unread. */
    }
  }
  return { opened: [...opened.values()], unread: [...unread.values()] };
}

/** The runs as rows for a screen: those not read first, for a person to see before they act, then the newest month first. */
export const runRowsOf = ({ opened, unread }: RunsHere): RunRow[] => [
  ...unread.map(({ id, period }) => unreadRunRow(id, period)).sort((a, b) => a.id.localeCompare(b.id)),
  ...opened.map((r) => runRow(r)).sort((a, b) => b.period.localeCompare(a.period))
];

/** A proposal listed by its id alone: this device does not believe it, or cannot open it, so nothing is read from it. */
const unreadableRow = (id: string, raisedAt: string): ProposalRow => ({
  id,
  kind: UNREADABLE,
  status: UNREADABLE,
  raisedBy: null,
  raiserNotBelieved: null,
  approvals: 0,
  needed: null,
  raisedAt,
  pays: null
});

/** A proposal opened and believed on this device, with where the chain holds it. */
interface ProposalHere {
  readonly rec: SealedProposal;
  readonly opened: Proposal;
  readonly status: ProposalStatus;
  readonly approvals: number;
}

/**
 * The company's proposals as the chain holds them: each one the records name, believed and opened here, is a row, and every
 * other is listed as unreadable by its id. Refused whole when the chain or the records cannot be read.
 */
export async function proposalsHere(
  at: ChainReadAt,
  sealed: Pick<SealedAccount, 'companyLabel' | 'contractAddress'>,
  served: readonly SealedProposal[],
  directory: DirectoryRead | null,
  readWith: Parameters<typeof openProposal>[1]
): Promise<{
  readonly believed: readonly (ProposalHere & { readonly standing: ProposalStanding })[];
  readonly unreadable: readonly ProposalRow[];
}> {
  const label = readCompanyLabel(sealed.companyLabel);
  const address = readAccountAddress(sealed.contractAddress);
  if (label === null || address === null || directory === null) throw new Fault(FAULT.noAccountToReadProposalsFrom);
  const indexer = await at.indexer();
  if (indexer === null) throw new Fault(FAULT.noIndexerToReadProposalsAt);
  const [
    builder,
    { proposalsListedHere, closedAs, statusOfAClose },
    { believedFilerHere },
    { kindAsked, namedHere },
    { recordKeyOf }
  ] = await Promise.all([
    theVaultBuilder(),
    import('vaults-web-shared/run-rebuilt-here.js'),
    import('vaults-web-shared/round-opened-here.js'),
    import('vaults-web-shared/vault-page-doors.js'),
    import('vaults-core/midnight/record-manifest.js')
  ]);
  /* Every proposal's record is proven in this one read of the kind, and each proposal's filer is judged against it. */
  const ofTheKind = await directory(kindAsked(SERVICE.proposalKind));
  const named = new Set(namedHere(ofTheKind, SERVICE.proposalKind, SERVICE.proposalKind));
  const given = new Set(served.map((p) => p.id));
  /* Each proposal the company's records name and the service did not give: listed unreadable, and the rest still read. */
  const withheld = [...named].filter((id) => !given.has(id));
  const withheldKeys = new Set(
    withheld.map((id) => recordKeyOf({ store: SERVICE.proposalKind, kind: SERVICE.proposalKind, id }))
  );
  const withoutWithheld: DirectoryRead =
    withheld.length === 0
      ? directory
      : async (asked) => {
          const here = await directory(asked);
          return {
            ...here,
            records: {
              ...here.records,
              history: new Map([...here.records.history].filter(([key]) => !withheldKeys.has(key))),
              notYetAnchored: here.records.notYetAnchored.filter((e) => !withheldKeys.has(recordKeyOf(e)))
            }
          };
        };
  let onChain: Readonly<Record<string, RoundOnChain>> = {};
  const listed = await proposalsListedHere({
    directory: withoutWithheld,
    roundsOnChain: async (chainIds) => {
      onChain = await builder.roundsOnChain({ account: address, indexer, chainIds });
      return onChain;
    },
    proposals: async () => served
  });
  const unreadable: ProposalRow[] = [
    ...withheld.map((id) => unreadableRow(id, '')),
    ...[...listed.setAside].map((rec) => unreadableRow(rec.id, rec.createdAt))
  ];
  const believed: (ProposalHere & { readonly standing: ProposalStanding })[] = [];
  const taken = new Set<string>();
  for (const rec of listed) {
    /* One given twice is one payment, never two. */
    if (taken.has(rec.id)) continue;
    if (!named.has(rec.id)) {
      unreadable.push(unreadableRow(rec.id, rec.createdAt));
      continue;
    }
    let opened: Proposal;
    let filer: string | null;
    try {
      filer = await believedFilerHere({ directory: async () => ofTheKind }, at.company, rec);
      opened = openProposal(rec, readWith);
    } catch {
      unreadable.push(unreadableRow(rec.id, rec.createdAt));
      continue;
    }
    const r = onChain[rec.chainId.toLowerCase()];
    /* Where it stands and its count are the chain's round, read above; nothing of either is taken from the service's list. */
    const closing: ClosingRead = { closedAs, statusOfAClose };
    const status = statusOnChain(rec.status, r, closing);
    const standing: ProposalStanding = {
      status,
      shown: shownStatus(status, r, closing),
      approvals: r?.approvals ?? 0,
      needed: r?.needed ?? null,
      raisedAt: rec.raisedAt ?? rec.createdAt,
      filer,
      raised: r !== undefined && r.held !== 'never',
      outrun: r !== undefined && r.held !== 'closed' && r.outrun === true
    };
    taken.add(rec.id);
    believed.push({ rec, opened, status: standing.status, approvals: standing.approvals, standing });
  }
  return { believed, unreadable: unreadable.filter((row) => !taken.has(row.id)) };
}

/**
 * The seat each add-signer proposal took, as the chain says, read once for the page: only identities of thirty-two bytes
 * are asked about, since any other would fail the one read for the rest. A seat not read is never shown as not taken.
 */
export const seatsTakenOnChain = async (
  view: PageView,
  sealed: Pick<SealedAccount, 'companyLabel' | 'contractAddress'>,
  served: readonly { readonly rec: SealedProposal; readonly opened: Proposal }[]
): Promise<Read<Readonly<Record<string, string | null>>>> => {
  const ids = [
    ...new Set(
      served
        .filter(({ opened }) => opened.kind === 'add-signer')
        .flatMap(({ rec }) => (typeof rec.chainId === 'string' ? [rec.chainId.toLowerCase()] : []))
        .filter((id) => /^[0-9a-f]{64}$/u.test(id))
    )
  ];
  if (ids.length === 0) return { of: READ.read, value: {} };
  const company = readCompanyLabel(sealed.companyLabel);
  const account = readAccountAddress(sealed.contractAddress);
  if (company === null || account === null) return { of: READ.unreadable };
  const { invitedSeats } = rosterReadsIn(view, { company, account });
  return alone(() => seatsTakenAsked(invitedSeats, ids));
};

/**
 * The one-off payment named `id`, as this device believes its record: fetched by its name alone, judged against the
 * company's records and opened with the company's key here; null when it is not given, not believed or does not open.
 */
export async function oneOffHereFor(
  view: PageView,
  sealed: Pick<SealedAccount, 'companyLabel' | 'contractAddress'>,
  account: Account,
  viewingKey: CompanyKeys,
  directory: DirectoryRead | null,
  id: string
): Promise<OneOffHere | null> {
  const label = readCompanyLabel(sealed.companyLabel);
  const address = readAccountAddress(sealed.contractAddress);
  if (label === null || address === null || directory === null) return null;
  try {
    const store = new CompanyRecordRead(
      view.company,
      storeReachIn(view),
      filingJudgeFor(view, label, address, viewingKey, async () => account)
    );
    /* Opened in the page's vault worker, where the payee's address is decoded: the page itself loads no address decoder. */
    const { openOneOff } = await theVaultBuilder();
    if (openOneOff === undefined) return null;
    const read = await oneOffHere(
      {
        accountId: view.company,
        directory,
        records: { at: (kind, at, version) => store.at(kind, at, version) },
        keys: viewingKey,
        open: openOneOff
      },
      id
    );
    return read.state === 'read' ? read : null;
  } catch {
    return null;
  }
}
