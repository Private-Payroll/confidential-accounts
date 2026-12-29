/* A company's runs and proposals, read by a reader, who holds no company key and no seat: every record is opened with the
 * purpose keys the wallet released on this visit. One they do not open is unread, and a kind not in the access is said so. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { reviveBigints } from 'vaults-core/core/crypto.js';
import { openRoster } from 'vaults-core/core/roster-record.js';
import type { PayrollRun, SealedAccount, SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { accountOnPage, indexerOnPage } from 'vaults-web-shared/company-view-on-page.js';
import { purposeKeysAt, type PurposeWrapsHeld } from 'vaults-web-shared/purpose-wraps.js';
import { NotOnTheService } from 'vaults-web-shared/service-transport.js';

import { type ChainReadAt, proposalsHere, runRowsOf, runsHere, runsPaidFromTheChain } from './company-proposals.js';
import { proposalRow, rowsOf } from './company-records.js';
import { type ProposalRow, type RunRow, type SignerRow } from './company-rows.js';
import { sealedAccountOf } from './filing-judge.js';
import { readerDirectoryIn, type ReaderView, readThroughAReaderView } from './reader-judge.js';
import { READ, type Read } from './reads.js';
import { LIST } from './view-asks.js';

/** The company a reader opens: its id on the service and the label and contract address its link named. */
export interface ReaderLink {
  readonly id: string;
  readonly label: CompanyLabel;
  readonly account: AccountAddress;
}

/** A read that may also be one the reader's access does not include. */
/** A read the service answered as not found: outside this reader's access. Compared by the code. */
export const NOT_IN_ACCESS = 'not-in-access';
type ReaderRead<T> = Read<T> | { readonly of: typeof NOT_IN_ACCESS };

export const READER_OF = { open: 'open', refused: 'refused' } as const;
export const READER_REFUSED = { notTheCompanys: 'not-the-companys', unreached: 'unreached' } as const;

export type ReaderCompany =
  | {
      readonly of: typeof READER_OF.open;
      readonly id: string;
      readonly label: CompanyLabel;
      readonly runs: ReaderRead<readonly RunRow[]>;
      readonly proposals: ReaderRead<readonly ProposalRow[]>;
    }
  | { readonly of: typeof READER_OF.refused; readonly why: (typeof READER_REFUSED)[keyof typeof READER_REFUSED] };

type SealedWithRoster = SealedAccount & { readonly roster?: SealedCompanyRecord | null };
type Signers = readonly (SignerRow & { readonly signingPublicKey?: string })[];

/** One of the company's lists as the reader's view read it, with its whole numbers read back as whole numbers. */
const listed = async (view: ReaderView, kind: typeof LIST.runs | typeof LIST.proposals): Promise<unknown> =>
  reviveBigints(await view.list(kind));

/** One read on its own: a failure is handed on as unreadable, and a "not found" as outside this reader's access. */
async function readerRead<T>(read: () => Promise<T>): Promise<ReaderRead<T>> {
  try {
    return { of: READ.read, value: await read() };
  } catch (e) {
    return e instanceof NotOnTheService ? { of: NOT_IN_ACCESS } : { of: READ.unreadable };
  }
}

/** The company's signers as its roster names them, opened with the roster key this reader was released; none when it does not open. */
function signersOf(held: PurposeWrapsHeld, sealed: SealedWithRoster): Signers {
  const roster = sealed.roster ?? null;
  if (roster === null || roster.company !== held.accountId) return [];
  try {
    return openRoster(roster, purposeKeysAt(held, roster.keyEpoch)).signers.map((s) => ({
      id: s.id,
      name: s.name,
      signingPublicKey: s.signingPublicKey
    }));
  } catch {
    /* A roster that does not open with this reader's keys names nobody: the rows then name no raiser, and nothing else is lost. */
    return [];
  }
}

/** The chain as a reader's page reads it for the company of `view`: at the indexer the reader's own wallet named when the view asked it who holds the company. */
const chainAt = (view: ReaderView): ChainReadAt => ({ company: view.company, indexer: () => indexerOnPage(view) });

/** The proposals, as the chain holds them and as the roster's signers filed them, each opened with the proposals key of its epoch. */
async function readReaderProposals(
  held: PurposeWrapsHeld,
  view: ReaderView,
  sealed: SealedWithRoster,
  runs: readonly PayrollRun[],
  directory: ReturnType<typeof readerDirectoryIn>
): Promise<readonly ProposalRow[]> {
  const served = rowsOf<SealedProposal>(await listed(view, LIST.proposals));
  const here = await proposalsHere(chainAt(view), sealed, served, directory, held);
  const signers = signersOf(held, sealed);
  return [...here.believed.map((p) => proposalRow(p.opened, p.standing, signers, runs)), ...here.unreadable];
}

/** Reads the company a reader's link names, refusing a link whose label or address is not the one the service holds for that company. */
export const readReaderCompany = (held: PurposeWrapsHeld, link: ReaderLink): Promise<ReaderCompany> =>
  readThroughAReaderView(link, held, (view) => readThrough(held, link, view));

/** The company as one opening of the reader's page reads it through `view`. */
async function readThrough(held: PurposeWrapsHeld, link: ReaderLink, view: ReaderView): Promise<ReaderCompany> {
  let sealed: SealedWithRoster;
  try {
    sealed = sealedAccountOf(reviveBigints(await accountOnPage(view)));
  } catch {
    return { of: READER_OF.refused, why: READER_REFUSED.unreached };
  }
  if (
    held.accountId !== link.id ||
    sealed.companyLabel !== link.label ||
    sealed.contractAddress?.toLowerCase() !== link.account.toLowerCase()
  ) {
    return { of: READER_OF.refused, why: READER_REFUSED.notTheCompanys };
  }
  const directory = readerDirectoryIn(view, link, held);
  const opened = await readerRead(async () =>
    runsHere(view.company, rowsOf<SealedRun>(await listed(view, LIST.runs)), directory, held)
  );
  const runs: ReaderRead<readonly RunRow[]> =
    opened.of !== READ.read
      ? opened
      : await readerRead(() => runsPaidFromTheChain(chainAt(view), sealed, runRowsOf(opened.value)));
  const proposals = await readerRead(() =>
    readReaderProposals(held, view, sealed, opened.of === READ.read ? opened.value.opened : [], directory)
  );
  return { of: READER_OF.open, id: link.id, label: link.label, runs, proposals };
}
