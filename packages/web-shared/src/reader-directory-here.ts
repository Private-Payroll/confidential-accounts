import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead, RecordsKeyStatement } from 'midnight-identity/profile/records-key';

import { openRoster, ROSTER_ID } from '../../../src/core/roster-record.js';
import type { Signer } from '../../../src/core/types.js';
import { companyRecordOr } from '../../../src/midnight/sealed-record-wire.js';
import type { CommitteeKey } from '../../../src/midnight/seat-directory.js';
import type { CompanyView } from './company-view.js';
import { purposeKeysAt, type PurposeWrapsHeld } from './purpose-wraps.js';
import { rosterFilerJudged } from './roster-filer-here.js';
import { attestedIn, directoryHere, type DirectoryHereDeps, type DirectoryRead } from './vault-page-doors.js';

type Attested = readonly { committeeKey: CommitteeKey; statement: RecordsKeyStatement }[];

/**
 * The doors of a reader's directory, read with the keys its grant wraps; the seats' attested keys come only from a
 * roster it opens and believes, so a roster not opened or not believed lets no filing be believed.
 */
export interface ReaderDirectoryDoors {
  /**
   * The reader's one view of the company: its account and directory filings as the service keeps them, every answer
   * of which is judged here, and who holds the company's account, read off the chain.
   */
  readonly view: Pick<CompanyView<AccountHoldersRead>, 'company' | 'account' | 'filings' | 'holders'>;
  readonly label: CompanyLabel;
  readonly account: AccountAddress;
  /** Each seat opening's leaf, worked out as the chain does. */
  readonly leaves: DirectoryHereDeps['leaves'];
  /** What the account recorded for each seat's retirement, read off the chain. */
  readonly retiredOnChain: DirectoryHereDeps['retiredOnChain'];
  /** The company's records as their anchor on the chain holds them. */
  readonly anchored: DirectoryHereDeps['anchored'];
  /** The seat each signer invitation took, as the account's history on the chain shows it. */
  readonly invitedSeats: NonNullable<DirectoryHereDeps['invitedSeats']>;
  /** Each invitation's proposal identity, as the account's own functions make it. */
  readonly proposalIdentity: NonNullable<DirectoryHereDeps['proposalIdentity']>;
}

/** The statements of the roster's believed entries, or none when the roster is not opened or not believed. */
async function rosterAttestedHere(
  base: Omit<DirectoryHereDeps, 'attested'>,
  held: PurposeWrapsHeld,
  d: ReaderDirectoryDoors
): Promise<Attested> {
  const account = await d.view.account();
  const served = typeof account === 'object' && account !== null && 'roster' in account ? account.roster : null;
  if (served === null || served === undefined) return [];
  const opened = companyRecordOr(served, { company: d.view.company, kind: 'roster', id: ROSTER_ID });
  if (!('record' in opened)) return [];
  const roster = opened.record;
  let signers: Signer[];
  try {
    signers = openRoster(roster, purposeKeysAt(held, roster.keyEpoch)).signers;
  } catch {
    /* A roster this reader's keys do not open names no statement: nothing filed is then believed, and nothing released. */
    return [];
  }
  const read = await directoryHere(
    { ...base, attested: async () => [] },
    {
      records: [{ store: 'company', kind: 'roster', id: ROSTER_ID }],
      founding: roster.version === 1
    }
  );
  const judged = rosterFilerJudged({ signers }, read, roster, {
    accountId: d.view.company,
    label: d.label,
    account: d.account,
    own: null
  });
  return judged.why === null ? attestedIn({ signers: judged.attesting }) : [];
}

/** The directory a reader's wallet or page reads with the keys `held` its grant wraps (`readerKeysHere`, the reader's page). */
export const readerDirectoryFor =
  (d: ReaderDirectoryDoors) =>
  (held: PurposeWrapsHeld): DirectoryRead =>
  (asked) => {
    const base: Omit<DirectoryHereDeps, 'attested'> = {
      accountId: d.view.company,
      label: d.label,
      viewingKey: held,
      filings: () => d.view.filings(),
      holders: () => d.view.holders(),
      leaves: d.leaves,
      retiredOnChain: d.retiredOnChain,
      anchored: d.anchored,
      invitedSeats: d.invitedSeats,
      proposalIdentity: d.proposalIdentity
    };
    return directoryHere({ ...base, attested: () => rosterAttestedHere(base, held, d) }, asked);
  };
